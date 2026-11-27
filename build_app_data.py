"""Build app/data/app-data.json (reports + repertoire decisions) from the archive and engine cache.

Usage:  python build_app_data.py [username]
Run after archive_games.py and grade_openings.py.
"""
import datetime as dt
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

import chess

ROOT = Path(__file__).resolve().parent
USER = (sys.argv[1] if len(sys.argv) > 1 else "hawkmelee").lower()
OUT = ROOT / "app" / "data" / "app-data.json"


def wp(cp):
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def line_fen(san_line):
    b = chess.Board()
    for s in san_line.split():
        if s[0].isdigit():
            continue
        b.push_san(s)
    return b.fen()


# ---------------------------------------------------------------- repertoire options
# "stats" lists move-sequence keys from the user's games that back up each option.
SLOTS = [
    {
        "id": "white", "color": "white", "title": "As White",
        "question": "Which first move and system will you play every game?",
        "context": "white_first",
        "options": [
            {"id": "london", "name": "London System", "recommended": True,
             "line": "1. d4 d5 2. Bf4 Nf6 3. e3 e6 4. Nf3 c5 5. c3 Nc6 6. Nbd2 Bd6 7. Bg3 O-O 8. Bd3",
             "setup": ["d4", "Bf4", "e3", "Nf3", "c3", "Nbd2", "Bd3", "O-O"],
             "why": "Your 1.d4 games are your best as White: winning chances 54% after move 12 and 0.53 opening blunders a game, against 0.90 with 1.b3. The London uses the same setup against almost everything, so there is very little to memorise.",
             "pros": ["Same setup vs ...d5, ...Nf6, ...g6", "Solid pawn chain, few early tactics", "Plan is clear: Ne5, f4 or e4 break"],
             "cons": ["New to you as a system", "Passive if you drift: you must play for e4 or Ne5"],
             "stats": ["W:d4"]},
            {"id": "qg", "name": "Queen's Gambit", "recommended": False,
             "line": "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 Nbd7 7. Rc1 c6 8. Bd3",
             "setup": ["d4", "c4", "Nc3", "Bg5", "e3", "Nf3", "Rc1", "Bd3"],
             "why": "Against 1...d5 it already works: 55% winning chances, 57% score, and the fewest blunders anywhere in your games. But 1.d4 Nf6 2.c4 drops to 43%, so you'd need a second plan against Indian setups.",
             "pros": ["Your proven best line vs 1...d5", "Rich, principled positions"],
             "cons": ["Needs theory vs Nimzo, King's Indian, Grünfeld", "Two plans, not one"],
             "stats": ["W:d4 d5 c4", "W:d4 Nf6 c4"]},
            {"id": "larsen", "name": "1.b3 with a fixed setup", "recommended": False,
             "line": "1. b3 d5 2. Bb2 Nf6 3. e3 e6 4. Nf3 Be7 5. c4 O-O 6. Be2 c5 7. O-O Nc6 8. cxd5",
             "setup": ["b3", "Bb2", "e3", "Nf3", "c4", "Be2", "O-O"],
             "why": "Your main weapon (289 games) scores right at your rating. It's fine against 1...e5 (54%) but bleeds against 1...d5 (1.13 blunders a game), mostly from 3.c4 too early. Keeping it means fixing that move order and retiring 1.e3 (46%).",
             "pros": ["Most experience, nothing new to learn", "Good results vs 1...e5"],
             "cons": ["Your most-repeated errors live here", "Weakest vs 1...d5 and 1...d6"],
             "stats": ["W:b3", "W:b3 e5 Bb2", "W:b3 d5 Bb2", "W:e3"]},
        ],
    },
    {
        "id": "vs_e4", "color": "black", "title": "Black vs 1.e4",
        "question": "What will you answer to 1.e4?",
        "context": "black_e4",
        "options": [
            {"id": "caro", "name": "Caro-Kann", "recommended": True,
             "line": "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. Nf3 Nd7 7. Bd3 Bxd3 8. Qxd3 e6 9. O-O Ngf6 10. Re1 Be7 11. c4 O-O",
             "setup": ["c6", "d5", "Bf5", "Nd7", "e6", "Ngf6", "Be7", "O-O", "c5"],
             "branch_note": "Against 3.e5 (Advance): c6, d5, Bf5, e6, c5, Nc6, Qb6.",
             "why": "1.e4 is where you bleed most as Black: the Alekhine leaves you at 45% with 1.15 blunders a game, and Open Sicilians score 35%. The Caro-Kann is the most rigid answer: one pawn structure, the bishop out first, then castle. It's hard to blunder in.",
             "pros": ["Very low tactical risk early", "Same plan vs Advance, Exchange, Classical", "Endgames favour Black's structure"],
             "cons": ["New repertoire to learn", "Can be slow: you win later, not early"],
             "stats": ["B:e4 Nf6", "B:e4 c5"]},
            {"id": "sicilian_nc6", "name": "Sicilian, ...Nc6 and ...g6", "recommended": False,
             "line": "1. e4 c5 2. Nf3 Nc6 3. d4 cxd4 4. Nxd4 g6 5. Nc3 Bg7 6. Be3 Nf6 7. Bc4 O-O 8. Bb3 d6",
             "setup": ["c5", "Nc6", "g6", "Bg7", "Nf6", "O-O", "d6"],
             "why": "You already play the Sicilian, and after 2.Nf3 the ...Nc6 move gives you 53% versus 40% for ...d6. The Accelerated Dragon keeps one setup (g6, Bg7, castle) and avoids the Najdorf-style theory that costs you now.",
             "pros": ["Builds on 128 Sicilian games", "Fianchetto setup is easy to repeat"],
             "cons": ["Open Sicilians are sharp: one slip loses", "Needs prep vs Maróczy Bind (c4)"],
             "stats": ["B:e4 c5", "B:e4 c5 Nf3 Nc6", "B:e4 c5 Nf3 d6", "B:e4 c5 d4"]},
            {"id": "alekhine", "name": "Keep the Alekhine", "recommended": False,
             "line": "1. e4 Nf6 2. e5 Nd5 3. d4 d6 4. Nf3 Bg4 5. Be2 e6 6. O-O Be7 7. c4 Nb6 8. h3 Bh5",
             "setup": ["Nf6", "Nd5", "d6", "Bg4", "e6", "Be7", "O-O"],
             "why": "Your data says this is the leak: 133 games graded F, 4.5 points below the score your ratings predict, and 1.63 blunders a game after 2.e5. It is only worth keeping if you study it seriously.",
             "pros": ["No new repertoire"],
             "cons": ["Your worst opening by every measure", "Concedes space; mistakes are punished fast"],
             "stats": ["B:e4 Nf6", "B:e4 Nf6 e5", "B:e4 Nf6 Nc3"]},
        ],
    },
    {
        "id": "vs_d4", "color": "black", "title": "Black vs 1.d4",
        "question": "What will you answer to 1.d4?",
        "context": "black_d4",
        "options": [
            {"id": "kid", "name": "King's Indian setup", "recommended": True,
             "line": "1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2 Nbd7 7. O-O e5 8. Re1 c6",
             "setup": ["Nf6", "g6", "Bg7", "O-O", "d6", "Nbd7", "e5"],
             "why": "Your fianchetto games are your best against 1.d4: 1...g6 gives you 56% after move 12 and a 62% score. The same five moves work against the London, the Colle, 1.c4 and 1.Nf3, so one setup covers every non-1.e4 game.",
             "pros": ["One setup vs everything except 1.e4", "Builds on your best Black results", "Clear plan: ...e5 then kingside play"],
             "cons": ["White gets space; you must know when to strike", "Some sharp main lines at higher levels"],
             "stats": ["B:d4 Nf6", "B:d4 g6", "B:d4 c5", "B:d4 d5"]},
            {"id": "qgd", "name": "Queen's Gambit Declined", "recommended": False,
             "line": "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 8. cxd5 Nxd5",
             "setup": ["d5", "e6", "Nf6", "Be7", "O-O", "h6", "b6 / c5"],
             "why": "The classical, very solid choice. Your 1...d5 games so far are weak (40% after move 12), so this would be a fresh start rather than building on results.",
             "pros": ["Extremely sound", "Same structure vs most d4 systems"],
             "cons": ["Your 1...d5 results are poor", "Passive; few winning chances at blitz"],
             "stats": ["B:d4 d5"]},
            {"id": "benoni", "name": "Keep ...c5 / Benoni", "recommended": False,
             "line": "1. d4 Nf6 2. c4 c5 3. d5 e6 4. Nc3 exd5 5. cxd5 d6 6. e4 g6 7. Nf3 Bg7 8. Be2 O-O",
             "setup": ["Nf6", "c5", "e6", "exd5", "d6", "g6", "Bg7"],
             "why": "Your ...c5 lines are the weakest Black results you have: 37% after move 12 and 1.18 blunders a game; after 1.d4 c5 2.d5 you score 12%.",
             "pros": ["Unbalanced, fighting games"],
             "cons": ["Your worst results vs 1.d4", "Theory-heavy and tactically sharp"],
             "stats": ["B:d4 c5", "B:d4 c5 d5"]},
        ],
    },
    {
        "id": "vs_other", "color": "black", "title": "Black vs 1.c4, 1.Nf3, others",
        "question": "What setup will you use against the flank openings?",
        "context": "black_other",
        "options": [
            {"id": "kid_universal", "name": "Same King's Indian setup", "recommended": True,
             "line": "1. c4 Nf6 2. Nc3 g6 3. g3 Bg7 4. Bg2 O-O 5. Nf3 d6 6. O-O Nbd7 7. d3 e5 8. Rb1 a5",
             "setup": ["Nf6", "g6", "Bg7", "O-O", "d6", "Nbd7", "e5"],
             "why": "Against 1.c4 you're at 31% after move 12 in 17 games, so the current approach isn't working. Using your 1.d4 setup here means zero extra theory.",
             "pros": ["Nothing new to learn", "Works vs 1.c4, 1.Nf3, 1.b3, 1.g3"],
             "cons": ["Only consistent if you also pick the King's Indian vs 1.d4"],
             "stats": ["B:c4 Nf6", "B:other"]},
            {"id": "reversed_sicilian", "name": "Meet 1.c4 with ...e5", "recommended": False,
             "line": "1. c4 e5 2. Nc3 Nf6 3. Nf3 Nc6 4. g3 d5 5. cxd5 Nxd5 6. Bg2 Nb6 7. O-O Be7 8. d3 O-O",
             "setup": ["e5", "Nf6", "Nc6", "d5", "Be7", "O-O"],
             "why": "A classical way to claim the centre. It pairs well with the Queen's Gambit Declined if you choose that vs 1.d4.",
             "pros": ["Active central play", "Natural with a ...d5 repertoire"],
             "cons": ["Different plans vs 1.Nf3 and 1.b3"],
             "stats": ["B:c4 Nf6"]},
        ],
    },
]


