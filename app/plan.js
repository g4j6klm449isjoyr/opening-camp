// The repertoire as checkable rules, and the checker that compares a game against them.
import { Chess } from "./vendor/chess.js";

// Each system: first = allowed first move (White) or reply (Black);
// targets = squares the setup must occupy (p = piece type, sq = any of these squares);
// targets are IN SEQUENCE: the checker expects them in exactly this order.
const T = (p, sq, label) => ({ p, sq: [].concat(sq), label });
export const SYSTEMS = {
  london: { name: "London System", color: "w", first: ["d4"],
    targets: [T("p", "d4", "d4"), T("b", ["f4", "g3", "h2"], "Bf4"), T("p", "e3", "e3"), T("n", ["f3", "e5"], "Nf3"),
      T("p", "c3", "c3"), T("n", "d2", "Nbd2"), T("b", "d3", "Bd3"), T("k", "g1", "O-O")],
    order: [["Bf4", "e3"]], extras: ["h3", "Bg3", "Bh2", "Ne5", "a4", "Qe2", "Qb3", "Qc2", "Rfe1", "Re1"],
    // Standing rule: when ...Bd6 offers to trade off the London bishop, keep it with Bg3
    // (meet ...Bxg3 with hxg3, which opens the h-file for the rook).
    rules: [(g) => {
      const b = g.get("f4"), o = g.get("d6");
      return b?.type === "b" && b.color === "w" && o?.type === "b" && o.color === "b" && !g.get("e5") ? "Bg3" : null;
    }, (g) => {
      // ...c4 locks the queenside: hit the chain at once with b3 (Stockfish's choice at every step)
      const c4 = g.get("c4"), b2 = g.get("b2");
      return c4?.type === "p" && c4.color === "b" && b2?.type === "p" && b2.color === "w" ? "b3" : null;
    }] },
  qg: { name: "Queen's Gambit", color: "w", first: ["d4"],
    targets: [T("p", "d4", "d4"), T("p", "c4", "c4"), T("n", "c3", "Nc3"), T("b", ["g5", "h4", "f4"], "Bg5"),
      T("p", "e3", "e3"), T("n", "f3", "Nf3"), T("r", "c1", "Rc1"), T("b", ["d3", "e2"], "Bd3"), T("k", "g1", "O-O")],
    order: [["Bg5", "e3"]], extras: ["Bh4", "Qc2", "cxd5", "a3", "h3"] },
  larsen: { name: "1.b3 system", color: "w", first: ["b3"],
    targets: [T("p", "b3", "b3"), T("b", "b2", "Bb2"), T("p", "e3", "e3"), T("n", "f3", "Nf3"), T("p", "c4", "c4"),
      T("b", "e2", "Be2"), T("k", "g1", "O-O")],
    order: [["Nf3", "c4"]], extras: ["d3", "a3", "h3", "Qc2", "Nc3"] },
  caro: { name: "Caro-Kann", color: "b", first: ["c6"],
    // main sequence (3.Nc3/3.Nd2 dxe4 and most other tries)
    targets: [T("p", "c6", "c6"), T("p", "d5", "d5"), T("p", "e4", "dxe4"), T("b", ["f5", "g6", "h7"], "Bf5"), T("n", "d7", "Nd7"),
      T("p", "e6", "e6"), T("n", "f6", "Ngf6"), T("b", ["e7", "d6"], "Be7"), T("k", "g8", "O-O"), T("p", "c5", "c5")],
    branches: [{ name: "Advance (3.e5)", test: (m) => m[4] === "e5",
      targets: [T("p", "c6", "c6"), T("p", "d5", "d5"), T("b", ["f5", "g6", "h7"], "Bf5"), T("p", "e6", "e6"),
        T("p", "c5", "c5"), T("n", "c6", "Nc6"), T("q", "b6", "Qb6")] }],
    order: [], extras: [] },
  sicilian_nc6: { name: "Sicilian, ...Nc6 and ...g6", color: "b", first: ["c5"],
    targets: [T("p", "c5", "c5"), T("n", "c6", "Nc6"), T("p", "g6", "g6"), T("b", "g7", "Bg7"), T("n", "f6", "Nf6"),
      T("k", "g8", "O-O"), T("p", "d6", "d6")],
    order: [["Bg7", "Nf6"]], extras: ["cxd4", "Nxd4", "a6", "Qa5", "Bd7", "Be6"] },
  alekhine: { name: "Alekhine", color: "b", first: ["Nf6"],
    targets: [T("n", ["f6", "d5", "b6"], "Nf6"), T("p", "d6", "d6"), T("b", ["g4", "h5", "g6"], "Bg4"), T("p", "e6", "e6"),
      T("b", "e7", "Be7"), T("k", "g8", "O-O")],
    order: [["Bg4", "e6"]], extras: ["Nd5", "Nb6", "dxe5", "Nc6", "c6"] },
  kid: { name: "King's Indian setup", color: "b", first: ["Nf6", "g6"],
    targets: [T("n", "f6", "Nf6"), T("p", "g6", "g6"), T("b", "g7", "Bg7"), T("k", "g8", "O-O"), T("p", "d6", "d6"),
      T("n", "d7", "Nbd7"), T("p", "e5", "e5")],
    order: [["d6", "e5"]], extras: ["Nbd7", "Nc6", "Na6", "h6", "a5", "c6", "Re8", "exd4", "cxd4"] },
  qgd: { name: "Queen's Gambit Declined", color: "b", first: ["d5"],
    targets: [T("p", "d5", "d5"), T("p", "e6", "e6"), T("n", "f6", "Nf6"), T("b", "e7", "Be7"), T("k", "g8", "O-O"),
      T("p", ["h6", "b6", "c6", "c5"], "h6/b6")],
    order: [], extras: ["Nbd7", "dxc4", "c6", "c5", "b6", "Bb7", "Nxd5", "exd5"] },
  benoni: { name: "Benoni", color: "b", first: ["Nf6", "c5"],
    targets: [T("n", "f6", "Nf6"), T("p", "c5", "c5"), T("p", ["e6", "d5"], "e6"), T("p", "d6", "d6"), T("p", "g6", "g6"),
      T("b", "g7", "Bg7"), T("k", "g8", "O-O")],
    order: [], extras: ["exd5", "a6", "Re8", "Nbd7", "Na6"] },
  reversed_sicilian: { name: "...e5 vs 1.c4", color: "b", first: ["e5"],
    targets: [T("p", "e5", "e5"), T("n", "f6", "Nf6"), T("n", "c6", "Nc6"), T("p", "d5", "d5"), T("b", "e7", "Be7"),
      T("k", "g8", "O-O")],
    order: [], extras: ["Nxd5", "Nb6", "d6", "g6", "Bg7"] },
};
SYSTEMS.kid_universal = { ...SYSTEMS.kid };

