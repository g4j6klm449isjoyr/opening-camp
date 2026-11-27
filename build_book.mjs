// Builds app/data/book.json: what real Lichess players answer to YOUR sequences, at your
// benchmark (current blitz rating + 200, in 50-point steps), plus Stockfish checks of your
// own moves: "fix" where the sequence move is clearly bad, "fork" where 2-3 moves are equally good.
//
// Usage: node build_book.mjs [--force]
// Needs .lichess_token (the Opening Explorer requires sign-in) and Stockfish (CHESS_ENGINE).
// Rebuilds only when the benchmark leaves the covered range or the book is >7 days old.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const { Chess } = await import(pathToFileURL(join(ROOT, "app/vendor/chess.js")).href);
const { nextPlanMove } = await import(pathToFileURL(join(ROOT, "app/plan.js")).href);
const OUT = join(ROOT, "app/data/book.json");
const USER = "hawkmelee";
const TOKEN = readFileSync(join(ROOT, ".lichess_token"), "utf8").trim();
const ENGINE = process.env.CHESS_ENGINE || join(ROOT, "tools/stockfish/stockfish-windows-x86-64-universal.exe");
const PLAN = JSON.parse(readFileSync(join(ROOT, "app/data/app-data.json"), "utf8")).plan;

export const BUCKETS = [1400, 1600, 1800, 2000, 2200, 2500];
export const MID = { 1400: 1500, 1600: 1700, 1800: 1900, 2000: 2100, 2200: 2350, 2500: 2650 };
const SPEEDS = "blitz,rapid";
const MAX_MY_MOVES = 10, MIN_GAMES = 150, KEEP_SHARE = 0.01, EXPAND_SHARE = 0.04, MIN_PATH = 0.004;
const FORK_CP = 25, FIX_CP = 60, DEPTH = 16;

export const key = (fen) => fen.split(" ").slice(0, 4).join(" ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- benchmark
async function benchmark() {
  const u = await (await fetch(`https://lichess.org/api/user/${USER}`)).json();
  const rating = u.perfs.blitz.rating;
  return { rating, bench: Math.floor((rating + 200) / 50) * 50 };
}
const bucketsFor = (bench) => BUCKETS.filter((b) => MID[b] >= bench - 200 && MID[b] <= bench + 250);

// mix per-bucket counts into shares at a benchmark (linear between bucket midpoints)
export function weights(bench, buckets) {
  const mids = buckets.map((b) => MID[b]);
  if (bench <= mids[0]) return { [buckets[0]]: 1 };
  if (bench >= mids.at(-1)) return { [buckets.at(-1)]: 1 };
  const i = mids.findIndex((m) => m > bench);
  const t = (bench - mids[i - 1]) / (mids[i] - mids[i - 1]);
  return { [buckets[i - 1]]: 1 - t, [buckets[i]]: t };
}

// ---------------------------------------------------------------- explorer
let calls = 0;
const CACHE_FILE = join(ROOT, "analysis/explorer_cache.json");
const CACHE = existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, "utf8")) : {};
const saveCache = () => writeFileSync(CACHE_FILE, JSON.stringify(CACHE));
async function explore(uciMoves, bucket) {
  const url = bucket === "masters"
    ? `https://explorer.lichess.org/masters?moves=15&topGames=0&play=${uciMoves.join(",")}`
    : `https://explorer.lichess.org/lichess?variant=standard&speeds=${SPEEDS}&ratings=${bucket}&moves=15&topGames=0&recentGames=0&play=${uciMoves.join(",")}`;
  const hit = CACHE[url];
  if (hit && Date.now() - hit.t < 30 * 864e5) return hit.d;
  const d = await fetchExplorer(url);
  CACHE[url] = { t: Date.now(), d };
  if (calls % 25 === 0) saveCache();
  return d;
}
async function fetchExplorer(url) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
    calls++;
    if (r.status === 429) { await sleep(61000); continue; }
    if (!r.ok) throw new Error(`explorer ${r.status}`);
    await sleep(350);
    return r.json();
  }
  throw new Error("explorer kept rate-limiting");
}

// ---------------------------------------------------------------- engine (UCI)
class Engine {
  constructor(path) {
    this.p = spawn(path, [], { stdio: ["pipe", "pipe", "ignore"] });
    this.buf = ""; this.wait = null;
    this.p.stdout.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        this.wait?.(line);
      }
    });
    this.send("uci"); this.send("setoption name Threads value 1"); this.send("setoption name Hash value 64");
  }
  send(s) { this.p.stdin.write(s + "\n"); }
  // multipv analysis; returns [{uci, cp}] from side-to-move POV, best first
  analyse(fen, { multipv = 3, depth = DEPTH, searchmoves = null } = {}) {
    return new Promise((resolve) => {
      const lines = {};
      this.wait = (line) => {
        if (line.startsWith("info") && line.includes(" pv ") && line.includes("multipv")) {
          const k = +line.match(/multipv (\d+)/)[1];
          const sc = line.match(/score (cp|mate) (-?\d+)/);
          const cp = sc[1] === "cp" ? +sc[2] : (+sc[2] > 0 ? 1000 : -1000);
          lines[k] = { uci: line.split(" pv ")[1].split(" ")[0], cp };
        } else if (line.startsWith("bestmove")) {
          this.wait = null;
          resolve(Object.keys(lines).sort((a, b) => a - b).map((k) => lines[k]));
        }
      };
      this.send(`setoption name MultiPV value ${multipv}`);
      this.send(`position fen ${fen}`);
      this.send(`go depth ${depth}${searchmoves ? " searchmoves " + searchmoves : ""}`);
    });
  }
  quit() { this.send("quit"); }
}

