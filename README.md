# Group Planner

BMIS 235 final project by Maverick Hallett. A group calendar for friends: propose times, share one link, see who's free and who hasn't answered, lock in a time, and add it to your calendar with reminders.

## How it's built
- `public/` holds the pages (home page, the planner app, and the presentation slides)
- `src/worker.js` is a small Cloudflare Worker API that stores groups, plans and answers in Cloudflare KV
- `wrangler.jsonc` is the Cloudflare config

## Deploy (one-time setup)
1. **Create the KV storage.** Cloudflare dashboard → Storage & Databases → KV → Create → name it `group-planner-plans`. Copy its ID.
2. **Paste the ID** into `wrangler.jsonc` where it says `PASTE_YOUR_KV_NAMESPACE_ID_HERE`, and commit.
3. **Connect the repo.** Workers & Pages → Create → Import a repository → pick this repo → Deploy. The build settings can stay at their defaults (deploy command `npx wrangler deploy`).
4. Open the `.workers.dev` link. Every commit to `main` redeploys automatically.

## Run locally
`npm install` then `npm run dev`, and open http://localhost:8787
