// Group Planner — Cloudflare Worker API.
// Static pages in /public are served automatically; this file handles /api/*.
// Storage: one KV namespace bound as PLANS.
//   group:{gid}            -> { id, name, members[], created }
//   plan:{gid}:{pid}       -> { id, gid, title, notes, organizer, options[], deadline, final, tokenHash, created }
//   resp:{pid}:{nameKey}   -> { name, answers: { optionId: "yes"|"maybe"|"no" }, updated }

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const bad = (msg, status = 400) => json({ error: msg }, status);

const newId = (n = 8) => {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => chars[b % chars.length]).join("");
};
const clean = (s, max = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const nameKey = (name) => clean(name, 40).toLowerCase();
const isLocalTime = (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s);
const ANSWERS = new Set(["yes", "maybe", "no"]);

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function listValues(kv, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await kv.list({ prefix, cursor });
    const values = await Promise.all(page.keys.map((k) => kv.get(k.name, "json")));
    out.push(...values.filter(Boolean));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

function publicPlan(plan) {
  const { tokenHash, ...rest } = plan;
  return rest;
}

// Score each option: yes = 2, maybe = 1. Best = highest score, ties broken by more "yes".
function summarize(plan, responses) {
  const tally = plan.options.map((o) => {
    const yes = [], maybe = [], no = [];
    for (const r of responses) {
      const a = r.answers?.[o.id];
      if (a === "yes") yes.push(r.name);
      else if (a === "maybe") maybe.push(r.name);
      else if (a === "no") no.push(r.name);
    }
    return { id: o.id, yes, maybe, no, score: yes.length * 2 + maybe.length };
  });
  const best = [...tally].sort((a, b) => b.score - a.score || b.yes.length - a.yes.length)[0];
  return { tally, bestId: best && best.score > 0 ? best.id : null };
}

function icsEscape(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}
function icsTime(local) {
  // "2026-12-18T19:30" -> "20261218T193000" (floating local time)
  return local.replace(/[-:]/g, "") + "00";
}

async function getGroup(env, gid) {
  return env.PLANS.get(`group:${gid}`, "json");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    if (!env.PLANS) {
      return bad("Storage isn't set up yet: add a KV namespace binding named PLANS (see README).", 500);
    }

    const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
    const method = request.method;

    try {
      // POST /api/groups  { name, members[] }
      if (parts.length === 2 && parts[1] === "groups" && method === "POST") {
        const body = await readBody(request);
        const name = clean(body?.name, 60);
        if (!name) return bad("Give the group a name.");
        const members = [...new Set((body?.members || []).map((m) => clean(m, 40)).filter(Boolean))].slice(0, 50);
        const group = { id: newId(), name, members, created: new Date().toISOString() };
        await env.PLANS.put(`group:${group.id}`, JSON.stringify(group));
        return json(group, 201);
      }

      // GET /api/groups/:gid  -> group + plans with response counts
      if (parts.length === 3 && parts[1] === "groups" && method === "GET") {
        const group = await getGroup(env, parts[2]);
        if (!group) return bad("Group not found.", 404);
        const plans = await listValues(env.PLANS, `plan:${group.id}:`);
        const withCounts = await Promise.all(
          plans.map(async (p) => {
            const responses = await listValues(env.PLANS, `resp:${p.id}:`);
            const { bestId } = summarize(p, responses);
            const responded = responses.map((r) => r.name);
            const respondedKeys = new Set(responded.map(nameKey));
            const waitingOn = group.members.filter((m) => !respondedKeys.has(nameKey(m)));
            return { ...publicPlan(p), responded, waitingOn, bestId };
          })
        );
        withCounts.sort((a, b) => (a.created < b.created ? 1 : -1));
        return json({ group, plans: withCounts });
      }

      // POST /api/groups/:gid/members  { name }
      if (parts.length === 4 && parts[1] === "groups" && parts[3] === "members" && method === "POST") {
        const group = await getGroup(env, parts[2]);
        if (!group) return bad("Group not found.", 404);
        const body = await readBody(request);
        const name = clean(body?.name, 40);
        if (!name) return bad("Enter a name.");
        if (!group.members.some((m) => nameKey(m) === nameKey(name))) {
          group.members.push(name);
          await env.PLANS.put(`group:${group.id}`, JSON.stringify(group));
        }
        return json(group);
      }

      // POST /api/groups/:gid/plans  { title, notes, organizer, options[], deadline }
      if (parts.length === 4 && parts[1] === "groups" && parts[3] === "plans" && method === "POST") {
        const group = await getGroup(env, parts[2]);
        if (!group) return bad("Group not found.", 404);
        const body = await readBody(request);
        const title = clean(body?.title, 80);
        const organizer = clean(body?.organizer, 40);
        if (!title) return bad("What's the plan? Add a title.");
        if (!organizer) return bad("Add your name as the organizer.");
        const rawOptions = [...new Set((body?.options || []).filter(isLocalTime))].sort().slice(0, 12);
        if (rawOptions.length === 0) return bad("Add at least one possible time.");
        const deadline = isLocalTime(body?.deadline || "") ? body.deadline : null;
        const token = newId(24);
        const plan = {
          id: newId(),
          gid: group.id,
          title,
          notes: clean(body?.notes, 300),
          organizer,
          options: rawOptions.map((start) => ({ id: newId(5), start })),
          deadline,
          final: null,
          tokenHash: await sha256(token),
          created: new Date().toISOString(),
        };
        await env.PLANS.put(`plan:${group.id}:${plan.id}`, JSON.stringify(plan));
        if (!group.members.some((m) => nameKey(m) === nameKey(organizer))) {
          group.members.push(organizer);
          await env.PLANS.put(`group:${group.id}`, JSON.stringify(group));
        }
        return json({ ...publicPlan(plan), token }, 201);
      }

      // /api/plans/:gid/:pid[/respond|/lock|/ics]
      if (parts[1] === "plans" && parts.length >= 4) {
        const [, , gid, pid, action] = parts;
        const planKey = `plan:${gid}:${pid}`;
        const plan = await env.PLANS.get(planKey, "json");
        if (!plan) return bad("Plan not found.", 404);

        if (!action && method === "GET") {
          const group = await getGroup(env, gid);
          const responses = await listValues(env.PLANS, `resp:${pid}:`);
          responses.sort((a, b) => a.name.localeCompare(b.name));
          const respondedKeys = new Set(responses.map((r) => nameKey(r.name)));
          const waitingOn = (group?.members || []).filter((m) => !respondedKeys.has(nameKey(m)));
          return json({ plan: publicPlan(plan), group, responses, waitingOn, ...summarize(plan, responses) });
        }

        if (action === "respond" && method === "POST") {
          const body = await readBody(request);
          const name = clean(body?.name, 40);
          if (!name) return bad("Enter your name.");
          const answers = {};
          for (const o of plan.options) {
            const a = body?.answers?.[o.id];
            if (ANSWERS.has(a)) answers[o.id] = a;
          }
          if (Object.keys(answers).length === 0) return bad("Pick yes, maybe or no for at least one time.");
          await env.PLANS.put(
            `resp:${pid}:${nameKey(name)}`,
            JSON.stringify({ name, answers, updated: new Date().toISOString() })
          );
          const group = await getGroup(env, gid);
          if (group && !group.members.some((m) => nameKey(m) === nameKey(name))) {
            group.members.push(name);
            await env.PLANS.put(`group:${gid}`, JSON.stringify(group));
          }
          return json({ ok: true });
        }

        if (action === "lock" && method === "POST") {
          const body = await readBody(request);
          if (!body?.token || (await sha256(body.token)) !== plan.tokenHash) {
            return bad("Only the organizer can lock in the time.", 403);
          }
          const optionId = body.optionId ?? null;
          if (optionId !== null && !plan.options.some((o) => o.id === optionId)) return bad("Unknown time.");
          plan.final = optionId;
          await env.PLANS.put(planKey, JSON.stringify(plan));
          return json({ ok: true, final: plan.final });
        }

        if (action === "ics" && method === "GET") {
          const opt = plan.options.find((o) => o.id === (url.searchParams.get("option") || plan.final));
          if (!opt) return bad("No time chosen yet.", 404);
          const [d, t] = opt.start.split("T");
          const [h, m] = t.split(":").map(Number);
          const endH = String((h + 2) % 24).padStart(2, "0");
          const end = h + 2 >= 24 ? null : `${d}T${endH}:${String(m).padStart(2, "0")}`;
          const lines = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Group Planner//EN",
            "BEGIN:VEVENT",
            `UID:${plan.id}-${opt.id}@group-planner`,
            `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
            `DTSTART:${icsTime(opt.start)}`,
            end ? `DTEND:${icsTime(end)}` : `DURATION:PT2H`,
            `SUMMARY:${icsEscape(plan.title)}`,
            `DESCRIPTION:${icsEscape((plan.notes ? plan.notes + "\n" : "") + "Planned with Group Planner: " + url.origin + "/plan.html?g=" + gid + "&p=" + pid)}`,
            "BEGIN:VALARM",
            "TRIGGER:-P1D",
            "ACTION:DISPLAY",
            `DESCRIPTION:Tomorrow: ${icsEscape(plan.title)}`,
            "END:VALARM",
            "BEGIN:VALARM",
            "TRIGGER:-PT1H",
            "ACTION:DISPLAY",
            `DESCRIPTION:In 1 hour: ${icsEscape(plan.title)}`,
            "END:VALARM",
            "END:VEVENT",
            "END:VCALENDAR",
          ];
          return new Response(lines.join("\r\n"), {
            headers: {
              "content-type": "text/calendar; charset=utf-8",
              "content-disposition": `attachment; filename="${plan.title.replace(/[^\w -]/g, "").slice(0, 40) || "plan"}.ics"`,
            },
          });
        }
      }

      return bad("Not found.", 404);
    } catch (err) {
      return bad("Something went wrong: " + err.message, 500);
    }
  },
};