// ---------------------------------------------------------------- tree walk
async function build(bench, rating) {
  const own = BUCKETS.filter((b) => b <= rating).at(-1);
  const buckets = [...new Set([own, ...bucketsFor(bench)])].sort((a, b) => a - b);
  const LEVELS = [...buckets, "masters"];
  // counts of every move at every level: {moves: Map uci->san, counts: uci->[n per level], totals: [n per level]}
  async function levels(ucis) {
    const moves = new Map(), counts = {}, totals = [];
    for (const [i, lv] of LEVELS.entries()) {
      const d = await explore(ucis, lv);
      totals[i] = d.white + d.draws + d.black;
      for (const m of d.moves) {
        if (!moves.has(m.uci)) moves.set(m.uci, m.san);
        (counts[m.uci] ||= LEVELS.map(() => 0))[i] = m.white + m.draws + m.black;
      }
    }
    // keep moves with at least 1% at some level
    const kept = [...moves.keys()].filter((u) => counts[u].some((n, i) => totals[i] && n / totals[i] >= KEEP_SHARE));
    return { moves, counts, totals, rows: kept.map((u) => [u, moves.get(u), counts[u]]) };
  }
  const w = weights(bench, buckets);
  const engine = new Engine(ENGINE);
  const opp = {}, us = {};

  async function walk(color, sans, ucis, pathP) {
    const g = new Chess();
    sans.forEach((s) => g.move(s));
    const k = key(g.fen());
    const myTurn = (g.turn() === "w") === (color === "white");
    const myMoves = sans.filter((_, i) => (i % 2 === 0) === (color === "white")).length;
    if (g.isGameOver() || myMoves >= MAX_MY_MOVES) return;

    if (myTurn) {
      if (us[k]?.visited) return;
      const planSan = nextPlanMove(sans, color, PLAN);
      if (!planSan) return;
      const node = { plan: planSan, visited: true };
      us[k] = node;
      node.lv = (await levels(ucis)).rows;
      const planUci = (() => { const m = new Chess(g.fen()).move(planSan); return m.from + m.to + (m.promotion || ""); })();
      const top = await engine.analyse(g.fen(), { multipv: 3 });
      const planEval = top.find((t) => t.uci === planUci) || (await engine.analyse(g.fen(), { multipv: 1, searchmoves: planUci }))[0];
      const best = top[0];
      const toSan = (u) => new Chess(g.fen()).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san;
      node.cp = planEval.cp; node.bestCp = best.cp;
      let next = [planSan];
      if (best.cp - planEval.cp > FIX_CP) {
        node.fix = toSan(best.uci); next = [node.fix];
      } else {
        const close = top.filter((t) => best.cp - t.cp <= FORK_CP && t.uci !== planUci);
        if (best.cp - planEval.cp <= FORK_CP && close.length) {
          node.fork = [planSan, ...close.slice(0, 2).map((t) => toSan(t.uci))];
          node.forkCp = Object.fromEntries([[planSan, planEval.cp], ...close.slice(0, 2).map((t) => [toSan(t.uci), t.cp])]);
          next = node.fork;
        }
      }
      for (const s of next) {
        const m = new Chess(g.fen()).move(s);
        await walk(color, [...sans, s], [...ucis, m.from + m.to + (m.promotion || "")], pathP);
      }
      return;
    }

    if (opp[k]) return;
    const L = await levels(ucis);
    const total = buckets.reduce((a, b) => a + (w[b] || 0) * L.totals[LEVELS.indexOf(b)], 0);
    if (total < MIN_GAMES) return;
    const share = (u) => buckets.reduce((a, b) => a + (w[b] || 0) * (L.counts[u]?.[LEVELS.indexOf(b)] || 0), 0) / total;
    const kept = L.rows.map((r) => r[0]);
    const moves = L.moves;
    opp[k] = L.rows;
    process.stdout.write(`\r${Object.keys(opp).length} opponent nodes, ${Object.keys(us).length} own, ${calls} explorer calls`);
    for (const u of kept) {
      const s = share(u);
      if (s < EXPAND_SHARE || pathP * s < MIN_PATH) continue;
      await walk(color, [...sans, moves.get(u)], [...ucis, u], pathP * s);
    }
  }

  await walk("white", [], [], 1);
  await walk("black", [], [], 1);
  engine.quit();
  for (const n of Object.values(us)) delete n.visited;
  saveCache();
  return { buckets, levels: LEVELS, own, opp, us };
}

const force = process.argv.includes("--force");
const { rating, bench } = await benchmark();
if (!force && existsSync(OUT)) {
  const old = JSON.parse(readFileSync(OUT, "utf8"));
  const fresh = Date.now() - Date.parse(old.built) < 7 * 864e5;
  const mids = old.buckets.map((b) => MID[b]);
  if (fresh && bench >= mids[0] && bench <= mids.at(-1)) {
    console.log(`book ok (benchmark ${bench}, covers ${mids[0]}-${mids.at(-1)})`);
    process.exit(0);
  }
}
console.log(`rating ${rating} -> benchmark ${bench}; building...`);
const book = await build(bench, rating);
writeFileSync(OUT, JSON.stringify({ built: new Date().toISOString(), rating, bench, speeds: SPEEDS, mids: MID, plan: PLAN, ...book }));
console.log(`\nwrote ${OUT}: ${Object.keys(book.opp).length} opponent nodes, ${Object.keys(book.us).length} own nodes, ` +
  `${Object.values(book.us).filter((n) => n.fix).length} fixes, ${Object.values(book.us).filter((n) => n.fork).length} decision points`);