def trend(recs_by_idx, times, agg, size=100):
    """Opening quality in consecutive blocks of `size` games, oldest first."""
    out = []
    for start in range(0, len(times), size):
        idx = range(start, min(start + size, len(times)))
        if len(idx) < 40 and out:      # fold a short tail into the last block
            idx = range(out[-1]["_start"], len(times))
            out.pop()
        recs = [recs_by_idx[i][0] for i in idx]
        d0 = dt.date.fromtimestamp(times[idx[0]] / 1000)
        d1 = dt.date.fromtimestamp(times[idx[-1]] / 1000)
        out.append({"_start": idx[0], "from": d0.isoformat(), "to": d1.isoformat(), **agg(recs)})
    for o in out:
        o.pop("_start")
    return out


def main():
    report = json.loads((ROOT / "reports" / f"{USER}_opening_report.json").read_text())
    cache = json.loads((ROOT / "analysis" / f"{USER}_cache.json").read_text())
    games = [json.loads(l) for l in (ROOT / "archive" / f"{USER}.ndjson").read_text(encoding="utf-8").splitlines() if l.strip()]
    games.sort(key=lambda g: g["createdAt"])

    lines = defaultdict(list)
    quarters = defaultdict(list)
    quarters_order = []
    move_blunders, move_reached = Counter(), Counter()
    faced = {"white": Counter(), "black": Counter()}
    for g in games:
        a = cache.get(g["id"])
        mv = g.get("moves", "").split()
        if not a or len(mv) < 2:
            continue
        white = g["players"]["white"].get("user", {}).get("id") == USER
        me = g["players"]["white" if white else "black"]
        op = g["players"]["black" if white else "white"]
        res = 0.5 if not g.get("winner") else (1.0 if (g["winner"] == "white") == white else 0.0)
        exp = 1 / (1 + 10 ** ((op.get("rating", 1500) - me.get("rating", 1500)) / 400))
        bl = sum(1 for m in a["user_moves"] if m["loss"] >= 15)
        rec = (wp(a["evals"][-1]), res, exp, bl)
        if white:
            faced["white"][mv[0]] += 1
            keys = ["W:" + mv[0], "W:" + " ".join(mv[:3])]
        else:
            first = mv[0] if mv[0] in ("e4", "d4", "c4") else "other"
            faced["black"][first] += 1
            keys = ["B:" + " ".join(mv[:2]), "B:" + " ".join(mv[:3]), "B:" + " ".join(mv[:4])]
            if first == "other":
                keys.append("B:other")
        for k in keys:
            lines[k].append(rec)
        quarters[len(quarters_order)].append(rec)
        quarters_order.append(g["createdAt"])
        for m in a["user_moves"]:
            n = m["ply"] // 2 + 1
            move_reached[n] += 1
            if m["loss"] >= 15:
                move_blunders[n] += 1

    def agg(recs):
        n = len(recs)
        return {"games": n, "win12": round(sum(r[0] for r in recs) / n, 1),
                "score": round(100 * sum(r[1] for r in recs) / n, 1),
                "expected": round(100 * sum(r[2] for r in recs) / n, 1),
                "blunder_pg": round(sum(r[3] for r in recs) / n, 2)}

    line_stats = {k: agg(v) for k, v in lines.items() if len(v) >= 5}

    def label(key):
        side, seq = key.split(":", 1)
        if seq == "other":
            return "1.Nf3, 1.b3, 1.g3 and others"
        out, ply = [], 0
        for s in seq.split():
            out.append(f"{ply // 2 + 1}.{s}" if ply % 2 == 0 else s)
            ply += 1
        return " ".join(out)

    for slot in SLOTS:
        for o in slot["options"]:
            o["fen"] = line_fen(o["line"])
            o["stats"] = [{"key": k, "label": label(k), **line_stats[k]} for k in o["stats"] if k in line_stats]

    errors = []
    for e in report["repeated_errors"]:
        b = chess.Board(e["fen"])
        errors.append({**e, "played_uci": b.parse_san(e["played"]).uci(),
                       "best_uci": b.parse_san(e["best"]).uci() if e.get("best") else None,
                       "color": "white" if b.turn else "black",
                       "move_label": f"{e['ply'] // 2 + 1}{'.' if e['ply'] % 2 == 0 else '...'}"})

    data = {
        "user": USER,
        "generated": dt.date.today().isoformat(),
        "range": [dt.date.fromtimestamp(games[0]["createdAt"] / 1000).isoformat(),
                  dt.date.fromtimestamp(games[-1]["createdAt"] / 1000).isoformat()],
        "overall": report["overall"], "by_color": report["by_color"],
        "openings": [o for o in report["openings"] if o["games"] >= 5],
        "errors": errors,
        "trend": trend(quarters, quarters_order, agg),
        "by_move": [{"move": n, "rate": round(move_blunders[n] / move_reached[n], 3), "count": move_blunders[n]}
                    for n in sorted(move_reached)],
        "faced": {k: dict(v.most_common()) for k, v in faced.items()},
        "slots": SLOTS,
        # The agreed repertoire (2026-11-27: user took all recommendations). Reviews check against this.
        "plan": {s["id"]: next(o["id"] for o in s["options"] if o["recommended"]) for s in SLOTS},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=1), encoding="utf-8")
    print(f"Wrote {OUT} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
