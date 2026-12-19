// Mochi Planner push server (Cloudflare Worker, free plan).
// Sends Web Push notifications (iPhone home-screen app / browsers) for friend messages and class reminders.
// Setup: paste this file into a Cloudflare Worker and add ONE secret named VAPID_PRIVATE.
// Class / assignment reminders for iPhone also need: a KV namespace bound as REMINDERS and a Cron Trigger "* * * * *".
// AI study plans (split a textbook into chapters) need a secret named GEMINI_KEY (free key from aistudio.google.com).
// Optional: a variable GEMINI_MODEL to use another model (default below).
const GEMINI_MODEL = 'gemini-4-hydrogen';
const AI_DAILY_LIMIT = 80; // AI requests per user per day (outline + lessons + quizzes + questions)
const FIREBASE_PROJECT = 'mochi-planner-f9a9c';
const VAPID_X = 'up6wfmGcoFTuvVAKiBdMECN6mY7_FLeLPjzeXm9CzBQ';
const VAPID_Y = '3JP8nh_PgcBEMO5axM1qEPybwd8ZfCcj_CcZa3FQkd8';
const VAPID_PUBLIC = 'BLqesH5hnKBU7r1QCogXTBAjepmO_xS3iz483l5vQswU3JP8nh_PgcBEMO5axM1qEPybwd8ZfCcj_CcZa3FQkd8';
const VAPID_SUBJECT = 'mailto:noreply@mochi-planner.app';

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const concat = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; };

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

// ---------- Firebase ID token check (only signed-in app users may send) ----------
let jwks = null, jwksAt = 0;
async function verifyIdToken(token) {
  const [h, p, s] = String(token || '').split('.');
  if (!s) throw new Error('bad token');
  const header = JSON.parse(new TextDecoder().decode(unb64u(h)));
  const payload = JSON.parse(new TextDecoder().decode(unb64u(p)));
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT || payload.iss !== 'https://securetoken.google.com/' + FIREBASE_PROJECT || payload.exp < now || !payload.sub) throw new Error('bad claims');
  if (!jwks || Date.now() - jwksAt > 3600e3) {
    jwks = (await (await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')).json()).keys;
    jwksAt = Date.now();
  }
  const jwk = jwks.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(s), enc.encode(h + '.' + p));
  if (!ok) throw new Error('bad signature');
  return payload.sub;
}