export const slotFor = (color, moves) =>
  color === "white" ? "white" : moves[0] === "e4" ? "vs_e4" : moves[0] === "d4" ? "vs_d4" : "vs_other";

const SAN_CLEAN = (s) => s.replace(/[+#!?]/g, "");

// The plan is a fixed SEQUENCE: each move should be the next setup move in order.
// Exceptions ("forced"): captures/recaptures, getting out of check, moving a threatened piece.
// If the next planned move is impossible right now, the next possible one in order is expected.
// Returns {slot, systemId, system, steps, firstOff, reached, missing, complete, completeAt}
export function checkPlan(moves, color, plan) {
  const slot = slotFor(color, moves);
  const systemId = plan[slot];
  const base = SYSTEMS[systemId];
  const branch = (base.branches || []).find((b) => b.test(moves));
  const sys = branch ? { ...base, targets: branch.targets, branch: branch.name } : base;
  const me = color === "white" ? "w" : "b";
  const g = new Chess();
  const has = (t) => t.sq.some((sq) => { const pc = g.get(sq); return pc && pc.color === me && pc.type === t.p; });
  const steps = [];
  let firstOff = null, myCount = 0, completeAt = null;
  const reached = new Set();

  for (let ply = 0; ply < moves.length && myCount < 12; ply++) {
    const mine = (ply % 2 === 0) === (me === "w");
    if (!mine) { try { g.move(moves[ply]); } catch { break; } continue; }
    const open = sys.targets.filter((t) => !reached.has(t.label));
    if (!open.length) break;
    const legal = g.moves({ verbose: true });
    const can = (t) => legal.some((m) => m.piece === t.p && t.sq.includes(m.to));
    const expected = open.find(can) || null;
    const inCheck = g.inCheck();
    let mv;
    try { mv = g.move(moves[ply]); } catch { break; }
    myCount++;
    const wasAttacked = (() => { g.undo(); const a = g.isAttacked(mv.from, me === "w" ? "b" : "w"); g.move(mv.san); return a; })();
    const newly = open.filter((t) => has(t));
    newly.forEach((t) => reached.add(t.label));
    let kind, note = "";
    if (myCount === 1 && !sys.first.includes(SAN_CLEAN(mv.san))) {
      kind = "off"; note = `The sequence starts with ${sys.first.join(" or ")}`;
    } else if (expected && newly.includes(expected)) {
      kind = "plan";
    } else if (newly.length) {
      kind = "order"; note = `Right idea, wrong order: the sequence says ${expected ? expected.label : newly[0].label} here`;
    } else if (mv.captured || inCheck || wasAttacked) {
      kind = "ok"; note = mv.captured ? "capture" : inCheck ? "out of check" : "moved an attacked piece";
    } else {
      kind = "off"; note = expected ? `The sequence says ${expected.label} here` : `Setup still needs ${open.map((t) => t.label).join(", ")}`;
    }
    steps.push({ ply, san: mv.san, kind, note, expected: expected?.label || null });
    if (!firstOff && (kind === "off" || kind === "order")) firstOff = { ply, san: mv.san, note, expected: expected?.label || null };
    if (completeAt === null && sys.targets.every((t) => reached.has(t.label))) completeAt = ply;
  }
  const missing = sys.targets.filter((t) => !reached.has(t.label)).map((t) => t.label);
  return { slot, systemId, system: sys, steps, firstOff, reached: [...reached], missing, complete: !missing.length, completeAt };
}

export const moveLabel = (ply, san) => `${Math.floor(ply / 2) + 1}${ply % 2 ? "…" : "."}${san}`;

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
// Cheap safety net: a sequence move must not drop material on its square
// (attacked by a cheaper piece, or attacked and undefended). Engine checks come on top.
export function safeMove(fen, m) {
  if (m.piece === "k") return true;
  const g = new Chess(fen);
  g.move(m.san);
  const them = g.turn(), us = them === "w" ? "b" : "w";
  const att = g.attackers(m.to, them);
  if (!att.length) return true;
  const cheapest = Math.min(...att.map((sq) => VAL[g.get(sq).type]));
  if (cheapest < VAL[m.piece]) return false;
  const gain = m.captured ? VAL[m.captured] : 0;
  return g.attackers(m.to, us).length > 0 || gain >= VAL[m.piece];
}

// The move the sequence calls for in the current position (SAN), or null if the setup is
// complete / no planned move is possible. Used by the opening-book builder and practice hints.
export function nextPlanMove(moves, color, plan) {
  const slot = slotFor(color, moves);
  const base = SYSTEMS[plan[slot]];
  const branch = (base.branches || []).find((b) => b.test(moves));
  const targets = branch ? branch.targets : base.targets;
  const me = color === "white" ? "w" : "b";
  const g = new Chess();
  const reached = new Set();
  const has = (t) => t.sq.some((sq) => { const pc = g.get(sq); return pc && pc.color === me && pc.type === t.p; });
  for (const san of moves) {
    g.move(san);
    targets.forEach((t) => { if (has(t)) reached.add(t.label); });
  }
  if (g.turn() !== me) return null;
  const legal = g.moves({ verbose: true });
  // recapture first if the opponent just took something
  const last = g.history({ verbose: true }).at(-1);
  if (last?.captured) {
    const re = legal.filter((m) => m.to === last.to).sort((a, b) => "pnbrqk".indexOf(a.piece) - "pnbrqk".indexOf(b.piece))[0];
    if (re) return re.san;
  }
  // the system's standing rules (e.g. London: answer ...Bd6 with Bg3)
  for (const rule of base.rules || []) {
    const m = legal.find((x) => x.san === rule(g));
    if (m && safeMove(g.fen(), m)) return m.san;
  }
  // pieces already standing on a finished setup square stay put
  const parked = new Set(targets.filter((t) => t.p !== "p" && reached.has(t.label)).flatMap((t) => t.sq));
  const myMoves = moves.filter((_, i) => (i % 2 === 0) === (me === "w")).length;
  const fen = g.fen();
  if (myMoves === 0) {
    const first = legal.find((m) => base.first.includes(m.san));
    if (first) return first.san;
  }
  for (const t of targets) {
    if (reached.has(t.label)) continue;
    for (const sq of t.sq) {
      const m = legal.find((x) => x.piece === t.p && x.to === sq && !parked.has(x.from) && (t.p !== "k" || x.flags.includes("k")));
      if (m && safeMove(fen, m)) return m.san;
    }
  }
  return null;
}
