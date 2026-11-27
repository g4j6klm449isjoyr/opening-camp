// Debug log: every recommendation and verdict the app makes, so mistakes in the app can be traced.
// Kept on this device (last 2000 events) and, in the Claude version, in the artifact database
// (collection "logs", one document per session) where Claude can read it.
const KEY = "oc.log.v1";
const session = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let buf = [];
try { buf = JSON.parse(localStorage.getItem(KEY)) || []; } catch { /* */ }
let pending = [], flushing = false, dbDoc = null, started = Date.now();

export function log(type, data) {
  const e = { t: Date.now(), session, type, ...data };
  buf.push(e);
  if (buf.length > 2000) buf = buf.slice(-2000);
  try { localStorage.setItem(KEY, JSON.stringify(buf)); } catch { /* */ }
  pending.push(e);
  flush();
}

async function flush() {
  if (flushing || !window.claude?.use) return;
  flushing = true;
  try {
    const db = await window.claude.use("db").catch(() => null);
    if (!db) { pending = []; return; }
    dbDoc ||= db.collection("logs").doc(session);
    while (pending.length) {
      const events = buf.filter((e) => e.session === session).slice(-400);
      pending = [];
      await dbDoc.set({ session, started, updated: Date.now(), ua: navigator.userAgent.slice(0, 120), events });
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch { /* logging must never break the app */ }
  finally { flushing = false; }
}

export const logText = () => buf.slice(-300).map((e) => JSON.stringify(e)).join("\n");
