"""Archive every Lichess game for a user into ./archive.

Lichess now refuses anonymous game exports, so a personal API token is required.
Create one (no scopes needed) at https://lichess.org/account/oauth/token, then either
  set LICHESS_TOKEN=<token>   or   put the token in a file named .lichess_token here.

Usage:  python archive_games.py [username]
Re-running is incremental: only games newer than the newest archived game are fetched.
"""
import json
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ARCHIVE = ROOT / "archive"
USER = (sys.argv[1] if len(sys.argv) > 1 else "hawkmelee").lower()
NDJSON = ARCHIVE / f"{USER}.ndjson"
PGN = ARCHIVE / f"{USER}.pgn"


def token() -> str:
    tok = os.environ.get("LICHESS_TOKEN", "").strip()
    f = ROOT / ".lichess_token"
    if not tok and f.exists():
        tok = f.read_text().strip()
    if not tok:
        sys.exit("No token. Create one at https://lichess.org/account/oauth/token "
                 "and save it in .lichess_token or LICHESS_TOKEN.")
    return tok


def existing_ids_and_last():
    ids, last = set(), 0
    if NDJSON.exists():
        for line in NDJSON.read_text(encoding="utf-8").splitlines():
            if line.strip():
                g = json.loads(line)
                ids.add(g["id"])
                last = max(last, g.get("createdAt", 0))
    return ids, last


def main():
    ARCHIVE.mkdir(exist_ok=True)
    ids, last = existing_ids_and_last()
    params = "pgnInJson=true&clocks=true&evals=true&accuracy=true&opening=true&literate=false"
    if last:
        params += f"&since={last + 1}"
    url = f"https://lichess.org/api/games/user/{USER}?{params}"
    req = urllib.request.Request(url, headers={
        "Accept": "application/x-ndjson",
        "Authorization": f"Bearer {token()}",
        "User-Agent": "personal-study-archiver",
    })
    new = 0
    with urllib.request.urlopen(req) as resp, \
            NDJSON.open("a", encoding="utf-8") as nd, PGN.open("a", encoding="utf-8") as pg:
        for raw in resp:
            line = raw.decode("utf-8").strip()
            if not line:
                continue
            g = json.loads(line)
            if g["id"] in ids:
                continue
            pgn = g.pop("pgn", "")
            nd.write(json.dumps(g) + "\n")
            pg.write(pgn.strip() + "\n\n")
            ids.add(g["id"])
            new += 1
            if new % 100 == 0:
                print(f"  {new} games...", flush=True)
    print(f"Archived {new} new games; {len(ids)} total in {NDJSON}")


if __name__ == "__main__":
    main()