// ---------- VAPID (RFC 8292) ----------
let vapidKey = null;
async function vapidAuth(endpoint, env) {
  if (!vapidKey) vapidKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: VAPID_X, y: VAPID_Y, d: env.VAPID_PRIVATE, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey, enc.encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${VAPID_PUBLIC}`;
}

// ---------- Payload encryption (RFC 8291, aes128gcm) ----------
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function hkdf(salt, ikm, info, len) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, len);
}
export async function encrypt(payload, p256dh, authSecret) {
  const uaPublic = unb64u(p256dh), auth = unb64u(authSecret);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

async function pushOne(sub, payload, env) {
  const body = await encrypt(payload, sub.keys.p256dh, sub.keys.auth);
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(sub.endpoint, env), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
    body,
  });
  return r.status;
}

// ---------- Scheduled reminders (KV: "idx" = list of keys, "r:<uid>:<device>" = { subs, items }) ----------
const validSub = (s) => s && /^https:\/\//.test(s.endpoint) && s.keys?.p256dh && s.keys?.auth;
async function saveSchedule(env, uid, d) {
  const device = String(d.device || 'web').replace(/[^\w-]/g, '').slice(0, 40) || 'web';
  const key = `r:${uid}:${device}`;
  const subs = (Array.isArray(d.subs) ? d.subs : []).filter(validSub).slice(0, 3);
  const now = Date.now();
  const items = (Array.isArray(d.items) ? d.items : [])
    .filter((x) => x && Number(x.at) > now && Number(x.at) < now + 15 * 864e5)
    .slice(0, 300)
    .map((x) => ({ at: Number(x.at), title: String(x.title || '').slice(0, 120), body: String(x.body || '').slice(0, 300), tag: String(x.tag || '').slice(0, 60) }));
  const idx = JSON.parse((await env.REMINDERS.get('idx')) || '[]');
  if (!subs.length || !items.length) {
    await env.REMINDERS.delete(key);
    if (idx.includes(key)) await env.REMINDERS.put('idx', JSON.stringify(idx.filter((k) => k !== key)));
    return 0;
  }
  await env.REMINDERS.put(key, JSON.stringify({ subs, items, updated: now }));
  if (!idx.includes(key)) { idx.push(key); await env.REMINDERS.put('idx', JSON.stringify(idx)); }
  return items.length;
}

async function runDue(env, end) {
  if (!env.REMINDERS || !env.VAPID_PRIVATE) return;
  const start = end - 60000;
  const idx = JSON.parse((await env.REMINDERS.get('idx')) || '[]');
  for (const key of idx) {
    const rec = JSON.parse((await env.REMINDERS.get(key)) || 'null');
    if (!rec) continue;
    const due = rec.items.filter((x) => x.at > start && x.at <= end);
    if (!due.length) continue;
    let gone = false;
    for (const it of due) {
      const payload = JSON.stringify({ title: it.title, body: it.body, tag: it.tag || 'reminder', url: './' });
      for (const s of rec.subs) {
        try { const st = await pushOne(s, payload, env); if (st === 404 || st === 410) { s.gone = true; gone = true; } } catch {}
      }
    }
    if (gone) {
      rec.subs = rec.subs.filter((s) => !s.gone);
      await env.REMINDERS.put(key, JSON.stringify(rec));
    }
  }
}

// ---------- AI: split study material into units (Gemini) ----------
const OUTLINE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    units: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          pages: { type: 'STRING' },
          minutes: { type: 'INTEGER' },
          topics: { type: 'ARRAY', items: { type: 'STRING' } },
        },
        required: ['title', 'minutes'],
      },
    },
  },
  required: ['units'],
};
function outlinePrompt(course, lang, hint) {
  const zh = String(lang || '').startsWith('zh');
  return [
    'You are a study planner for a university student.',
    `Course: ${String(course || '').slice(0, 120) || 'unknown'}.`,
    'The attached files are study material (textbook pages, a table of contents, lecture slides or notes).',
    'Split ALL of the material into study units in the order it should be studied (normally the chapter / section / lecture order).',
    'Use chapters or lectures as units; split a very long chapter into parts (Part 1, Part 2) so no unit needs more than about 3 hours.',
    'For each unit give: title (keep the chapter number and the original wording of the material), pages (e.g. "12-30", empty if unknown),',
    'minutes = realistic time for an average student to study it properly (read, understand, make notes, try a few questions), between 20 and 240,',
    'topics = 2 to 5 short key topics.',
    'If only a table of contents is given, estimate from the page ranges (about 4 to 6 minutes per textbook page, 2 to 3 minutes per lecture slide).',
    'Return at most 40 units. "title" at the top level is the name of the book / material.',
    zh ? 'Write topics in Simplified Chinese unless the material is in English; keep unit titles as written in the material.' : 'Write topics in the language of the material.',
    hint ? `Extra instructions from the student: ${String(hint).slice(0, 300)}` : '',
  ].filter(Boolean).join('\n');
}
async function callGemini(env, body) {
  const model = env.GEMINI_MODEL || GEMINI_MODEL;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY }, body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function overLimit(env, uid) {
  if (!env.REMINDERS) return false;
  // the daily count resets at midnight Malaysia time (UTC+8)
  const key = `ai:${uid}:${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)}`;
  const n = Number(await env.REMINDERS.get(key)) || 0;
  if (n >= AI_DAILY_LIMIT) return true;
  await env.REMINDERS.put(key, String(n + 1), { expirationTtl: 2 * 86400 });
  return false;
}
const cleanFiles = (d) => (Array.isArray(d.files) ? d.files : []).slice(0, 20)
  .filter((f) => f && typeof f.data === 'string' && /^(application\/pdf|image\/(png|jpeg|webp|heic|heif)|text\/(plain|markdown))$/.test(f.mime));
async function aiOutline(env, uid, d) {
  if (await overLimit(env, uid)) return json({ error: 'daily limit reached' }, 429);
  const files = cleanFiles(d);
  if (!files.length) return json({ error: 'no readable files' }, 400);
  if (files.reduce((n, f) => n + f.data.length, 0) > 20e6) return json({ error: 'files too large' }, 413);
  const parts = [...files.map((f) => ({ inlineData: { mimeType: f.mime, data: f.data } })), { text: outlinePrompt(d.course, d.lang, d.hint) }];
  const body = { contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: OUTLINE_SCHEMA, thinkingConfig: { thinkingLevel: 'low' } } };
  let res = await callGemini(env, body);
  if (res.status === 400) { delete body.generationConfig.thinkingConfig; res = await callGemini(env, body); }
  if (res.status !== 200) return json({ error: res.data?.error?.message || 'gemini error ' + res.status }, res.status === 429 ? 429 : 502);
  const text = (res.data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  let out;
  try { out = JSON.parse(text); } catch { return json({ error: 'bad ai answer' }, 502); }
  const units = (Array.isArray(out.units) ? out.units : []).slice(0, 40).map((u) => ({
    title: String(u.title || '').slice(0, 120),
    pages: String(u.pages || '').slice(0, 30),
    minutes: Math.max(15, Math.min(300, Math.round(Number(u.minutes) || 60))),
    topics: (Array.isArray(u.topics) ? u.topics : []).slice(0, 6).map((x) => String(x).slice(0, 60)),
  })).filter((u) => u.title);
  return json({ ok: true, title: String(out.title || '').slice(0, 120), units });
}

// ---------- AI tutor: bilingual lesson, quiz, questions ----------
const BI = { type: 'OBJECT', properties: { en: { type: 'STRING' }, zh: { type: 'STRING' } }, required: ['en', 'zh'] };
const QUIZ_ITEM = {
  type: 'OBJECT',
  properties: { q: BI, options: { type: 'ARRAY', items: BI }, answer: { type: 'INTEGER' }, why: BI },
  required: ['q', 'options', 'answer', 'why'],
};
const LESSON_SCHEMA = {
  type: 'OBJECT',
  properties: {
    sections: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: BI, body: BI }, required: ['title', 'body'] } },
    keyPoints: { type: 'ARRAY', items: BI },
    quiz: { type: 'ARRAY', items: QUIZ_ITEM },
  },
  required: ['sections', 'keyPoints', 'quiz'],
};
const QUIZ_SCHEMA = { type: 'OBJECT', properties: { quiz: { type: 'ARRAY', items: QUIZ_ITEM } }, required: ['quiz'] };
const STYLE = [
  'Write every text twice: "en" in clear simple English and "zh" in natural Simplified Chinese (a faithful translation; keep key technical terms in English in brackets the first time, e.g. 焓 (enthalpy)).',
  'Formatting inside the text: use "- " at the start of a line for bullet points, **bold** for key terms, blank lines between paragraphs.',
  'Write formulas with Unicode characters (ΔH, ∑, √, ², ₂, →, ≈, ×, ÷, ∂), never LaTeX.',
];
function unitLine(d) {
  const u = d.unit || {};
  return `Course: ${String(d.course || '').slice(0, 120)}. Unit: ${String(u.title || '').slice(0, 160)}${u.pages ? ` (pages ${String(u.pages).slice(0, 30)})` : ''}${Array.isArray(u.topics) && u.topics.length ? `. Key topics: ${u.topics.slice(0, 8).join(', ').slice(0, 300)}` : ''}.`;
}
async function aiLearn(env, uid, d) {
  if (await overLimit(env, uid)) return json({ error: 'daily limit reached' }, 429);
  const mode = ['lesson', 'quiz', 'ask'].includes(d.mode) ? d.mode : 'lesson';
  const files = cleanFiles(d);
  if (files.reduce((n, f) => n + f.data.length, 0) > 20e6) return json({ error: 'files too large' }, 413);
  const ctx = String(d.context || '').slice(0, 12000);
  let prompt, schema, maxOut = 8000;
  if (mode === 'lesson') {
    prompt = [
      'You are a friendly, patient university tutor. Teach this unit to a student who is meeting it for the first time.',
      unitLine(d),
      files.length ? 'Use the attached course material as the main source and focus on the part that matches this unit (its pages / title). Follow the material\'s notation.' : 'No material is attached: teach it from standard knowledge of this subject at university level.',
      'Make 4 to 8 sections that build up step by step: start with the big idea and why it matters, then each concept with a short intuitive explanation, a small example, and for calculations a fully worked example with every step. Add a short "common mistakes" section near the end.',
      'keyPoints: 4 to 8 one-sentence takeaways.',
      'quiz: 6 multiple-choice questions on this unit, each with exactly 4 options, one correct; "answer" is the index 0-3 of the correct option; mix understanding and (if the subject has them) calculation questions; "why" explains the correct answer briefly. Vary the position of the correct answer.',
      ...STYLE,
    ].join('\n');
    schema = LESSON_SCHEMA; maxOut = 24000;
  } else if (mode === 'quiz') {
    prompt = [
      'You are a university tutor writing a short practice quiz.',
      unitLine(d),
      ctx ? `What the student studied:\n${ctx}` : '',
      d.avoid ? `Do not repeat these earlier questions:\n${String(d.avoid).slice(0, 3000)}` : '',
      `Write ${Math.max(3, Math.min(10, Number(d.n) || 6))} NEW multiple-choice questions with exactly 4 options and one correct answer ("answer" = index 0-3), mixing understanding and calculation where relevant; "why" explains briefly. Vary the position of the correct answer.`,
      ...STYLE,
    ].filter(Boolean).join('\n');
    schema = QUIZ_SCHEMA;
  } else {
    prompt = [
      'You are a friendly university tutor answering a student\'s question about the unit they are studying. Answer clearly and briefly (under 200 words per language), with a small example if it helps. If the question is unrelated to studying, gently bring it back to the unit.',
      unitLine(d),
      ctx ? `The lesson they are reading:\n${ctx}` : '',
      `Question: ${String(d.question || '').slice(0, 1000)}`,
      ...STYLE,
    ].filter(Boolean).join('\n');
    schema = BI;
  }
  const parts = [...files.map((f) => ({ inlineData: { mimeType: f.mime, data: f.data } })), { text: prompt }];
  const body = { contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: maxOut, thinkingConfig: { thinkingLevel: 'low' } } };
  let res = await callGemini(env, body);
  if (res.status === 400) { delete body.generationConfig.thinkingConfig; res = await callGemini(env, body); }
  if (res.status !== 200) return json({ error: res.data?.error?.message || 'gemini error ' + res.status }, res.status === 429 ? 429 : 502);
  const text = (res.data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  try { return json({ ok: true, mode, data: JSON.parse(text) }); } catch { return json({ error: 'bad ai answer' }, 502); }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDue(env, event.scheduledTime || Date.now()));
  },
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    if (req.method === 'GET') return json({ ok: true, app: 'mochi-push', ready: !!env.VAPID_PRIVATE, reminders: !!env.REMINDERS, ai: !!env.GEMINI_KEY, publicKey: VAPID_PUBLIC });
    if (req.method !== 'POST' || !['/send', '/schedule', '/ai/outline', '/ai/learn'].includes(url.pathname)) return json({ error: 'not found' }, 404);
    let from;
    try { from = await verifyIdToken((req.headers.get('Authorization') || '').replace(/^Bearer /, '')); }
    catch (e) { return json({ error: 'unauthorized' }, 401); }
    let d;
    try { d = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    if (url.pathname === '/ai/outline') {
      if (!env.GEMINI_KEY) return json({ error: 'GEMINI_KEY secret is missing' }, 501);
      try { return await aiOutline(env, from, d); } catch (e) { return json({ error: String(e.message || e) }, 500); }
    }
    if (url.pathname === '/ai/learn') {
      if (!env.GEMINI_KEY) return json({ error: 'GEMINI_KEY secret is missing' }, 501);
      try { return await aiLearn(env, from, d); } catch (e) { return json({ error: String(e.message || e) }, 500); }
    }
    if (!env.VAPID_PRIVATE) return json({ error: 'VAPID_PRIVATE secret is missing' }, 500);
    if (url.pathname === '/schedule') {
      if (!env.REMINDERS) return json({ error: 'REMINDERS KV binding is missing' }, 501);
      return json({ ok: true, saved: await saveSchedule(env, from, d) });
    }
    const subs = (Array.isArray(d.subs) ? d.subs : []).slice(0, 10).filter((s) => s && /^https:\/\//.test(s.endpoint) && s.keys?.p256dh && s.keys?.auth);
    const payload = JSON.stringify({ title: String(d.title || '').slice(0, 120), body: String(d.body || '').slice(0, 300), tag: String(d.tag || '').slice(0, 60), url: String(d.url || '').slice(0, 200), from });
    const results = [];
    for (const s of subs) {
      try { results.push({ endpoint: s.endpoint, status: await pushOne(s, payload, env) }); }
      catch (e) { results.push({ endpoint: s.endpoint, status: 0, error: String(e.message || e) }); }
    }
    return json({ ok: true, results });
  },
};
