// Note box, always on screen: type a thought at any moment and it is saved with the exact
// position you are looking at (view, moves, FEN). Saved on this device and in the debug log;
// in the Claude version also in the artifact database (collection "notes") for Claude to review.
import { log } from "./log.js";

const KEY = "oc.notes.v1";
let node = { view: "report" };

// Board views call this whenever the shown position changes.
export function setNode(n) { node = { ...n }; }
export function clearNode(view) { node = { view }; }

const local = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };

function where(n) {
  if (!n.sans) return n.view;
  const moves = n.sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.${s}` : s)).join(" ");
  return `${n.view}${n.game ? ` ${n.game}` : ""}: ${moves || "start position"}`;
}

async function save(text) {
  const n = { ...node };
  const doc = { text, view: n.view, sans: n.sans || null, fen: n.fen || null, ply: n.sans ? n.sans.length : null,
    game: n.game || null, color: n.color || null, hash: location.hash, createdAt: Date.now(), reviewed: false };
  const all = local(); all.push(doc);
  try { localStorage.setItem(KEY, JSON.stringify(all.slice(-500))); } catch { /* */ }
  log("note", doc);
  let shared = false;
  try {
    const db = window.claude?.use ? await window.claude.use("db") : null;
    if (db) { await db.collection("notes").add(doc); shared = true; }
  } catch { /* stays on this device */ }
  return { n, shared };
}

function build() {
  const box = document.createElement("form");
  box.className = "notebar";
  box.innerHTML = `<input id="note-in" type="text" enterkeyhint="send" autocomplete="off" placeholder="Note on this position…" aria-label="Note on the current position">
    <button type="submit" class="btn">Save</button>`;
  // lives in the sticky header, so it is always on screen without covering the board
  (document.querySelector(".top") || document.body).appendChild(box);
  const input = box.querySelector("input");
  // keep board shortcuts (arrow keys etc.) from firing while typing
  input.addEventListener("keydown", (e) => e.stopPropagation());
  box.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    const { n, shared } = await save(text);
    toast(`Saved at ${where(n)}${shared ? "" : " (this device only — use Copy notes in Practice)"}`);
  });
}

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast note-toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 3000);
}

export const notesText = () => local().map((d) => `[${new Date(d.createdAt).toLocaleString()}] ${where({ view: d.view, sans: d.sans, game: d.game })}\n  ${d.fen || ""}\n  ${d.text}`).join("\n\n");

build();
