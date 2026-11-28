"""Unattended game watcher (runs on the sim PC every few minutes).

1. Pull new Lichess games into the archive (archive_games.py, needs .lichess_token).
2. Engine-review each new game move by move -> app/data/reviews/<id>.json + index.json.
3. Re-grade openings and rebuild the app data.
4. Commit and push, so the phone app (GitHub Pages) shows the review.

Everything runs at IDLE CPU priority with one engine thread, so it never slows the solvers
that share the machine. Safe to run repeatedly; does nothing when there are no new games.

Usage:  python chess_watch.py [--no-push] [--backfill N]
Env:    CHESS_ENGINE  path to stockfish (default tools/stockfish/...exe)
"""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path

import chess
import chess.engine

ROOT = Path(__file__).resolve().parent
USER = "hawkmelee"
ARCHIVE = ROOT / "archive" / f"{USER}.ndjson"
REVIEWS = ROOT / "app" / "data" / "reviews"
INDEX = REVIEWS / "index.json"
ENGINE = Path(os.environ.get("CHESS_ENGINE", ROOT / "tools" / "stockfish" / "stockfish-windows-x86-64-universal.exe"))
DEPTH = 13
LOG = ROOT / "watch.log"
INDEX_KEEP = 300


def log(msg):
    line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    print(line, flush=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def idle_priority():
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x40)  # IDLE; children inherit
    else:
        os.nice(19)


def run(*args, env=None):
    r = subprocess.run([sys.executable, *args], cwd=ROOT, capture_output=True, text=True,
                       env={**os.environ, **(env or {})})
    if r.returncode:
        raise RuntimeError(f"{args[0]} failed: {r.stderr.strip()[-500:]}")
    return r.stdout


def review_game(engine, g):
    board = chess.Board()
    moves = g["moves"].split()
    evals, best = [], []
    limit = chess.engine.Limit(depth=DEPTH)
    for i in range(len(moves) + 1):
        if board.is_game_over():
            o = board.outcome()
            evals.append(0 if o.winner is None else (1000 if o.winner else -1000))
            best.append(None)
        else:
            info = engine.analyse(board, limit)
            evals.append(info["score"].white().score(mate_score=1000))
            pv = info.get("pv")
            best.append(board.san(pv[0]) if pv else None)
        if i < len(moves):
            board.push_san(moves[i])
    white = g["players"]["white"].get("user", {}).get("id") == USER
    p = g["players"]
    return {
        "id": g["id"], "createdAt": g["createdAt"], "speed": g.get("speed"), "rated": g.get("rated"),
        "clock": g.get("clock"), "status": g.get("status"), "winner": g.get("winner"),
        "userColor": "white" if white else "black",
        "white": {"name": p["white"].get("user", {}).get("name", "?"), "rating": p["white"].get("rating")},
        "black": {"name": p["black"].get("user", {}).get("name", "?"), "rating": p["black"].get("rating")},
        "opening": g.get("opening", {}), "moves": moves, "evals": evals, "best": best, "depth": DEPTH,
    }


def summary(r):
    me, opp = (r["white"], r["black"]) if r["userColor"] == "white" else (r["black"], r["white"])
    result = "draw" if not r["winner"] else ("win" if r["winner"] == r["userColor"] else "loss")
    return {"id": r["id"], "createdAt": r["createdAt"], "speed": r["speed"], "userColor": r["userColor"],
            "result": result, "opp": opp["name"], "oppRating": opp["rating"], "myRating": me["rating"],
            "opening": r["opening"].get("name"), "moves": r["moves"][:30]}


def load_games():
    out = {}
    for line in ARCHIVE.read_text(encoding="utf-8").splitlines():
        if line.strip():
            g = json.loads(line)
            if g.get("variant") == "standard" and not g.get("initialFen") and g.get("moves") \
                    and g.get("status") not in ("aborted", "noStart", "started", "created"):
                out[g["id"]] = g
    return out


def git(*args):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()[-400:]}")
    return r.stdout


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--backfill", type=int, default=0, help="also review the newest N archived games")
    a = ap.parse_args()
    idle_priority()

    before = set(load_games()) if ARCHIVE.exists() else set()
    out = run("archive_games.py", USER)
    games = load_games()
    REVIEWS.mkdir(parents=True, exist_ok=True)
    index = json.loads(INDEX.read_text()) if INDEX.exists() else []
    done = {s["id"] for s in index}
    newest = sorted(games.values(), key=lambda g: -g["createdAt"])
    backfill = {g["id"] for g in newest[:a.backfill]}
    todo = [g for g in newest if g["id"] not in before or g["id"] in backfill]
    todo = [g for g in todo if g["id"] not in done]
    book_changed = refresh_book()
    if not todo and not book_changed:
        log("no new games")
        return
    if not todo:
        return push(a, "Refresh opening book")
    log(f"{len(todo)} game(s) to review ({out.strip().splitlines()[-1]})")

    engine = chess.engine.SimpleEngine.popen_uci(str(ENGINE))
    engine.configure({"Threads": 1, "Hash": 64})
    try:
        for g in todo:
            r = review_game(engine, g)
            (REVIEWS / f"{g['id']}.json").write_text(json.dumps(r), encoding="utf-8")
            index.append(summary(r))
            log(f"reviewed {g['id']} ({len(r['moves'])} plies)")
    finally:
        engine.quit()
    index.sort(key=lambda s: -s["createdAt"])
    INDEX.write_text(json.dumps(index[:INDEX_KEEP]), encoding="utf-8")

    run("grade_openings.py", USER, env={"CHESS_WORKERS": "1", "CHESS_ENGINE": str(ENGINE)})
    run("build_app_data.py", USER)
    push(a, f"Review {len(todo)} new game(s)")


def refresh_book():
    """Rebuild the opening book when the rating benchmark leaves its range or it is a week old."""
    book = ROOT / "app" / "data" / "book.json"
    before = book.stat().st_mtime if book.exists() else 0
    r = subprocess.run(["node", "build_book.mjs"], cwd=ROOT, capture_output=True, text=True,
                       env={**os.environ, "CHESS_ENGINE": str(ENGINE)})
    if r.returncode:
        log(f"book build failed: {r.stderr.strip()[-300:]}")
        return False
    changed = book.exists() and book.stat().st_mtime != before
    if changed:
        log("opening book rebuilt: " + r.stdout.strip().splitlines()[-1])
        subprocess.run(["node", "book_reach.mjs"], cwd=ROOT, capture_output=True, text=True)
    return changed


def push(a, msg):
    if a.no_push:
        return
    git("add", "app/data", "archive", "reports")
    if git("status", "--porcelain", "app/data", "archive", "reports").strip():
        git("commit", "-m", msg)
        git("pull", "--rebase", "--autostash")
        git("push")
        log("pushed")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # keep the scheduled task quiet but leave a trace
        log(f"ERROR {e}")
        sys.exit(1)
