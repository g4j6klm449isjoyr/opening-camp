# Opening Camp

Personal chess opening trainer for Lichess player hawkmelee. App: `app/` (installable web app).

- `archive_games.py` downloads all games (needs a Lichess token in `.lichess_token`, never committed).
- `grade_openings.py` grades the first 12 moves of every game with Stockfish.
- `build_app_data.py` builds `app/data/app-data.json` (report + repertoire).
- `chess_watch.py` runs every few minutes on the sim PC: new games -> engine review -> push.

Third-party: chessground and stockfish.js (GPL-3.0), chess.js (BSD-2).
