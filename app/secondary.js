// Secondary ("trick") openings you can explore beside the repertoire. Data: data/secondary.json
// (built by build_secondary.mjs: real replies at your levels, Stockfish evals, traps that work).
export const OPENINGS = [
  { id: "danish", name: "Danish Gambit", color: "white", line: "e4 e5 d4 exd4 c3",
    why: "Two pawns for a huge lead in development and two bishops aimed at the king. Best-scoring White gambit at your level." },
  { id: "halloween", name: "Halloween Gambit", color: "white", line: "e4 e5 Nf3 Nc6 Nc3 Nf6 Nxe5",
    why: "A whole knight for the centre: White's pawns chase Black's knights around. Objectively unsound, scores very well in blitz." },
  { id: "bdg", name: "Blackmar–Diemer Gambit", color: "white", line: "d4 d5 e4 dxe4 Nc3 Nf6 f3",
    why: "Keeps your 1.d4: a pawn for open lines and a fast attack. Only comes up after 1...d5." },
  { id: "jobava", name: "Jobava London", color: "white", line: "d4 d5 Nc3 Nf6 Bf4",
    why: "The London's aggressive cousin (Nc3 instead of c3), with Nb5 and Bxc7 tricks. Same bishop, same ideas." },
  { id: "elephant", name: "Elephant Gambit", color: "black", line: "e4 e5 Nf3 d5",
    why: "Strike back in the centre at once. The best-scoring Black trick at your level, and most opponents don't know it." },
  { id: "stafford", name: "Stafford Gambit", color: "black", line: "e4 e5 Nf3 Nf6 Nxe5 Nc6",
    why: "Give a pawn, then traps everywhere (Ng4, Bc5, Qh4). Unsound, famous, and the traps still catch people." },
  { id: "englund", name: "Englund Gambit", color: "black", line: "d4 e5",
    why: "1...e5 against 1.d4: one big trap (Qb4+ hitting b2). Scores below your King's Indian, here so you can see why." },
  { id: "budapest", name: "Budapest Gambit", color: "black", line: "d4 Nf6 c4 e5",
    why: "A respectable gambit against 1.d4 2.c4: Black wins the e5 pawn back with active pieces." },
];
