// Adds `reach` to each own-move node of app/data/book.json: the share of your games (at your
// benchmark) that arrive at that position when you follow the gameplan. Lets the app raise
// only decision points you will actually meet. Run after build_book.mjs (chess_watch does).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const { Chess } = await import(pathToFileURL(join(ROOT, "app/vendor/chess.js")).href);
const { nextPlanMove } = await import(pathToFileURL(join(ROOT, "app/plan.js")).href);
const FILE = join(ROOT, "app/data/book.json");
const book = JSON.parse(readFileSync(FILE, "utf8"));
const key = (fen) => fen.split(" ").slice(0, 4).join(" ");
const mids = book.buckets.map((b) => book.mids[b]);
const w = (() => {
  if (book.bench <= mids[0]) return { 0: 1 };
  if (book.bench >= mids.at(-1)) return { [mids.length - 1]: 1 };
  const i = mids.findIndex((m) => m > book.bench), t = (book.bench - mids[i - 1]) / (mids[i] - mids[i - 1]);
  return { [i - 1]: 1 - t, [i]: t };
})();
for (const n of Object.values(book.us)) n.reach = 0;

function walk(color, sans, p) {
  if (p < 0.001) return;
  const g = new Chess();
  sans.forEach((s) => g.move(s));
  const k = key(g.fen());
  const myTurn = (g.turn() === "w") === (color === "white");
  if (myTurn) {
    const n = book.us[k];
    if (!n) return;
    n.reach += p;
    const mv = n.fix || nextPlanMove(sans, color, book.plan) || n.plan;
    try { new Chess(g.fen()).move(mv); } catch { return; }
    walk(color, [...sans, mv], p);
    return;
  }
  const rows = book.opp[k];
  if (!rows) return;
  const n = rows.map(([, san, c]) => [san, Object.entries(w).reduce((a, [i, x]) => a + x * (c[i] || 0), 0)]);
  const tot = n.reduce((a, [, x]) => a + x, 0) || 1;
  for (const [san, x] of n) walk(color, [...sans, san], p * (x / tot));
}
walk("white", [], 1);
walk("black", [], 1);
for (const n of Object.values(book.us)) n.reach = +n.reach.toFixed(4);
writeFileSync(FILE, JSON.stringify(book));
const forks = Object.values(book.us).filter((n) => n.fork);
console.log(`reach added. forks reached in >=2% of games: ${forks.filter((n) => n.reach >= 0.02).length} of ${forks.length}; >=1%: ${forks.filter((n) => n.reach >= 0.01).length}`);
