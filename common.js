// Shared helpers for the planner pages.
async function api(path, options = {}) {
  const res = await fetch("/api" + path, {
    headers: { "content-type": "application/json" },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
  return data;
}

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  },
};

function rememberGroup(group) {
  const list = store.get("gp.groups", []).filter((g) => g.id !== group.id);
  list.unshift({ id: group.id, name: group.name });
  store.set("gp.groups", list.slice(0, 10));
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// "2026-12-18T19:30" -> "Fri, Dec 18 · 7:30 PM"
function fmtTime(local) {
  if (!local) return "";
  const [d, t] = local.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  const date = new Date(y, mo - 1, da, h, mi);
  const day = date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return day + " · " + time;
}

function isPast(local) {
  if (!local) return false;
  const [d, t] = local.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  return new Date(y, mo - 1, da, h, mi) < new Date();
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    if (button) { const old = button.textContent; button.textContent = "Copied!"; setTimeout(() => (button.textContent = old), 1500); }
  } catch {
    window.prompt("Copy this:", text);
  }
}

function smsLink(text) {
  return "sms:?&body=" + encodeURIComponent(text);
}

function param(name) {
  return new URLSearchParams(location.search).get(name);
}
