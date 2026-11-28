// Opening book (real Lichess replies at your benchmark), decision points and the gameplan
// expectation for any position.
import { Chess } from "./vendor/chess.js";
import { nextPlanMove, SYSTEMS, slotFor } from "./plan.js";

export const key = (fen) => fen.split(" ").slice(0, 4).join(" ");
const DEC = "oc.decisions.v1", EXP = "oc.explored.v1", RATING = "oc.rating.v1";
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

let BOOK = null, SEC = null;
export async function loadBook() {
  if (BOOK) return BOOK;
  const get = async (f) => { try { const r = await fetch(f, { cache: "no-cache" }); return r.ok ? await r.json() : null; } catch { return null; } };
  const [b, s] = await Promise.all([get("data/book.json"), get("data/secondary.json")]);
  BOOK = b || { opp: {}, us: {}, buckets: [], mids: {}, bench: null };
  SEC = s || { openings: [], nodes: {} };
  if (!BOOK.levels && SEC.levels) Object.assign(BOOK, { levels: SEC.levels, buckets: SEC.buckets, mids: SEC.mids });
  // line the secondary counts up with the book's level order
  if (SEC.levels && BOOK.levels && SEC.levels.join() !== BOOK.levels.join()) {
    const idx = BOOK.levels.map((l) => SEC.levels.indexOf(l));
    for (const n of Object.values(SEC.nodes)) n.lv = n.lv.map(([u, s2, c]) => [u, s2, idx.map((i) => (i < 0 ? 0 : c[i]))]);
  }
  return BOOK;
}
// Secondary-opening data: {openings: [{id, name, color, line, why, score, traps}], nodes}
export const secondaryData = () => SEC || { openings: [], nodes: {} };

// Live benchmark = blitz rating + 200, in 50-point steps. Falls back to the last known rating.
export async function benchmark() {
  let rating = load(RATING, null);
  try {
    const u = await (await fetch("https://lichess.org/api/user/hawkmelee")).json();
    rating = u.perfs.blitz.rating;
    save(RATING, rating);
  } catch { /* offline */ }
  rating ??= BOOK?.rating ?? 1600;
  return { rating, bench: Math.floor((rating + 200) / 50) * 50 };
}

function weights(bench) {
  const b = BOOK.buckets, mids = b.map((x) => BOOK.mids[x]);
  if (!b.length) return {};
  if (bench <= mids[0]) return { 0: 1 };
  if (bench >= mids.at(-1)) return { [b.length - 1]: 1 };
  const i = mids.findIndex((m) => m > bench);
  const t = (bench - mids[i - 1]) / (mids[i] - mids[i - 1]);
  return { [i - 1]: 1 - t, [i]: t };
}

// Replies players at your benchmark choose here: [{uci, san, share}], most common first.
export function replies(fen, bench, useSec = false) {
  const node = BOOK?.opp[key(fen)] || (useSec ? SEC?.nodes[key(fen)]?.lv : null);
  if (!node) return [];
  const w = weights(bench);
  const raw = node.map(([uci, san, counts]) => ({ uci, san, n: Object.entries(w).reduce((a, [i, wt]) => a + wt * counts[i], 0) }));
  const tot = raw.reduce((a, r) => a + r.n, 0) || 1;
  return raw.map((r) => ({ ...r, share: r.n / tot })).filter((r) => r.share > 0).sort((a, b) => b.share - a.share);
}

// Rows for any position in the book (opponent or your move): [uci, san, [count per level]]
const rowsAt = (fen) => BOOK?.opp[key(fen)] || BOOK?.us[key(fen)]?.lv || SEC?.nodes[key(fen)]?.lv || null;

// Level choices for the Explore tab: [{id, label}]; "bench" is the blended target level.
export function levelChoices(rating, bench) {
  const lv = BOOK?.levels || [];
  const own = lv.filter((x) => x !== "masters" && x <= rating).at(-1);
  const out = [];
  if (own != null) out.push({ id: lv.indexOf(own), label: `Your level (${own}–${own + 199})` });
  out.push({ id: "bench", label: `Target ${bench} (your rating + 200)` });
  lv.forEach((x, i) => { if (x !== "masters" && x !== own) out.push({ id: i, label: `${x}–${x === 2500 ? "" : x + 199}` }); });
  if (lv.includes("masters")) out.push({ id: lv.indexOf("masters"), label: "Masters (2200+ over the board)" });
  return out;
}

// Moves played here at one level: [{uci, san, share, n}], most common first.
export function movesAt(fen, level, bench) {
  const rows = rowsAt(fen);
  if (!rows) return [];
  const w = level === "bench" ? weights(bench) : { [level]: 1 };
  const raw = rows.map(([uci, san, counts]) => ({ uci, san, n: Object.entries(w).reduce((a, [i, wt]) => a + wt * (counts[i] || 0), 0) }));
  const tot = raw.reduce((a, r) => a + r.n, 0) || 1;
  return raw.map((r) => ({ ...r, share: r.n / tot })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n);
}

export function pickReply(fen, bench, commonOnly, useSec = false) {
  let rs = replies(fen, bench, useSec);
  if (!rs.length) return null;
  if (commonOnly) {
    let cum = 0;
    rs = rs.filter((r) => { const keep = cum < 0.85; cum += r.share; return keep; });
  }
  const tot = rs.reduce((a, r) => a + r.share, 0);
  let x = Math.random() * tot;
  for (const r of rs) { x -= r.share; if (x <= 0) return r; }
  return rs[0];
}

export const decisions = () => load(DEC, {});
export function decide(k, san) { const d = decisions(); if (san) d[k] = san; else delete d[k]; save(DEC, d); }
export const explored = () => load(EXP, {});
export function noteExplored(k, san) { const e = explored(); (e[k] ||= {})[san] = (e[k][san] || 0) + 1; save(EXP, e); }

