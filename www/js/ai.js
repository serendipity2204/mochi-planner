// AI helper: sends study material (PDF / photos / text) to our Cloudflare server, which asks Gemini
// to split it into study units. The Gemini key lives only on the server.
import { PUSH } from './config.js';
import { getFile } from './store.js';
import { fetchFile } from './filesync.js';
import { status as cloudStatus } from './cloud.js';
import { blobToDataURL, shrinkImage } from './utils.js';

const MAX_TOTAL = 14 * 1024 * 1024; // keeps the request under Gemini's inline limit
const OK_TYPE = (t) => t === 'application/pdf' || t.startsWith('image/') || t === 'text/plain' || t === 'text/markdown';

export class AIError extends Error { constructor(code, extra) { super(code); this.code = code; this.extra = extra; } }

/** Which of these files the AI can read (PDF, photos, plain text). */
export async function readableFiles(ids) {
  const out = [];
  for (const id of ids) {
    const f = (await getFile(id)) || (await fetchFile(id));
    if (f && OK_TYPE(f.type || '')) out.push({ id, f });
  }
  return out;
}

/** Read files and turn them into base64 parts for the server (skipping what doesn't fit). */
async function packFiles(fileIds) {
  const files = await readableFiles(fileIds);
  const parts = [];
  let total = 0, skipped = 0;
  for (const { f } of files) {
    let blob = f.blob, type = f.type;
    if (type.startsWith('image/') && blob.size > 900 * 1024) { blob = await shrinkImage(new File([blob], f.name || 'img', { type }), 1600, 0.8); type = blob.type || type; }
    if (total + blob.size > MAX_TOTAL) { skipped++; continue; }
    total += blob.size;
    parts.push({ mime: type, data: (await blobToDataURL(blob)).split(',')[1], name: f.name || '' });
  }
  return { parts, skipped, count: files.length };
}
async function post(path, payload, timeoutMs = 150000) {
  const u = cloudStatus.user;
  if (!u) throw new AIError('aiNeedLogin');
  if (!PUSH.url) throw new AIError('aiNotSetup');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch(PUSH.url.replace(/\/$/, '') + path, {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + (await u.getIdToken()), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    throw new AIError(e.name === 'AbortError' ? 'aiTimeout' : 'offline');
  } finally { clearTimeout(timer); }
  let d = {};
  try { d = await r.json(); } catch {}
  if (r.status === 404 || r.status === 501) throw new AIError('aiNotSetup');
  if (r.status === 429) throw new AIError('aiLimit');
  if (!r.ok) throw new AIError('aiFailed', d.error);
  return d;
}

/** AI tutor. mode: 'lesson' (bilingual lesson + quiz), 'quiz' (new questions), 'ask' (answer a question). */
export async function aiLearn({ mode, course, unit, fileIds = [], context = '', question = '', avoid = '', n = 6 }) {
  if (!cloudStatus.user) throw new AIError('aiNeedLogin');
  const { parts } = mode === 'lesson' && fileIds.length ? await packFiles(fileIds) : { parts: [] };
  const d = await post('/ai/learn', { mode, course, unit, files: parts, context, question, avoid, n }, mode === 'lesson' ? 240000 : 120000);
  if (!d.data) throw new AIError('aiFailed');
  return d.data;
}

export async function aiOutline({ fileIds, course, lang, hint = '' }) {
  const u = cloudStatus.user;
  if (!u) throw new AIError('aiNeedLogin');
  if (!PUSH.url) throw new AIError('aiNotSetup');
  const files = await readableFiles(fileIds);
  if (!files.length) throw new AIError('aiNoFiles');
  const parts = [];
  let total = 0, skipped = 0;
  for (const { f } of files) {
    let blob = f.blob, type = f.type;
    if (type.startsWith('image/') && blob.size > 900 * 1024) { blob = await shrinkImage(new File([blob], f.name || 'img', { type }), 1600, 0.8); type = blob.type || type; }
    if (total + blob.size > MAX_TOTAL) { skipped++; continue; }
    total += blob.size;
    const data = (await blobToDataURL(blob)).split(',')[1];
    parts.push({ mime: type, data, name: f.name || '' });
  }
  if (!parts.length) throw new AIError('aiTooBig');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 150000);
  let r;
  try {
    r = await fetch(PUSH.url.replace(/\/$/, '') + '/ai/outline', {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + (await u.getIdToken()), 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: parts, course, lang, hint }),
    });
  } catch (e) {
    throw new AIError(e.name === 'AbortError' ? 'aiTimeout' : 'offline');
  } finally { clearTimeout(timer); }
  let d = {};
  try { d = await r.json(); } catch {}
  if (r.status === 404 || r.status === 501) throw new AIError('aiNotSetup');
  if (r.status === 429) throw new AIError('aiLimit');
  if (!r.ok || !Array.isArray(d.units)) throw new AIError('aiFailed', d.error);
  return { units: d.units, title: d.title || '', skipped };
}
