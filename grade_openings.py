"""Grade a player's opening play from the archived games using Stockfish.

For each standard game, every position in the first OPENING_MOVES moves is evaluated.
For the player's own moves we record the loss in win-probability versus the engine's
best move (Lichess-style: inaccuracy >= 5, mistake >= 10, blunder >= 15 percentage points),
plus the player's win% once the opening phase ends.

Usage:  python grade_openings.py [username]
Outputs: analysis/<user>_cache.json (per-game engine data, reused on reruns)
         reports/<user>_opening_report.md
         reports/<user>_opening_report.json
"""
import json
import math
import os
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import chess
import chess.engine

ROOT = Path(__file__).resolve().parent
USER = (sys.argv[1] if len(sys.argv) > 1 else "hawkmelee").lower()
ENGINE = Path(os.environ.get("CHESS_ENGINE", ROOT / "tools" / "stockfish" / "stockfish-windows-x86-64-universal.exe"))
NDJSON = ROOT / "archive" / f"{USER}.ndjson"
CACHE = ROOT / "analysis" / f"{USER}_cache.json"
REPORTS = ROOT / "reports"
OPENING_MOVES = 12          # full moves considered "the opening"
DEPTH = 14
WORKERS = int(os.environ.get("CHESS_WORKERS", max(1, (os.cpu_count() or 2) - 1)))
MIN_GAMES = 5               # minimum games for an opening to get its own grade


def win_pct(cp: int) -> float:
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def score_cp(score: chess.engine.PovScore, color: bool) -> int:
    return score.pov(color).score(mate_score=1000)


def analyse_game(args):
    gid, moves_san, user_white = args
    engine = chess.engine.SimpleEngine.popen_uci(str(ENGINE))
    engine.configure({"Threads": 1, "Hash": 32})
    try:
        board = chess.Board()
        user = chess.WHITE if user_white else chess.BLACK
        evals, fens, played, best = [], [], [], []
        limit = chess.engine.Limit(depth=DEPTH)
        for ply, san in enumerate(moves_san[: OPENING_MOVES * 2]):
            info = engine.analyse(board, limit)
            evals.append(score_cp(info["score"], user))
            fens.append(board.fen())
            best.append(board.san(info["pv"][0]) if info.get("pv") else None)
            mv = board.parse_san(san)
            played.append(san)
            board.push(mv)
        if board.is_game_over():
            outcome = board.outcome()
            end = 1000 if outcome.winner == user else (-1000 if outcome.winner is not None else 0)
        else:
            end = score_cp(engine.analyse(board, limit)["score"], user)
        evals.append(end)
        user_moves = []
        for ply in range(len(played)):
            if (ply % 2 == 0) != user_white:
                continue
            before, after = win_pct(evals[ply]), win_pct(evals[ply + 1])
            loss = max(0.0, before - after)
            user_moves.append({"ply": ply, "fen": fens[ply], "played": played[ply],
                               "best": best[ply], "loss": round(loss, 1),
                               "cp_before": evals[ply], "cp_after": evals[ply + 1]})
        return gid, {"evals": evals, "user_moves": user_moves,
                     "reached_end": len(played) == OPENING_MOVES * 2}
    finally:
        engine.quit()


def classify(loss):
    return "blunder" if loss >= 15 else "mistake" if loss >= 10 else "inaccuracy" if loss >= 5 else None


def letter(win12: float, blunders_per_game: float) -> str:
    scale = [(58, "A"), (53, "B"), (47, "C"), (42, "D")]
    g = next((l for t, l in scale if win12 >= t), "F")
    if blunders_per_game > 0.35 and g != "F":       # frequent opening blunders cost a grade
        g = "ABCDF"["ABCDF".index(g) + 1]
    return g


def load_games():
    games = []
    for line in NDJSON.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        g = json.loads(line)
        if g.get("variant") != "standard" or g.get("initialFen") or not g.get("moves"):
            continue
        white = g["players"]["white"].get("user", {}).get("id") == USER
        me, opp = (g["players"]["white"], g["players"]["black"]) if white else \
                  (g["players"]["black"], g["players"]["white"])
        winner = g.get("winner")
        result = 0.5 if winner is None else (1.0 if (winner == "white") == white else 0.0)
        if g.get("status") in ("aborted", "noStart"):
            continue
        games.append({
            "id": g["id"], "white": white, "speed": g.get("speed"), "rated": g.get("rated"),
            "createdAt": g.get("createdAt"), "moves": g["moves"].split(),
            "opening": g.get("opening", {}).get("name", "Unknown"),
            "eco": g.get("opening", {}).get("eco", "?"),
            "my_rating": me.get("rating"), "opp_rating": opp.get("rating"), "result": result,
        })
    return games


def main():
    if not NDJSON.exists():
        sys.exit(f"No archive at {NDJSON}. Run archive_games.py first.")
    games = load_games()
    CACHE.parent.mkdir(exist_ok=True)
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    todo = [(g["id"], g["moves"], g["white"]) for g in games if g["id"] not in cache]
    print(f"{len(games)} standard games, {len(todo)} need engine analysis ({WORKERS} workers)")
    with ProcessPoolExecutor(WORKERS) as ex:
        futs = [ex.submit(analyse_game, t) for t in todo]
        for i, f in enumerate(as_completed(futs), 1):
            gid, data = f.result()
            cache[gid] = data
            if i % 50 == 0 or i == len(futs):
                print(f"  analysed {i}/{len(futs)}", flush=True)
                CACHE.write_text(json.dumps(cache))
    build_report(games, cache)