// What the gameplan wants in this position: {moves:[san], kind:'plan'|'fix'|'fork'|'decided', node}
// moves = all acceptable moves; null when the plan has nothing to say (setup finished, off-book).
// A decision point is raised only where you will really meet it (reached in 2%+ of your games)
// and only between moves of your own system: other openings or move orders that leave the
// system are not "equal options" for a fixed sequence.
export const DECISION_REACH = 0.02;
function systemAlts(fork, fen, systems, first) {
  return fork.filter((san) => {
    let m;
    try { m = new Chess(fen).move(san); } catch { return false; }
    const clean = san.replace(/[+#]/g, "");
    return systems.some((S) => (first ? S.first.includes(clean)
      : [...S.targets, ...(S.branches || []).flatMap((b) => b.targets)].some((t) => t.p === m.piece && t.sq.includes(m.to)) || (S.extras || []).includes(clean) || !!m.captured));
  });
}
const mySystems = (color, plan) => (color === "white" ? [plan.white] : [plan.vs_e4, plan.vs_d4, plan.vs_other]).map((s) => SYSTEMS[s]).filter(Boolean);

export function expected(sans, color, plan) {
  const g = new Chess();
  sans.forEach((s) => g.move(s));
  const fen = g.fen(), k = key(fen);
  const node = BOOK?.us[k];
  const p = nextPlanMove(sans, color, plan);
  // book notes were made against the sequence at build time; use them only if it still agrees
  const fresh = node && (!node.plan || node.plan === p);
  if (fresh && node.fix) return { moves: [node.fix], kind: "fix", node, key: k };
  if (fresh && node.fork && p) {
    const first = sans.length < 2;
    const alts = systemAlts(node.fork, fen, [SYSTEMS[plan[slotFor(color, sans)]]], first);
    const d = decisions()[k];
    if (d && alts.includes(d)) return { moves: [d], kind: "decided", node, key: k };
    if (alts.length > 1 && alts.includes(p)) {
      const ordered = [p, ...alts.filter((x) => x !== p)];
      if ((node.reach ?? 1) >= DECISION_REACH) return { moves: ordered, kind: "fork", node, key: k };
      return { moves: ordered, kind: "plan", node, key: k };   // rare position: equal options all accepted, no prompt
    }
  }
  return p ? { moves: [p], kind: "plan", node, key: k } : null;
}

// Decision points worth deciding, most-met first (see DECISION_REACH).
export function forkList(plan) {
  return Object.entries(BOOK?.us || {})
    .filter(([, n]) => n.fork && (n.reach ?? 1) >= DECISION_REACH)
    .map(([k, n]) => {
      const color = k.split(" ")[1] === "w" ? "white" : "black";
      const fen = k + " 0 1";
      const g = new Chess(fen), at = (sq) => g.get(sq);
      const first = color === "white" ? k.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR") : k.startsWith("rnbqkbnr/pppppppp/");
      // which of your Black systems this is (by White's centre pawns)
      const slot = color === "white" ? "white" : at("e4")?.type === "p" && at("e4").color === "w" && at("d2") ? "vs_e4"
        : at("d4")?.type === "p" && at("d4").color === "w" ? "vs_d4" : "vs_other";
      const fork = plan ? systemAlts(n.fork, fen, [SYSTEMS[plan[slot]]].filter(Boolean), first) : n.fork;
      return { key: k, ...n, fork };
    })
    .filter((f) => f.fork.length > 1)
    .sort((a, b) => (b.reach ?? 0) - (a.reach ?? 0));
}
export const fixList = () => Object.entries(BOOK?.us || {}).filter(([, n]) => n.fix && (n.reach ?? 1) >= 0.005)
  .map(([k, n]) => ({ key: k, ...n })).sort((a, b) => (b.reach ?? 0) - (a.reach ?? 0));

// Move-by-move verdicts against the gameplan (sequence + Stockfish fixes + your decisions).
// Returns {steps:[{ply, san, kind, note}], firstOff}
export function gameplanSteps(moves, color, plan) {
  const me = color === "white" ? 0 : 1;
  const steps = [];
  let firstOff = null;
  const g = new Chess();
  for (let ply = 0; ply < moves.length && ply < 24; ply++) {
    if (ply % 2 !== me) { g.move(moves[ply]); continue; }
    const exp = expected(moves.slice(0, ply), color, plan);
    if (!exp) break;
    const inCheck = g.inCheck();
    const mv = g.move(moves[ply]);
    g.undo();
    const attacked = g.isAttacked(mv.from, me === 0 ? "b" : "w");
    g.move(moves[ply]);
    let kind, note = "";
    if (exp.moves.includes(mv.san)) {
      kind = "plan";
      if (exp.kind === "fork") note = `decision point: ${exp.moves.join(" or ")} — explore both, then choose`;
    } else if ((inCheck || attacked || mv.captured) && exp.kind === "plan") {
      kind = "ok"; note = inCheck ? "out of check" : mv.captured ? "capture" : "moved an attacked piece";
    } else {
      kind = "off";
      note = exp.kind === "fix" ? `Gameplan (corrected by Stockfish): ${exp.moves[0]}`
        : exp.kind === "decided" ? `You chose ${exp.moves[0]} here`
        : exp.kind === "fork" ? `Gameplan: ${exp.moves.join(" or ")}`
        : `The sequence says ${exp.moves[0]} here`;
    }
    steps.push({ ply, san: mv.san, kind, note, expect: exp });
    if (!firstOff && kind === "off") firstOff = { ply, san: mv.san, note };
  }
  return { steps, firstOff };
}
