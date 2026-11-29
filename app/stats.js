// Your games as one list, newest first, each scored against the gameplan (and Stockfish where
// engine data exists). Feeds the Report dashboard and the Games list, so both update as you play.
//
// Sources, merged by game id:
//   1. Lichess game list (needs the Lichess connection from the Play tab; anonymous listing is blocked)
//   2. data/reviews: the sim PC's Stockfish reviews (depth 13)
//   3. games analysed on this device (Games review or the Report's "analyse" button)
import { Chess } from "./vendor/chess.js";
import { checkPlan } from "./plan.js";
import { loadBook, gameplanSteps } from "./book.js";
import { getEngine } from "./engine.js";
import { lichessToken } from "./play.js";

export const USER = "hawkmelee";
const LI = "https://lichess.org";
export const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const OPENING_PLIES = 24;
// The day the current gameplan was adopted (London / Caro-Kann / KID). Charts mark it.
export const PLAN_SINCE = new Date(2026, 10, 27).getTime();   // "the opening" = the first 12 moves each

async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// Lichess game export -> review shape (engine data only if Lichess analysed it).
export function fromLichess(g) {
  const white = g.players.white.user?.id === USER;
  const moves = (g.moves || "").split(" ").filter(Boolean);
  let evals = null;
  if (g.analysis?.length) evals = [20, ...g.analysis.map((a) => (a.mate != null ? (a.mate > 0 ? 1000 : -1000) : a.eval))];
  return {
    id: g.id, createdAt: g.createdAt, speed: g.speed, rated: g.rated, clock: g.clock, status: g.status, winner: g.winner,
    userColor: white ? "white" : "black",
    white: { name: g.players.white.user?.name || (g.players.white.aiLevel ? `Stockfish level ${g.players.white.aiLevel}` : "?"), rating: g.players.white.rating, diff: g.players.white.ratingDiff },
    black: { name: g.players.black.user?.name || (g.players.black.aiLevel ? `Stockfish level ${g.players.black.aiLevel}` : "?"), rating: g.players.black.rating, diff: g.players.black.ratingDiff },
    opening: g.opening || {}, moves, evals, best: null, source: "lichess",
  };
}

export const resultOf = (r) => (!r.winner ? "draw" : r.winner === r.userColor ? "win" : "loss");

// Per-ply loss in winning chance for the side that moved.
export function losses(r) {
  if (!r.evals) return [];
  return r.moves.map((_, i) => {
    if (r.evals[i + 1] == null) return { ply: i, loss: 0, kind: null };
    const sign = i % 2 === 0 ? 1 : -1;
    const loss = Math.max(0, wp(sign * r.evals[i]) - wp(sign * r.evals[i + 1]));
    return { ply: i, loss, kind: loss >= 15 ? "blunder" : loss >= 10 ? "mistake" : loss >= 5 ? "inaccuracy" : null };
  });
}

// The gameplan verdict for one game. Same rules everywhere (list, review, report):
// the sequence + Stockfish fixes + your decisions; a deviation Stockfish rates as its own top
// move (or that costs under 2 points) is noted, not counted as leaving the plan.
export function planVerdict(r, plan) {
  const p = { ...checkPlan(r.moves, r.userColor, plan), ...gameplanSteps(r.moves, r.userColor, plan) };
  const L = losses(r);
  p.steps.forEach((st) => {
    if (st.kind === "off" && (r.best?.[st.ply] === st.san || (L[st.ply] && r.evals && L[st.ply].loss < 2))) {
      st.kind = "ok"; st.note += " — but your move was just as good by Stockfish";
    }
  });
  const off = p.steps.find((st) => st.kind === "off");
  p.firstOff = off ? { ply: off.ply, san: off.san, note: off.note, expect: off.expect?.moves || [] } : null;
  return { p, L };
}

/* ------------------------------------------------------- on-device analysis */
const AN = "oc.analysed.v1", AN_KEEP = 120;
const anLoad = () => { try { return JSON.parse(localStorage.getItem(AN)) || {}; } catch { return {}; } };
export const analysedHere = (id) => anLoad()[id] || null;
function anSave(id, add) {
  const saved = anLoad();
  saved[id] = add;
  const ids = Object.keys(saved);
  while (ids.length > AN_KEEP) delete saved[ids.shift()];
  try { localStorage.setItem(AN, JSON.stringify(saved)); } catch { /* full: keep for this session only */ }
}

// Stockfish on this device, every position. onStep(i, total) returning false cancels.
export async function analyseHere(r, onStep, depth = 10) {
  const g = new Chess(), fens = [g.fen()];
  for (const san of r.moves) { g.move(san); fens.push(g.fen()); }
  const evals = [], best = [];
  const eng = getEngine();
  for (let i = 0; i < fens.length; i++) {
    const a = await eng.analyse(fens[i], depth);
    evals.push(i % 2 === 0 ? a.cp : -a.cp);
    let san = null;
    try { if (a.best && a.best !== "(none)") san = new Chess(fens[i]).move({ from: a.best.slice(0, 2), to: a.best.slice(2, 4), promotion: a.best[4] || "q" }).san; } catch { /* */ }
    best.push(san);
    if (onStep && onStep(i + 1, fens.length) === false) return null;
  }
  const add = { evals, best: best.slice(0, r.moves.length), depth };
  if (r.id) anSave(r.id, add);
  return add;
}

/* --------------------------------------------------------------- the list */
const reviewCache = new Map();
async function reviewFile(id) {
  if (!reviewCache.has(id)) reviewCache.set(id, getJSON(`data/reviews/${id}.json`, { cache: "no-cache" }).catch(() => null));
  return reviewCache.get(id);
}

