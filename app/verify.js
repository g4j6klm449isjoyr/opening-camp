// The gameplan, checked by Stockfish before the app ever recommends it.
// Rule: the sequence move is the plan only if it costs less than PLAN_TOLERANCE points of
// winning chance against Stockfish's best move; otherwise Stockfish's move IS the plan here.
import { Chess } from "./vendor/chess.js";
import { getEngine } from "./engine.js";
import { expected, key } from "./book.js";
import { log } from "./log.js";

export const PLAN_TOLERANCE = 5;   // percentage points of winning chance
const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const cache = new Map();

// -> {moves:[san], kind, note, best:{san,cp}, planLoss} ; kind adds "engine" (sequence overruled)
export async function verifiedExpected(sans, color, plan) {
  const g = new Chess();
  sans.forEach((s) => g.move(s));
  const fen = g.fen(), k = key(fen);
  if (g.isGameOver()) return null;
  const exp = expected(sans, color, plan);
  const ck = k + "|" + (exp ? exp.kind + ":" + exp.moves.join(",") : "none");
  if (cache.has(ck)) return cache.get(ck);
  const eng = getEngine();
  const [top] = await eng.lines(fen, 12, 1);
  const toSan = (u) => new Chess(fen).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || "q" }).san;
  const best = { san: toSan(top.pv[0]), cp: top.cp };
  let out;
  if (!exp) {
    out = { moves: [best.san], kind: "engine", note: "Your sequence has no safe move here, so the plan is Stockfish's move.", best, planLoss: null };
  } else {
    // judge every acceptable plan move; keep those within tolerance
    const judged = [];
    for (const san of exp.moves) {
      const m = new Chess(fen).move(san);
      const u = m.from + m.to + (m.promotion || "");
      const cp = u === top.pv[0] ? top.cp : (await eng.evalMove(fen, u)).cp;
      judged.push({ san, loss: Math.max(0, wp(best.cp) - wp(cp)) });
    }
    const ok = judged.filter((j) => j.loss < PLAN_TOLERANCE);
    if (ok.length) out = { ...exp, moves: ok.map((j) => j.san), best, planLoss: Math.min(...ok.map((j) => j.loss)) };
    else {
      const worst = judged[0];
      out = { moves: [best.san], kind: "engine", best, planLoss: worst.loss, overruled: worst.san,
        note: `The sequence move ${worst.san} would cost ${worst.loss.toFixed(0)} points of winning chance here, so the plan is ${best.san}.` };
    }
  }
  cache.set(ck, out);
  log("plan-check", { fen, sans: sans.join(" "), color, raw: exp && { kind: exp.kind, moves: exp.moves }, result: { kind: out.kind, moves: out.moves, overruled: out.overruled || null, planLoss: out.planLoss }, best });
  return out;
}