def build_report(games, cache):
    REPORTS.mkdir(exist_ok=True)
    groups = defaultdict(list)
    repeat_errors = defaultdict(lambda: {"count": 0, "loss": 0.0, "games": []})
    for g in games:
        a = cache.get(g["id"])
        if not a:
            continue
        g["analysis"] = a
        fam = g["opening"].split(":")[0].strip()
        groups[("White" if g["white"] else "Black", fam)].append(g)
        for m in a["user_moves"]:
            if classify(m["loss"]) in ("mistake", "blunder"):
                key = (" ".join(m["fen"].split()[:4]), m["played"])
                r = repeat_errors[key]
                r.update(count=r["count"] + 1, loss=r["loss"] + m["loss"], best=m["best"],
                         fen=m["fen"], played=m["played"], ply=m["ply"], opening=g["opening"])
                r["games"].append(g["id"])

    def stats(gs):
        n = len(gs)
        ended = [g for g in gs if g["analysis"]["reached_end"]]
        win12 = sum(win_pct(g["analysis"]["evals"][-1]) for g in ended) / len(ended) if ended else \
            sum(win_pct(g["analysis"]["evals"][-1]) for g in gs) / n
        counts = defaultdict(int)
        moves = 0
        for g in gs:
            for m in g["analysis"]["user_moves"]:
                moves += 1
                c = classify(m["loss"])
                if c:
                    counts[c] += 1
        score = sum(g["result"] for g in gs) / n
        exp = [1 / (1 + 10 ** ((g["opp_rating"] - g["my_rating"]) / 400))
               for g in gs if g["my_rating"] and g["opp_rating"]]
        expected = sum(exp) / len(exp) if exp else None
        avg_loss = sum(m["loss"] for g in gs for m in g["analysis"]["user_moves"]) / max(moves, 1)
        return {"games": n, "win12": round(win12, 1), "avg_loss": round(avg_loss, 2),
                "inacc_pg": round(counts["inaccuracy"] / n, 2),
                "mistake_pg": round(counts["mistake"] / n, 2),
                "blunder_pg": round(counts["blunder"] / n, 2),
                "score": round(100 * score, 1),
                "expected": round(100 * expected, 1) if expected is not None else None,
                "grade": letter(win12, counts["blunder"] / n)}

    analysed = [g for g in games if "analysis" in g]
    overall = stats(analysed)
    by_color = {c: stats([g for g in analysed if (g["white"] == (c == "White"))])
                for c in ("White", "Black")}
    rows = sorted(((k, stats(v)) for k, v in groups.items()), key=lambda kv: -kv[1]["games"])
    top_errors = sorted((v for v in repeat_errors.values() if v["count"] >= 2),
                        key=lambda v: -(v["count"] * v["loss"] / v["count"]) * v["count"])[:25]

    out = {"user": USER, "opening_moves": OPENING_MOVES, "depth": DEPTH, "overall": overall,
           "by_color": by_color,
           "openings": [{"color": k[0], "opening": k[1], **s} for k, s in rows],
           "repeated_errors": [{k: v for k, v in e.items()} for e in top_errors]}
    (REPORTS / f"{USER}_opening_report.json").write_text(json.dumps(out, indent=2))

    L = [f"# Opening report: {USER}", "",
         f"{overall['games']} games, first {OPENING_MOVES} moves, Stockfish depth {DEPTH}.",
         "Win% @ move 12 = your engine winning chance when the opening ends (50 = equal).", "",
         f"**Overall grade: {overall['grade']}** - win% @12 {overall['win12']}, "
         f"blunders/game {overall['blunder_pg']}, mistakes/game {overall['mistake_pg']}", ""]
    L += ["| Color | Grade | Games | Win% @12 | Inacc/g | Mistake/g | Blunder/g | Score % | Expected % |",
          "|---|---|---|---|---|---|---|---|---|"]
    for c, s in by_color.items():
        L.append(f"| {c} | {s['grade']} | {s['games']} | {s['win12']} | {s['inacc_pg']} | "
                 f"{s['mistake_pg']} | {s['blunder_pg']} | {s['score']} | {s['expected']} |")
    L += ["", "## By opening", "",
          "| Color | Opening | Grade | Games | Win% @12 | Mistake/g | Blunder/g | Score % | Expected % |",
          "|---|---|---|---|---|---|---|---|---|"]
    for k, s in rows:
        if s["games"] >= MIN_GAMES:
            L.append(f"| {k[0]} | {k[1]} | {s['grade']} | {s['games']} | {s['win12']} | "
                     f"{s['mistake_pg']} | {s['blunder_pg']} | {s['score']} | {s['expected']} |")
    L += ["", "## Repeated opening errors (same position, same move, 2+ times)", "",
          "| Times | Opening | Move # | You played | Engine | Avg loss | Example |",
          "|---|---|---|---|---|---|---|"]
    for e in top_errors:
        mv = f"{e['ply'] // 2 + 1}{'.' if e['ply'] % 2 == 0 else '...'}"
        L.append(f"| {e['count']} | {e['opening']} | {mv} | {e['played']} | {e['best']} | "
                 f"{e['loss'] / e['count']:.1f} | https://lichess.org/{e['games'][0]} |")
    (REPORTS / f"{USER}_opening_report.md").write_text("\n".join(L), encoding="utf-8")
    print("\n".join(L[:12]))
    print(f"\nFull report: {REPORTS / f'{USER}_opening_report.md'}")


if __name__ == "__main__":
    main()