async function lichessGames(max) {
  const tok = lichessToken();
  if (!tok || window.OC_ARTIFACT) return { games: null, why: window.OC_ARTIFACT ? "artifact" : "signed-out" };
  const q = new URLSearchParams({ max, moves: "true", opening: "true", evals: "true", finished: "true", sort: "dateDesc" });
  const r = await fetch(`${LI}/api/games/user/${USER}?${q}`, { headers: { Accept: "application/x-ndjson", Authorization: `Bearer ${tok}` } });
  if (r.status === 401) return { games: null, why: "expired" };
  if (!r.ok) return { games: null, why: "offline" };
  const games = (await r.text()).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((g) => g && g.variant === "standard" && !g.initialFen && g.moves && g.speed !== "correspondence"
      && !["aborted", "noStart", "started", "created"].includes(g.status));
  return { games, why: null };
}

// Lichess's per-move accuracy from the drop in your winning chance (100 = no loss).
export const moveAccuracy = (loss) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
export const PHASES = [["Opening", "moves 1–12", 0, 24], ["Middlegame", "moves 13–30", 24, 60], ["Endgame", "move 31 on", 60, Infinity]];
export const BY_MOVE = 15;   // per-move accuracy is kept for your first 15 moves

// Your accuracy in one game: overall, per phase and per move number (null where no engine data).
function accuracy(r) {
  const none = { accGame: null, accPhase: PHASES.map(() => null), accMove: Array(BY_MOVE).fill(null) };
  if (!r.evals) return none;
  const me = r.userColor, sign = me === "white" ? 1 : -1, mine = [];
  r.moves.forEach((_, i) => {
    if ((i % 2 === 0) !== (me === "white") || r.evals[i] == null || r.evals[i + 1] == null) return;
    mine.push({ ply: i, acc: moveAccuracy(Math.max(0, wp(sign * r.evals[i]) - wp(sign * r.evals[i + 1]))) });
  });
  if (!mine.length) return none;
  const avg = (xs) => (xs.length ? xs.reduce((a, x) => a + x.acc, 0) / xs.length : null);
  return {
    accGame: avg(mine),
    accPhase: PHASES.map(([, , a, b]) => avg(mine.filter((x) => x.ply >= a && x.ply < b))),
    accMove: Array.from({ length: BY_MOVE }, (_, k) => mine.find((x) => Math.floor(x.ply / 2) === k)?.acc ?? null),
  };
}

// One game, scored. r = review shape (moves may be the first 30 plies only).
function score(r, plan) {
  const { p, L } = planVerdict(r, plan);
  const me = r.userColor, sign = me === "white" ? 1 : -1;
  const mine = (i) => (i % 2 === 0) === (me === "white");
  const myOpen = L.filter((x) => x.ply < OPENING_PLIES && mine(x.ply));
  const res = r.result || resultOf(r);
  const meP = me === "white" ? r.white : r.black, oppP = me === "white" ? r.black : r.white;
  const end = Math.min(OPENING_PLIES, r.moves.length);
  return {
    id: r.id, createdAt: r.createdAt, speed: r.speed, rated: r.rated, userColor: me, result: res,
    points: res === "win" ? 1 : res === "draw" ? 0.5 : 0,
    opp: r.opp ?? oppP?.name, oppRating: r.oppRating ?? oppP?.rating, myRating: r.myRating ?? meP?.rating, ratingDiff: meP?.diff ?? null,
    opening: typeof r.opening === "string" ? r.opening : r.opening?.name, moves: r.moves,
    system: p.system.name + (p.system.branch ? ` · ${p.system.branch}` : ""), systemId: p.systemId,
    onPlan: !p.firstOff, firstOff: p.firstOff, complete: p.complete,
    engine: r.evals ? (r.depth ? (r.depth >= 13 ? "sim" : "device") : "lichess") : null,
    win12: r.evals && r.evals[end] != null ? wp(sign * r.evals[end]) : null,
    errors12: r.evals ? myOpen.filter((x) => x.kind === "mistake" || x.kind === "blunder").length : null,
    blunders12: r.evals ? myOpen.filter((x) => x.kind === "blunder").length : null,
    ...accuracy(r),
  };
}

// {games:[scored, newest first], live: bool, why: reason Lichess wasn't used, pendingEngine: [review-shape games without evals]}
export async function loadGames(plan, { max = 100 } = {}) {
  let index = [];
  try { index = await getJSON("data/reviews/index.json", { cache: "no-cache" }); } catch { /* none yet */ }
  let live = { games: null, why: "offline" };
  try { live = await lichessGames(max); } catch { /* offline: reviews still work */ }
  await loadBook();

  const byId = new Map();
  for (const g of live.games || []) byId.set(g.id, fromLichess(g));
  for (const s of index) if (!byId.has(s.id)) byId.set(s.id, { ...s, white: null, black: null });
  const all = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, max);
  const reviewed = new Set(index.map((s) => s.id));

  // engine data: sim PC review > Lichess analysis > this device
  const games = await Promise.all(all.map(async (r) => {
    if (reviewed.has(r.id)) {
      const f = await reviewFile(r.id);
      if (f) r = { ...r, ...f, opening: f.opening, result: undefined, white: f.white, black: f.black };
    }
    if (!r.evals) { const h = analysedHere(r.id); if (h) r = { ...r, ...h }; }
    return r;
  }));
  return { games: games.map((r) => score(r, plan)), raw: games, live: !!live.games, why: live.why };
}

/* ---------------------------------------------------------------- helpers */
export const mean = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
// trailing mean over the last k values that exist, for every position (oldest -> newest input)
export function rolling(values, k) {
  return values.map((_, i) => {
    const w = values.slice(0, i + 1).filter((x) => x != null).slice(-k);
    return w.length >= Math.min(k, 3) ? w.reduce((a, b) => a + b, 0) / w.length : null;
  });
}
