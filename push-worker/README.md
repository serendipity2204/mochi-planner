# Mochi Planner push server (Cloudflare Worker)

Sends instant Web Push notifications (iPhone home-screen app, browsers) for friend messages and class nudges.
Free Cloudflare plan, no credit card.

1. Cloudflare dashboard → Workers & Pages → Create → Create Worker → name it `mochi-push` → Deploy.
2. Edit code → replace everything with `worker.js` from this folder → Deploy.
3. Settings → Variables and Secrets → Add → Type **Secret**, name `VAPID_PRIVATE`, value = the private key you were given → Deploy.
4. Open the worker URL: it should show `"ready":true`.
5. Put the worker URL in `www/js/config.js` → `PUSH.url`.

The matching public key is already in `worker.js` and `www/js/config.js`. Never commit the private key.

## AI study plans (Gemini)

1. Get a free API key at https://aistudio.google.com/apikey (Create API key).
2. Cloudflare → Workers → `mochi-push` → Settings → Variables and Secrets → Add → type **Secret**, name `GEMINI_KEY`, value = the key → Deploy.
3. Replace the Worker code with the latest `worker.js` and Deploy.
4. Open the Worker URL in a browser — it should show `"ai": true`.

Optional: add a plain variable `GEMINI_MODEL` to use another model (default `gemini-4-hydrogen`).
Each signed-in user can run the AI 30 times per day (counted in the `REMINDERS` KV).
