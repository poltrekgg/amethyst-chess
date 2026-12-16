/**
 * engine.js
 * Pure Local Stockfish WASM Chess Engine & Post-Game Analysis Pipeline:
 * 1) 100% local Stockfish Web Worker configured with Threads=1, Hash=32, MultiPV=2
 * 2) Deep per-ply analysis (`go movetime 450`) with strict White-perspective score normalization
 * 3) 10 calibrated bot play levels, MultiPV-2 "Only Move" Great (!) & SEE Brilliant (!!) grading,
 *    full PV line storage, and strict Win-Probability / Accuracy calculations.
 */

export const LOCAL_STOCKFISH_WORKER_URL = './lib/stockfish.js';
export const ENGINE_THREADS = 1;
export const ENGINE_HASH_MB = 32;
export const LOCAL_ANALYSIS_MOVETIME_MS = 450;
export const LOCAL_ANALYSIS_MULTIPV = 2;

export const DIFFICULTY_LEVELS = [
  {
    level: 1,
    name: 'Novice',
    elo: 400,
    skill: 0,
    depth: 1,
    movetime: 70,
    blunderChance: 0.48,
    tagline: 'Frequent blunders & loose pieces'
  },
  {
    level: 2,
    name: 'Casual',
    elo: 700,
    skill: 1,
    depth: 2,
    movetime: 90,
    blunderChance: 0.30,
    tagline: 'Knows the rules, misses simple tactics'
  },
  {
    level: 3,
    name: 'Beginner',
    elo: 950,
    skill: 3,
    depth: 3,
    movetime: 120,
    blunderChance: 0.15,
    tagline: 'Develops pieces with occasional slips'
  },
  {
    level: 4,
    name: 'Club Hobbyist',
    elo: 1200,
    skill: 5,
    depth: 4,
    movetime: 160,
    blunderChance: 0.05,
    tagline: 'Solid fundamentals & 2-move tactics'
  },
  {
    level: 5,
    name: 'Intermediate',
    elo: 1450,
    skill: 8,
    depth: 6,
    movetime: 240,
    blunderChance: 0,
    tagline: 'Active piece play & tactical awareness'
  },
  {
    level: 6,
    name: 'Tournament',
    elo: 1700,
    skill: 11,
    depth: 8,
    movetime: 340,
    blunderChance: 0,
    tagline: 'Punishes inaccuracies & coordinates attacks'
  },
  {
    level: 7,
    name: 'Advanced',
    elo: 1950,
    skill: 14,
    depth: 10,
    movetime: 480,
    blunderChance: 0,
    tagline: 'Strong positional pressure & calculation'
  },
  {
    level: 8,
    name: 'Candidate Master',
    elo: 2200,
    skill: 17,
    depth: 13,
    movetime: 680,
    blunderChance: 0,
    tagline: 'Master-level tactics & endgame precision'
  },
  {
    level: 9,
    name: 'International Master',
    elo: 2500,
    skill: 19,
    depth: 15,
    movetime: 920,
    blunderChance: 0,
    tagline: 'Deep calculation & relentless defense'
  },
  {
    level: 10,
    name: 'Grandmaster',
    elo: 2850,
    skill: 20,
    depth: 18,
    movetime: 1250,
    blunderChance: 0,
    tagline: 'Unleashed Stockfish maximum strength'
  }
];

/**
 * Curated Opening Book prefixes (space-joined SAN moves) -> Opening Name.
 */
const OPENING_BOOK = [
  { moves: 'e4 e5 Nf3 Nc6 Bb5 a6', name: 'Ruy Lopez: Morphy Defense' },
  { moves: 'e4 e5 Nf3 Nc6 Bb5', name: 'Ruy Lopez' },
  { moves: 'e4 e5 Nf3 Nc6 Bc4 Bc5', name: 'Italian Game: Giuoco Piano' },
  { moves: 'e4 e5 Nf3 Nc6 Bc4 Nf6', name: 'Italian Game: Two Knights Defense' },
  { moves: 'e4 e5 Nf3 Nc6 Bc4', name: 'Italian Game' },
  { moves: 'e4 e5 Nf3 Nc6 d4 exd4', name: 'Scotch Game' },
  { moves: 'e4 e5 Nf3 Nc6 d4', name: 'Scotch Game' },
  { moves: 'e4 e5 Nf3 Nc6 Nf6', name: 'Four Knights Game' },
  { moves: 'e4 e5 Nf3 Nf6', name: "Petrov's Defense" },
  { moves: 'e4 e5 Nf3 d6', name: 'Philidor Defense' },
  { moves: 'e4 e5 f4', name: "King's Gambit" },
  { moves: 'e4 e5 Nc3', name: 'Vienna Game' },
  { moves: 'e4 e5', name: "King's Pawn Game" },
  { moves: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3', name: 'Open Sicilian' },
  { moves: 'e4 c5 Nf3 Nc6', name: 'Sicilian Defense' },
  { moves: 'e4 c5 Nf3 e6', name: 'Sicilian Defense: Paulsen/Kan' },
  { moves: 'e4 c5 c3', name: 'Sicilian Defense: Alapin' },
  { moves: 'e4 c5', name: 'Sicilian Defense' },
  { moves: 'e4 e6 d4 d5', name: 'French Defense' },
  { moves: 'e4 e6', name: 'French Defense' },
  { moves: 'e4 c6 d4 d5', name: 'Caro-Kann Defense' },
  { moves: 'e4 c6', name: 'Caro-Kann Defense' },
  { moves: 'e4 d5 exd5 Qxd5', name: 'Scandinavian Defense' },
  { moves: 'e4 d5', name: 'Scandinavian Defense' },
  { moves: 'e4 d6 d4 Nf6', name: 'Pirc Defense' },
  { moves: 'd4 d5 c4 e6 Nc3 Nf6', name: "Queen's Gambit Declined" },
  { moves: 'd4 d5 c4 e6', name: "Queen's Gambit Declined" },
  { moves: 'd4 d5 c4 c6', name: 'Slav Defense' },
  { moves: 'd4 d5 c4 dxc4', name: "Queen's Gambit Accepted" },
  { moves: 'd4 d5 c4', name: "Queen's Gambit" },
  { moves: 'd4 d5 Bf4', name: 'London System' },
  { moves: 'd4 Nf6 c4 g6 Nc3 Bg7', name: "King's Indian Defense" },
  { moves: 'd4 Nf6 c4 g6 Nc3 d5', name: 'Grünfeld Defense' },
  { moves: 'd4 Nf6 c4 e6 Nc3 Bb4', name: 'Nimzo-Indian Defense' },
  { moves: 'd4 Nf6 c4 e6', name: 'Indian Game: East Indian' },
  { moves: 'd4 Nf6 Bf4', name: 'London System' },
  { moves: 'd4 Nf6', name: 'Indian Defense' },
  { moves: 'c4 e5', name: 'English Opening: Reversed Sicilian' },
  { moves: 'c4 c5', name: 'English Opening: Symmetrical' },
  { moves: 'c4', name: 'English Opening' },
  { moves: 'Nf3 d5', name: 'Réti Opening' },
  { moves: 'Nf3 Nf6', name: 'Réti / Zukertort Opening' }
];

export const PIECE_VALUES = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0
};

/**
 * Converts a White-perspective mate distance (+M or -M) into a large synthetic White centipawn score.
 */
export function mateToSyntheticWhiteCp(whiteMate) {
  const sign = whiteMate >= 0 ? 1 : -1;
  return sign * (10000 - Math.min(99, Math.abs(whiteMate)) * 100);
}

/**
 * Normalizes UCI moves (including king-captures-rook castling notation
 * such as e1h1 -> e1g1 or e8a8 -> e8c8) into standard chess.js UCI.
 */
export function normalizeStandardUciMove(fen, uci) {
  if (!uci || typeof uci !== 'string') return null;
  const trimmed = uci.trim();
  if (trimmed.length < 4) return null;
  if (!fen || typeof fen !== 'string') return trimmed;

  if (
    trimmed === 'e1h1' ||
    trimmed === 'e1a1' ||
    trimmed === 'e8h8' ||
    trimmed === 'e8a8'
  ) {
    const placement = fen.split(' ')[0] || '';
    const ranks = placement.split('/');
    if (ranks.length === 8) {
      const expandRank = (rStr) => {
        let out = '';
        for (const ch of rStr) {
          const n = parseInt(ch, 10);
          out += Number.isInteger(n) ? '.'.repeat(n) : ch;
        }
        return out;
      };
      const rank8 = expandRank(ranks[0]);
      const rank1 = expandRank(ranks[7]);
      if (rank1[4] === 'K') {
        if (trimmed === 'e1h1') return 'e1g1';
        if (trimmed === 'e1a1') return 'e1c1';
      }
      if (rank8[4] === 'k') {
        if (trimmed === 'e8h8') return 'e8g8';
        if (trimmed === 'e8a8') return 'e8c8';
      }
    }
  }
  return trimmed;
}

/**
 * Converts centipawns / mate into Win% [0..100]:
 * Win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)
 */
export function cpToWinPercent(cp, mate = null) {
  if (mate !== null && mate !== undefined) {
    if (mate > 0) return 100;
    if (mate < 0) return 0;
  }
  const clamped = Math.max(-1000, Math.min(1000, cp || 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Converts White-perspective centipawns / mate into White Expected Win Probability [0..1].
 */
export function whiteWinProbability(whiteCp, whiteMate = null) {
  return cpToWinPercent(whiteCp, whiteMate) / 100;
}

/**
 * Formats an evaluation from White's perspective into Chess.com style text:
 * "+2.4", "-1.8", "0.0", "M3", "-M2"
 */
export function formatEvalLabel(whiteCp, whiteMate = null) {
  if (whiteMate !== null && whiteMate !== undefined) {
    if (whiteMate === 0) return '#';
    return whiteMate > 0 ? `M${Math.abs(whiteMate)}` : `-M${Math.abs(whiteMate)}`;
  }
  const pawns = (whiteCp || 0) / 100;
  if (Math.abs(pawns) < 0.05) return '0.0';
  const sign = pawns > 0 ? '+' : '';
  return Math.abs(pawns) >= 10 ? `${sign}${pawns.toFixed(0)}` : `${sign}${pawns.toFixed(1)}`;
}

/**
 * Computes percentage fill [4..96] (or 0 / 100 for mate) for White's portion of the Eval Bar
 * using the smooth logistic curve: 50 + 50 * (2 / (1 + exp(-0.004 * cp)) - 1).
 */
export function evalToWhiteBarPercent(whiteCp, whiteMate = null) {
  if (whiteMate !== null && whiteMate !== undefined) {
    return whiteMate > 0 ? 100 : 0;
  }
  const clamped = Math.max(-1500, Math.min(1500, whiteCp || 0));
  const pct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * clamped)) - 1);
  return Math.max(4, Math.min(96, pct));
}

/**
 * Offline ECO Opening Explorer dictionary loaded from `data/eco_openings.json`.
 * Keys are normalized space-separated SAN sequences; values are { eco, name }.
 */
let ecoOpeningsExactMap = new Map();
let ecoOpeningsStrippedMap = new Map();
let ecoMaxPlies = 16;

function normalizeSanToken(san) {
  return String(san || '').trim().replace(/[+#!?]+$/g, '');
}

/**
 * Registers the offline ECO opening dictionary loaded from `data/eco_openings.json`.
 */
export function setEcoOpeningsMap(rawObj) {
  const exact = new Map();
  const stripped = new Map();
  let maxP = 12;
  if (rawObj && typeof rawObj === 'object') {
    for (const [moveSeq, info] of Object.entries(rawObj)) {
      if (!moveSeq || !info || typeof info.name !== 'string') continue;
      const cleanKey = moveSeq.trim().replace(/\s+/g, ' ');
      const tokens = cleanKey.split(' ');
      if (tokens.length > maxP) maxP = tokens.length;
      const entry = {
        eco: typeof info.eco === 'string' ? info.eco.trim() : '',
        name: info.name.trim(),
        plies: tokens.length
      };
      exact.set(cleanKey, entry);
      const strippedKey = tokens.map(normalizeSanToken).join(' ');
      if (!stripped.has(strippedKey)) {
        stripped.set(strippedKey, entry);
      }
    }
  }
  ecoOpeningsExactMap = exact;
  ecoOpeningsStrippedMap = stripped;
  ecoMaxPlies = Math.min(30, maxP);
}

/**
 * Detects the deepest matching opening `{ eco, name, matchedPlies }` for a sequence of SAN moves,
 * walking backwards from the current ply so the deepest matched ECO opening is retained after leaving book.
 */
export function detectOpeningWithEco(sanList) {
  if (!sanList || sanList.length === 0) return null;

  if (ecoOpeningsExactMap.size > 0) {
    const maxLen = Math.min(sanList.length, ecoMaxPlies);
    for (let len = maxLen; len >= 1; len--) {
      const slice = sanList.slice(0, len);
      const exactKey = slice.join(' ');
      const hit = ecoOpeningsExactMap.get(exactKey);
      if (hit) {
        return { eco: hit.eco, name: hit.name, matchedPlies: len };
      }
      const strippedKey = slice.map(normalizeSanToken).join(' ');
      const strippedHit = ecoOpeningsStrippedMap.get(strippedKey);
      if (strippedHit) {
        return { eco: strippedHit.eco, name: strippedHit.name, matchedPlies: len };
      }
    }
  }

  // Synchronous fallback using built-in OPENING_BOOK before JSON finishes loading
  const joined = sanList.slice(0, 12).join(' ');
  let best = null;
  for (const entry of OPENING_BOOK) {
    if (joined === entry.moves || joined.startsWith(entry.moves + ' ')) {
      if (!best || entry.moves.length > best.moves.length) {
        best = entry;
      }
    }
  }
  if (!best) return null;
  return {
    eco: '',
    name: best.name,
    matchedPlies: best.moves.split(' ').length
  };
}

/**
 * Detects the best matching opening name for a sequence of SAN moves.
 */
export function detectOpening(sanList) {
  const match = detectOpeningWithEco(sanList);
  return match ? match.name : null;
}

/**
 * Checks whether the exact prefix up to ply (1-based) is inside our Opening Book / ECO dataset.
 */
function isPrefixInBook(sanListUpToPly) {
  if (!sanListUpToPly || sanListUpToPly.length === 0 || sanListUpToPly.length > 10) {
    return false;
  }
  const prefix = sanListUpToPly.join(' ');
  if (ecoOpeningsExactMap.has(prefix)) return true;
  const stripped = sanListUpToPly.map(normalizeSanToken).join(' ');
  if (ecoOpeningsStrippedMap.has(stripped)) return true;
  return OPENING_BOOK.some(
    (entry) => entry.moves === prefix || entry.moves.startsWith(prefix + ' ')
  );
}

/**
 * Computes combined Win%-drop and capped Centipawn-Loss (CPL) penalty metric
 * so blunders are strictly penalized even when a position is already tilted.
 */
export function computeMoveLossMetric(winPercentLoss, effectiveCpl = 0) {
  const wLoss = Math.max(0, winPercentLoss || 0);
  const cpl = Math.max(0, effectiveCpl || 0);
  return Math.max(wLoss * 1.45, cpl * 0.135);
}

/**
 * Lichess-style per-move accuracy formula (0 - 100) from Win% drop [0..100] and capped CPL:
 * 103.1668 * exp(-0.04354 * lossMetric) - 3.1669, clamped to [0, 100].
 */
export function computeMoveAccuracy(winPercentLoss, effectiveCpl = 0) {
  const lossMetric = computeMoveLossMetric(winPercentLoss, effectiveCpl);
  const raw = 103.1668 * Math.exp(-0.04354 * lossMetric) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

/**
 * Aggregates per-move accuracies into overall player Game Accuracy [0..100]
 * using Lichess's 50% volatility/impact-weighted mean + 50% harmonic mean
 * so games with multiple blunders land around 35%–50%, club play around 65%–75%,
 * and 90%+ requires near-flawless play.
 */
export function computeGameAccuracy(moveEntries) {
  if (!moveEntries || moveEntries.length === 0) return 100;

  let weightedSum = 0;
  let weightTotal = 0;
  let harmonicDenom = 0;

  for (const entry of moveEntries) {
    const acc = typeof entry === 'number' ? entry : entry.accuracy;
    const lossMetric = typeof entry === 'number' ? Math.max(0, (100 - acc) * 0.35) : entry.lossMetric || 0;
    const clampedAcc = Math.max(0, Math.min(100, acc));
    const weight = 1 + 0.06 * Math.max(0, lossMetric);

    weightedSum += weight * clampedAcc;
    weightTotal += weight;
    harmonicDenom += 1 / Math.max(10, clampedAcc);
  }

  const weightedMean = weightTotal > 0 ? weightedSum / weightTotal : 100;
  const harmonicMean = harmonicDenom > 0 ? moveEntries.length / harmonicDenom : 100;
  const blended = 0.5 * weightedMean + 0.5 * harmonicMean;
  return Number(Math.max(0, Math.min(100, blended)).toFixed(1));
}

/**
 * 80 Non-Repeating Hype Chess Coach Commentary Lines (10 distinct lines across 8 categories)
 * mixing Chess.com instructional coaching with GothamChess meme hype.
 */
export const COACH_COMMENTARY_LINES = {
  rook_sacrifice: [
    'HE SACRIFICED THE ROOOOOOKKKKK!!',
    'THE ROOOOOOK!! Absolute cinema on the chessboard!',
    'AND HE SACRIFICES... THE ROOOOOOK!! Call the fire department!',
    'ROOK SACRIFICE?! Somebody check his pulse, this is pure madness!',
    'THE ROOK GOES BOOM!! My microphone just peaked screaming that!',
    'Goodbye Rook, hello checkmate attack! Absolute madman!',
    'A casual Rook sacrifice?! 3000 ELO energy right there!',
    'THE ROOOOOOK!! Sacrificed for glory and total domination!',
    'Who needs a Rook when you have total board control?! Genius!',
    'THAT ROOK HAD A FAMILY!! Unstoppable tactical brilliance!'
  ],
  brilliant: [
    'BrIlIaNt!!!@!!!!!!!!',
    'OH MY GOODNESS, A BRILLIANT MOVE!! Call an ambulance, but not for you!',
    '200 IQ galaxy-brain sacrifice! Stockfish is shedding a tear!',
    'DOUBLE EXCLAMATION MARK!! Pure tactical sorcery!',
    'Are you secretly Magnus Carlsen on a smurf account?!',
    'BRILLIANT!! Danger levels off the charts—you broke the eval bar!',
    "Unreal vision! Most players wouldn't spot that in a million years!",
    'CERTIFIED BRILLIANCY!! Frame this move and hang it on the wall!',
    'Big brain time! Sacrificing material for an unstoppable attack!',
    'Stockfish himself just stood up and applauded that move!'
  ],
  great: [
    'GREAT MOVE! The only move in the position that keeps the advantage!',
    'Pinpoint accuracy! You found the needle in the haystack.',
    'Single exclamation mark! Ice-cold precision under pressure.',
    'Clutch find! Danger levels! You countered their threat with a bigger threat!',
    "Surgical precision! You punished the opponent's setup immediately.",
    'Great move! That keeps maximum pressure on the enemy King.',
    'Sharp calculation! Checks, captures, attacks—you found the exact resource.',
    'Boom! Only move, and you played it without hesitation.',
    'Clean, forcing, and accurate—textbook Gotham tactical execution.',
    'You threaded the needle! Stockfish completely approves.'
  ],
  best: [
    'Best move! Controls key squares and keeps the initiative.',
    "Engine's #1 choice—clean, solid, and uncompromising.",
    'Textbook chess! Developing pieces and improving your position.',
    'Top engine move! Maintaining full control of the board.',
    'Solid and principled—hard to ask for a better continuation.',
    'Spot on! Improving piece coordination effortlessly.',
    "Right on the money! That's the exact move Stockfish recommends.",
    'Clinical accuracy—keeping the opponent completely tied down.',
    'Strong positional understanding—maximizing your piece activity.',
    'Pure fundamentals! Checks, captures, attacks—steady and accurate.'
  ],
  inaccuracy: [
    'Inaccuracy—playable, though there was a much sharper continuation.',
    'Slightly passive. You let the opponent breathe a little easier.',
    'Not terrible, not great—a small slip in accuracy.',
    'A tiny wobble! Check the green arrow for a cleaner path.',
    'Inaccuracy—remember danger levels! You had a stronger counter-threat.',
    'Playable, but a bit slow. Tempo matters in positions like this!',
    'Close, but no cigar—there was a more forcing move available.',
    'Slightly imprecise. The advantage shrinks just a little bit.',
    'Acceptable, though Stockfish prefers a more active square.',
    'A minor detour—still in the game, just missed the sharpest line.'
  ],
  mistake: [
    'Mistake! That lets the opponent right back into the game.',
    'Ouch, that hurts! Check the best-move arrow to see the missed plan.',
    'A serious slip—danger levels! Always check what your opponent threatens.',
    'Mistake! You gave away a big chunk of your advantage.',
    'Tactical oversight! That leaves a key weakness in your camp.',
    'Careful! That move walks straight into counterplay.',
    'Not what the doctor ordered—there was a much safer continuation.',
    'Momentum shift! The opponent has a real chance to equalize now.',
    'A costly mistake—checks, captures, attacks before every move!',
    'Slippery slope! Look at the green arrow for how to hold the balance.'
  ],
  blunder: [
    'BLUNDER?! What was that?! You just hung everything!',
    'Nooo, not like this!! The evaluation bar just fell off a cliff!',
    'OH NO, MY EYES!! Call an ambulance! Check the green arrow immediately!',
    "Botez Gambit activated?! That's a massive material giveaway!",
    'BLUNDER!! Welcome to the next episode of Guess the ELO!',
    'Wait... did you mouse-slip?! That completely flips the game!',
    'Disaster on the board! Checks, captures, and threats—every single turn!',
    'RIP evaluation bar! One move turned a solid game into pure chaos.',
    "Oof... that's going straight into the 'Guess the ELO' hall of fame!",
    'CRITICAL BLUNDER!! Danger levels ignored! Look at the green arrow to survive.'
  ],
  checkmate: [
    'CHECKMATE!! Good game, shake hands!',
    'LIGHTS OUT!! King trapped, game over!',
    'CHECKMATE!! Clinical finish—nowhere left to run!',
    "AND THAT'S ALL SHE WROTE!! Checkmate on the board!",
    "FATALITY!! Cleanest mate you'll see all day!",
    'GAME OVER!! The King has zero squares left!',
    'CHECKMATE!! Wrap it up and collect that sweet ELO!',
    'BOOM, CHECKMATE!! Absolute domination from start to finish!',
    'NO ESCAPE!! The net closed in and finished the job!',
    'CHECKMATE!! Flawless execution—Grandmaster energy to seal the win!'
  ]
};

/**
 * Non-repeating shuffle/queue phrase picker per category:
 * cycles through all 10 phrases of a category before repeating any line,
 * and avoids back-to-back boundary duplicates when refilling a deck.
 */
export class CoachPhrasePicker {
  constructor() {
    this.queues = new Map();
    this.lastPicked = new Map();
  }

  _refill(category) {
    const pool = COACH_COMMENTARY_LINES[category] || COACH_COMMENTARY_LINES.best;
    const deck = [...pool];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const prev = this.lastPicked.get(category);
    if (deck.length > 1 && deck[0] === prev) {
      [deck[0], deck[deck.length - 1]] = [deck[deck.length - 1], deck[0]];
    }
    this.queues.set(category, deck);
  }

  pick(category) {
    const key = COACH_COMMENTARY_LINES[category] ? category : 'best';
    const existing = this.queues.get(key);
    if (!existing || existing.length === 0) {
      this._refill(key);
    }
    const line = this.queues.get(key).shift();
    this.lastPicked.set(key, line);
    return line;
  }
}

/**
 * Genuine Position- & Clock-Aware Bot Thinking Time calculator (ms):
 * - Strict <5s Anti-Flag Protection: <= 110ms immediate execution
 * - Forced moves (1 legal move) or obvious recaptures: ~0.4s - 1.5s (faster in Bullet)
 * - 1+0 Bullet: 0.2s - 1.5s (drops to 0.15s - 0.4s under 15s left)
 * - 3+0 / 5+0 Blitz: 0.6s - 7.0s (occasional deep thinks up to 10s in complex middlegames;
 *   enters fast time-trouble mode 0.25s - 0.9s under 30s left)
 * - 10+0 Rapid: 1.0s - 18.0s (occasional critical spikes up to 25s when plenty of time remains)
 * - 15+10 / 30+0 / Unlimited: 1.5s on routine moves up to 35s - 60s in complex, high-branching
 *   middlegame or critical endgame positions
 * - Never exceeds ~12% of the bot's remaining clock time on any timed game.
 */
export function computeRealisticBotDelayMs({
  initialTimeMs = 600000,
  incrementMs = 0,
  unlimitedTime = false,
  botRemainingMs = 600000,
  ply = 0,
  legalMoves = [],
  inCheck = false,
  lastOpponentMove = null,
  chosenMove = null
} = {}) {
  // 1. Strict Anti-Flag Protection (< 5 seconds remaining): execute immediately (<= 110ms)
  if (!unlimitedTime && botRemainingMs < 5000) {
    return Math.min(110, Math.max(30, Math.floor(botRemainingMs * 0.022)));
  }

  const randBetween = (min, max) => min + Math.random() * (max - min);

  const isBullet = !unlimitedTime && initialTimeMs <= 90000;
  const isBlitz = !unlimitedTime && initialTimeMs > 90000 && initialTimeMs <= 300000;
  const isRapid10 =
    !unlimitedTime && initialTimeMs > 300000 && initialTimeMs <= 600000 && incrementMs === 0;
  // 15+10 Rapid, 30+0 Classical, or Unlimited
  const isLongOrUnlimited = unlimitedTime || (!isBullet && !isBlitz && !isRapid10);

  // 2. Fast Time-Trouble Mode when clock runs low
  if (!unlimitedTime) {
    if (isBullet && botRemainingMs < 15000) {
      return Math.round(Math.min(botRemainingMs * 0.12, randBetween(150, 400)));
    }
    if (isBlitz && botRemainingMs < 30000) {
      return Math.round(Math.min(botRemainingMs * 0.12, randBetween(250, 900)));
    }
    if (!isBullet && !isBlitz && botRemainingMs < 30000) {
      return Math.round(Math.min(botRemainingMs * 0.12, randBetween(280, 950)));
    }
  }

  // 3. Forced moves (1 legal move) or obvious recaptures -> Fast (~0.4s - 1.5s)
  const isForcedSingleMove = legalMoves.length <= 1;
  const isObviousRecapture = Boolean(
    lastOpponentMove &&
      lastOpponentMove.captured &&
      chosenMove &&
      chosenMove.to === lastOpponentMove.to
  );

  let targetMs;

  if (isForcedSingleMove || isObviousRecapture) {
    targetMs = isBullet ? randBetween(200, 650) : randBetween(400, 1500);
  } else {
    // 4. Evaluate position complexity from game phase, branching factor, captures & checks
    const numCaptures = legalMoves.filter(
      (m) => m.captured || (m.flags && m.flags.includes('e'))
    ).length;
    const numChecks = legalMoves.filter((m) => m.san && m.san.includes('+')).length;
    const branchingScore = Math.min(0.32, Math.max(0, (legalMoves.length - 18) / 75));
    const tacticalScore =
      Math.min(0.26, numCaptures * 0.045 + numChecks * 0.04) + (inCheck ? 0.1 : 0);

    const isOpening = ply < 10;
    const isMiddlegame = ply >= 12 && ply <= 58;
    const isCriticalComplex =
      ply >= 12 &&
      (legalMoves.length >= 28 || numCaptures >= 3 || numChecks >= 2 || inCheck);

    let complexity;
    if (isOpening) {
      complexity = randBetween(0.03, 0.25);
    } else if (isMiddlegame) {
      complexity = Math.min(1, randBetween(0.25, 0.72) + branchingScore + tacticalScore);
    } else {
      // Late opening transition or endgame
      complexity = Math.min(0.92, randBetween(0.14, 0.55) + tacticalScore * 0.8);
    }

    const deepThinkRoll = Math.random();

    if (isBullet) {
      // 1+0 Bullet: 0.2s - 1.5s
      targetMs = 200 + complexity * 1300;
    } else if (isBlitz) {
      // 3+0 / 5+0 Blitz: 0.6s - 7.0s, occasional deep thinks up to 10s in complex middlegames
      if (isMiddlegame && isCriticalComplex && botRemainingMs > 85000 && deepThinkRoll < 0.22) {
        targetMs = randBetween(7000, 10000);
      } else {
        targetMs = 600 + complexity * 6400;
      }
    } else if (isRapid10) {
      // 10+0 Rapid: 1.0s - 18.0s, occasional critical spikes up to 25s when plenty of time remains
      if (isCriticalComplex && botRemainingMs > 220000 && deepThinkRoll < 0.22) {
        targetMs = randBetween(18000, 25000);
      } else {
        targetMs = 1000 + complexity * 17000;
      }
    } else if (isLongOrUnlimited) {
      // 15+10 / 30+0 / Unlimited: 1.5s routine moves up to 35s - 60s in complex middlegames / critical endgames
      if (
        isCriticalComplex &&
        (unlimitedTime || botRemainingMs >= 320000) &&
        (deepThinkRoll < 0.32 || complexity >= 0.86)
      ) {
        targetMs = randBetween(35000, 60000);
      } else if (isOpening) {
        targetMs = randBetween(1500, 6200);
      } else {
        targetMs = 1500 + complexity * 31500;
      }
    }
  }

  // 5. Never exceed ~12% of the bot's remaining clock time (and preserve >4.4s anti-flag buffer)
  if (!unlimitedTime) {
    const maxTwelvePct = botRemainingMs * 0.12;
    const safetyBuffer = Math.max(110, botRemainingMs - 4400);
    targetMs = Math.min(targetMs, maxTwelvePct, safetyBuffer);
  }

  const floorMs = isBullet ? 150 : 250;
  return Math.round(Math.max(floorMs, targetMs));
}

export class StockfishEngine {
  constructor({ onStatusChange = null } = {}) {
    this.worker = null;
    this.ready = false;
    this.initializing = null;
    this.onStatusChange = onStatusChange;

    this._listeners = new Set();
    this._searching = false;
    this._taskChain = Promise.resolve();
    this._analysisAbortId = 0;
  }

  _emitStatus(state, message) {
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange({ state, message });
    }
  }

  /**
   * Spawns the self-contained local Stockfish Web Worker from `./lib/stockfish.js`
   * (same-origin, zero external network requests, zero CORS / SharedArrayBuffer requirements).
   */
  async init() {
    if (this.ready && this.worker) return true;
    if (this.initializing) return this.initializing;

    this.initializing = this._doInit();
    return this.initializing;
  }

  async _doInit() {
    this._emitStatus('loading', 'Loading Stockfish Engine...');

    try {
      const worker = await this._createLocalWorker(LOCAL_STOCKFISH_WORKER_URL);
      await this._handshakeWorker(worker);
      this.worker = worker;
      this.worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data.trim() : '';
        if (!line) return;
        for (const fn of Array.from(this._listeners)) {
          fn(line);
        }
      };
      this.worker.onerror = (err) => {
        console.error('Stockfish Worker runtime error:', err);
        this.ready = false;
        this.initializing = null;
        this._searching = false;
        this._emitStatus('error', 'Engine worker interrupted');
      };
      this.ready = true;
      this._emitStatus('ready', 'Stockfish 10 Ready');
      return true;
    } catch (err) {
      console.error(`Stockfish local worker load failed (${LOCAL_STOCKFISH_WORKER_URL}):`, err);
      this.ready = false;
      this.worker = null;
      this.initializing = null;
      this._emitStatus('error', 'Engine unavailable (reload page)');
      throw err || new Error('Failed to load local Stockfish Web Worker');
    }
  }

  async _createLocalWorker(workerUrl) {
    if (typeof Worker !== 'function') {
      throw new Error('Web Workers are not supported in this browser.');
    }
    return new Worker(workerUrl);
  }

  _handshakeWorker(worker) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        try {
          worker.terminate();
        } catch {
          // Ignore terminate errors
        }
        reject(new Error('Stockfish UCI handshake timed out'));
      }, 15000);

      let gotUciOk = false;
      let threadsMax = 1;
      let hashMin = 1;
      let hashMax = 1024;
      let hasHashOption = false;

      worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data.trim() : '';
        if (line.startsWith('option name Threads ')) {
          const m = line.match(/\bmax\s+(\d+)/);
          if (m) threadsMax = parseInt(m[1], 10) || 1;
        } else if (line.startsWith('option name Hash ')) {
          hasHashOption = true;
          const mMin = line.match(/\bmin\s+(\d+)/);
          const mMax = line.match(/\bmax\s+(\d+)/);
          if (mMin) hashMin = parseInt(mMin[1], 10) || 1;
          if (mMax) hashMax = parseInt(mMax[1], 10) || 1024;
        } else if (line === 'uciok') {
          gotUciOk = true;
          // Only send Threads option on multi-thread-capable builds:
          // single-threaded Stockfish 10 asm.js (min 1 max 1) already defaults to 1
          // and deadlocks if `setoption name Threads value 1` is sent.
          if (threadsMax > 1) {
            worker.postMessage(`setoption name Threads value ${ENGINE_THREADS}`);
          }
          if (!hasHashOption || hashMin !== hashMax) {
            const clampedHash = Math.max(hashMin, Math.min(hashMax, ENGINE_HASH_MB));
            worker.postMessage(`setoption name Hash value ${clampedHash}`);
          }
          worker.postMessage(`setoption name MultiPV value ${LOCAL_ANALYSIS_MULTIPV}`);
          worker.postMessage('isready');
        } else if (line === 'readyok' && gotUciOk) {
          clearTimeout(timeout);
          resolve(true);
        }
      };
      worker.onerror = (err) => {
        clearTimeout(timeout);
        try {
          worker.terminate();
        } catch {
          // Ignore terminate errors
        }
        reject(
          err instanceof Error
            ? err
            : new Error(err && err.message ? err.message : 'Stockfish worker error')
        );
      };

      worker.postMessage('uci');
    });
  }

  _send(cmd) {
    if (this.worker) {
      this.worker.postMessage(cmd);
    }
  }

  _waitForLine(predicate, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._listeners.delete(handler);
        reject(new Error('UCI wait timed out'));
      }, timeoutMs);

      const handler = (line) => {
        if (predicate(line)) {
          clearTimeout(timer);
          this._listeners.delete(handler);
          resolve(line);
        }
      };

      this._listeners.add(handler);
    });
  }

  async _syncReady() {
    const p = this._waitForLine((line) => line === 'readyok', 6000);
    this._send('isready');
    await p;
  }

  /**
   * Stops any currently running engine search and cancels any active batch analysis.
   */
  abortActiveTasks() {
    this._analysisAbortId++;
    if (this._searching && this.worker) {
      this._send('stop');
    }
  }

  /**
   * Serializes UCI jobs so searches never overlap or mix up `bestmove` lines.
   */
  _enqueue(jobFn) {
    const next = this._taskChain.then(jobFn, jobFn);
    this._taskChain = next.catch(() => {});
    return next;
  }

  /**
   * Runs a pure local UCI evaluation on a non-terminal FEN position (supporting MultiPV 1..4).
   * CRITICAL SIGN NORMALIZATION: Stockfish reports `score cp X` and `score mate N` from the
   * side-to-move's perspective, so we ALWAYS convert to White's perspective (`turn === 'b' ? -score : score`).
   *
   * Returns {
   *   source: 'stockfish', bestMove, ponder, whiteCp, whiteMate, pv, depth,
   *   secondBestMove, secondWhiteCp, secondWhiteMate, hasSecondPv, pvs
   * }.
   */
  async evaluatePosition(fen, { skill = 20, depth = null, movetime = null, multiPv = 1 } = {}) {
    await this.init();

    return this._enqueue(async () => {
      const turn = (fen.split(' ')[1] || 'w') === 'b' ? 'b' : 'w';
      const perspectiveSign = turn === 'b' ? -1 : 1;
      const targetMultiPv = Math.max(1, Math.min(4, Number(multiPv) || 1));

      this._send(`setoption name Skill Level value ${skill}`);
      this._send(`setoption name MultiPV value ${targetMultiPv}`);
      await this._syncReady();

      const pvMap = new Map();

      return new Promise((resolve, reject) => {
        const safetyTimer = setTimeout(() => {
          if (this._searching) {
            this._send('stop');
          }
        }, Math.max(7000, (movetime || 2500) + 4500));

        const failTimer = setTimeout(() => {
          this._listeners.delete(listener);
          this._searching = false;
          reject(new Error('Stockfish search timed out'));
        }, Math.max(11000, (movetime || 2500) + 7500));

        const listener = (line) => {
          if (line.startsWith('info ') && line.includes(' score ')) {
            const isBound = line.includes('upperbound') || line.includes('lowerbound');
            const mpvMatch = line.match(/\bmultipv\s+(\d+)/);
            const mpv = mpvMatch ? parseInt(mpvMatch[1], 10) : 1;
            if (mpv < 1 || mpv > targetMultiPv) return;

            const depthMatch = line.match(/\bdepth\s+(\d+)/);
            const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
            const pvMatch = line.match(
              /\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/
            );

            if (scoreMatch) {
              const prev = pvMap.get(mpv);
              const prevDepth = prev ? prev.depth : 0;
              const d = depthMatch ? parseInt(depthMatch[1], 10) : prevDepth;

              const shouldUpdate =
                !prev ||
                d > prevDepth ||
                (d === prevDepth && (!isBound || prev.isBound));

              if (shouldUpdate) {
                const scoreType = scoreMatch[1];
                const rawVal = parseInt(scoreMatch[2], 10);

                // Convert Stockfish side-to-move score to White's perspective
                let entryWhiteCp = 0;
                let entryWhiteMate = null;
                if (scoreType === 'cp') {
                  entryWhiteCp = rawVal * perspectiveSign;
                  entryWhiteMate = null;
                } else {
                  entryWhiteMate = rawVal * perspectiveSign;
                  entryWhiteCp = mateToSyntheticWhiteCp(entryWhiteMate);
                }

                let entryPv = prev ? prev.pv : [];
                if (pvMatch) {
                  const rawTokens = pvMatch[1].trim().split(/\s+/);
                  if (rawTokens.length > 0) {
                    const firstNorm = normalizeStandardUciMove(fen, rawTokens[0]);
                    entryPv = firstNorm ? [firstNorm, ...rawTokens.slice(1)] : rawTokens;
                  }
                }

                pvMap.set(mpv, {
                  multipv: mpv,
                  depth: Math.max(prevDepth, d),
                  isBound,
                  whiteCp: entryWhiteCp,
                  whiteMate: entryWhiteMate,
                  pv: entryPv
                });
              }
            }
          } else if (line.startsWith('bestmove ')) {
            clearTimeout(safetyTimer);
            clearTimeout(failTimer);
            this._listeners.delete(listener);
            this._searching = false;

            const parts = line.split(/\s+/);
            const rawBest =
              parts[1] && parts[1] !== '(none)'
                ? normalizeStandardUciMove(fen, parts[1])
                : null;
            const ponderIdx = parts.indexOf('ponder');
            const ponder = ponderIdx !== -1 ? parts[ponderIdx + 1] : null;

            const pvs = [];
            for (let k = 1; k <= targetMultiPv; k++) {
              const item = pvMap.get(k);
              if (item) {
                const move0 = item.pv[0] || (k === 1 ? rawBest : null);
                pvs.push({
                  multipv: pvs.length + 1,
                  bestMove: move0 || null,
                  pv: item.pv.length > 0 ? item.pv : move0 ? [move0] : [],
                  whiteCp: item.whiteCp,
                  whiteMate: item.whiteMate,
                  depth: item.depth
                });
              }
            }

            // Ensure PVs are ordered best-first for the side to move
            pvs.sort((a, b) => {
              const aMoverCp = a.whiteCp * perspectiveSign;
              const bMoverCp = b.whiteCp * perspectiveSign;
              return bMoverCp - aMoverCp;
            });
            pvs.forEach((entry, idx) => {
              entry.multipv = idx + 1;
            });

            const pv1 = pvs[0] || null;
            const pv2 = pvs.length > 1 ? pvs[1] : null;
            const bestMove = (pv1 && pv1.bestMove) || rawBest || null;
            const whiteCp = pv1 ? pv1.whiteCp : 0;
            const whiteMate = pv1 ? pv1.whiteMate : null;
            const latestDepth = pv1 ? pv1.depth : 0;
            const latestPv = pv1 ? pv1.pv : bestMove ? [bestMove] : [];

            resolve({
              source: 'stockfish',
              bestMove,
              ponder,
              whiteCp,
              whiteMate,
              pv: latestPv,
              depth: latestDepth,
              secondBestMove: pv2 ? pv2.bestMove : null,
              secondWhiteCp: pv2 ? pv2.whiteCp : null,
              secondWhiteMate: pv2 ? pv2.whiteMate : null,
              hasSecondPv: Boolean(pv2),
              pvs
            });
          }
        };

        this._searching = true;
        this._listeners.add(listener);
        this._send(`position fen ${fen}`);

        if (depth && movetime) {
          this._send(`go depth ${depth} movetime ${movetime}`);
        } else if (movetime) {
          this._send(`go movetime ${movetime}`);
        } else {
          this._send(`go depth ${depth || 12}`);
        }
      });
    });
  }

  /**
   * Computes the AI opponent's move for the given difficulty level (1..10).
   * Dynamically caps Stockfish search time when the bot's clock is low (<15s / <5s).
   * @param {string} fen Current board FEN
   * @param {number} levelNum Difficulty level 1..10
   * @param {Array<{from:string,to:string,promotion?:string,flags?:string,captured?:string}>} legalVerboseMoves
   * @param {{botRemainingMs?: number, unlimitedTime?: boolean}} clockCtx
   */
  async getAiMove(
    fen,
    levelNum,
    legalVerboseMoves = [],
    { botRemainingMs = Infinity, unlimitedTime = true, searchBudgetMs = null } = {}
  ) {
    const cfg =
      DIFFICULTY_LEVELS.find((l) => l.level === Number(levelNum)) || DIFFICULTY_LEVELS[3];

    // Shortcut if only 1 legal move exists
    if (legalVerboseMoves.length === 1) {
      const only = legalVerboseMoves[0];
      return {
        uci: `${only.from}${only.to}${only.promotion || ''}`,
        from: only.from,
        to: only.to,
        promotion: only.promotion || undefined,
        levelConfig: cfg
      };
    }

    // Controlled beginner blunder/suboptimal move blending for Levels 1-4
    if (cfg.blunderChance > 0 && legalVerboseMoves.length > 1 && Math.random() < cfg.blunderChance) {
      const choice = legalVerboseMoves[Math.floor(Math.random() * legalVerboseMoves.length)];
      return {
        uci: `${choice.from}${choice.to}${choice.promotion || ''}`,
        from: choice.from,
        to: choice.to,
        promotion: choice.promotion || undefined,
        levelConfig: cfg
      };
    }

    let searchDepth = cfg.depth;
    let searchMovetime = cfg.movetime;

    // Allow advanced levels (7-10) to calculate deeper inside longer thinking windows
    if (searchBudgetMs && cfg.level >= 7) {
      const allowedEngineTime = Math.min(2400, Math.floor(searchBudgetMs * 0.55));
      searchMovetime = Math.max(searchMovetime, allowedEngineTime);
    }

    if (!unlimitedTime && Number.isFinite(botRemainingMs)) {
      if (botRemainingMs < 5000) {
        searchDepth = Math.min(searchDepth, botRemainingMs < 2000 ? 4 : 7);
        searchMovetime = Math.min(searchMovetime, Math.max(30, Math.floor(botRemainingMs * 0.03)));
      } else if (botRemainingMs < 15000) {
        searchDepth = Math.min(searchDepth, 9);
        searchMovetime = Math.min(searchMovetime, 160);
      } else if (botRemainingMs < 30000) {
        searchDepth = Math.min(searchDepth, 11);
        searchMovetime = Math.min(searchMovetime, 260);
      }
    }

    const result = await this.evaluatePosition(fen, {
      skill: cfg.skill,
      depth: searchDepth,
      movetime: searchMovetime
    });

    const uci = result.bestMove;
    if (!uci && legalVerboseMoves.length > 0) {
      const fallback = legalVerboseMoves[0];
      return {
        uci: `${fallback.from}${fallback.to}${fallback.promotion || ''}`,
        from: fallback.from,
        to: fallback.to,
        promotion: fallback.promotion || undefined,
        levelConfig: cfg
      };
    }

    return {
      uci,
      from: uci ? uci.slice(0, 2) : null,
      to: uci ? uci.slice(2, 4) : null,
      promotion: uci && uci.length > 4 ? uci[4] : undefined,
      evalResult: result,
      levelConfig: cfg
    };
  }

  /**
   * Signals Stockfish to clear hash tables for a new game.
   */
  async startNewGame() {
    if (!this.ready) return;
    return this._enqueue(async () => {
      this._send('ucinewgame');
      await this._syncReady();
    });
  }

  /**
   * Performs a complete 100% Local Stockfish WASM post-game analysis across all positions:
   * 1) Runs local Stockfish Web Worker (`MultiPV 2`, `go movetime 450`) on every non-terminal ply
   * 2) Normalizes all scores strictly to White's perspective (`turn === 'b' ? -score : score`)
   * 3) Stores full SAN PV lines for tactical refutations & follow-up board arrows
   * 4) Grades moves strictly by Win% drop (<=2% Best, <=5% Good, 5–10% Inaccuracy, 10–20% Mistake, >20% or mate Blunder)
   *    plus MultiPV-2 Great (!) (>150 cp gap) and SEE True-Sacrifice Brilliant (!!).
   *
   * @param {Object} params
   * @param {Array<Object>} params.positions Array of { ply, fen, isCheckmate, isDraw, turn, legalCaptures }
   *   from ply 0 (startpos) through ply N (final position).
   * @param {Array<Object>} params.moves Array of N move records (ply 1..N):
   *   { ply, color, san, uci, from, to, piece, captured, promotion, flags, fenBefore, fenAfter }
   * @param {Function} params.uciToSanHelper Function (fen, uci) => SAN string
   * @param {Function} [params.pvToSanHelper] Function (fen, pvUciArray, maxMoves) => { sanMoves, formattedLine }
   * @param {Function} [params.sacrificeEvaluator] Optional Chess.js SEE sacrifice analyzer
   * @param {Function} [params.onProgress] Callback ({ current, total, percent, source, depth, stockfishCount, partialPositionEvals })
   */
  async analyzeFullGame({
    positions,
    moves,
    uciToSanHelper,
    pvToSanHelper = null,
    sacrificeEvaluator = null,
    onProgress = null
  }) {
    await this.init();

    // Cancel any ongoing play/analysis search first
    this.abortActiveTasks();
    const myAbortId = this._analysisAbortId;

    await this.startNewGame();

    const totalPositions = positions.length;
    const posEvals = new Array(totalPositions);
    let stockfishCount = 0;
    let totalDepthSum = 0;

    for (let i = 0; i < totalPositions; i++) {
      if (this._analysisAbortId !== myAbortId) {
        return { aborted: true };
      }

      const pos = positions[i];
      let evalSource = 'terminal';
      let evalDepth = 0;

      if (pos.isCheckmate) {
        // Side to move is checkmated -> the other side delivered checkmate
        const whiteWon = pos.turn === 'b';
        posEvals[i] = {
          source: 'terminal',
          depth: 0,
          bestMove: null,
          pv: [],
          pvSan: [],
          pvLineText: '',
          secondBestMove: null,
          secondWhiteCp: null,
          secondWhiteMate: null,
          secondWhiteWinPct: null,
          hasSecondPv: false,
          pvs: [],
          isCheckmate: true,
          whiteWon,
          whiteCp: whiteWon ? 10000 : -10000,
          whiteMate: null,
          matedTurn: pos.turn,
          whiteWinPct: whiteWon ? 100 : 0,
          whiteWinProb: whiteWon ? 1.0 : 0.0,
          evalLabel: whiteWon ? '1-0' : '0-1',
          barPercent: whiteWon ? 100 : 0
        };
      } else if (pos.isDraw) {
        posEvals[i] = {
          source: 'terminal',
          depth: 0,
          bestMove: null,
          pv: [],
          pvSan: [],
          pvLineText: '',
          secondBestMove: null,
          secondWhiteCp: null,
          secondWhiteMate: null,
          secondWhiteWinPct: null,
          hasSecondPv: false,
          pvs: [],
          whiteCp: 0,
          whiteMate: null,
          whiteWinPct: 50,
          whiteWinProb: 0.5,
          evalLabel: '0.0',
          barPercent: 50
        };
      } else {
        // 100% Pure Local Stockfish WASM Evaluation (MultiPV 2, go movetime 450)
        const res = await this.evaluatePosition(pos.fen, {
          skill: 20,
          depth: null,
          movetime: LOCAL_ANALYSIS_MOVETIME_MS,
          multiPv: LOCAL_ANALYSIS_MULTIPV
        });

        if (this._analysisAbortId !== myAbortId) {
          return { aborted: true };
        }

        evalSource = 'stockfish';
        evalDepth = Number(res.depth) || 0;
        stockfishCount++;
        totalDepthSum += evalDepth;

        const winPct = cpToWinPercent(res.whiteCp, res.whiteMate);
        const hasSecondPv = Boolean(
          res.hasSecondPv ||
            (res.secondWhiteCp !== null && res.secondWhiteCp !== undefined) ||
            (res.secondWhiteMate !== null && res.secondWhiteMate !== undefined)
        );
        const secondWhiteWinPct = hasSecondPv
          ? cpToWinPercent(res.secondWhiteCp, res.secondWhiteMate)
          : null;

        const pvUci = Array.isArray(res.pv) ? res.pv : [];
        let pvSan = [];
        let pvLineText = '';
        if (pvUci.length > 0 && typeof pvToSanHelper === 'function') {
          const converted = pvToSanHelper(pos.fen, pvUci, 6);
          if (converted) {
            pvSan = Array.isArray(converted.sanMoves) ? converted.sanMoves : [];
            pvLineText = converted.formattedLine || '';
          }
        } else if (pvUci.length > 0 && typeof uciToSanHelper === 'function') {
          const firstSan = uciToSanHelper(pos.fen, pvUci[0]);
          if (firstSan) {
            pvSan = [firstSan];
            pvLineText = firstSan;
          }
        }

        posEvals[i] = {
          source: 'stockfish',
          depth: evalDepth,
          bestMove: normalizeStandardUciMove(pos.fen, res.bestMove) || res.bestMove || null,
          pv: pvUci,
          pvSan,
          pvLineText,
          whiteCp: res.whiteCp,
          whiteMate: res.whiteMate ?? null,
          whiteWinPct: winPct,
          whiteWinProb: winPct / 100,
          secondBestMove:
            normalizeStandardUciMove(pos.fen, res.secondBestMove) || res.secondBestMove || null,
          secondWhiteCp: hasSecondPv ? res.secondWhiteCp : null,
          secondWhiteMate: hasSecondPv ? (res.secondWhiteMate ?? null) : null,
          secondWhiteWinPct,
          hasSecondPv,
          pvs: res.pvs || [],
          evalLabel: formatEvalLabel(res.whiteCp, res.whiteMate),
          barPercent: evalToWhiteBarPercent(res.whiteCp, res.whiteMate)
        };
      }

      if (typeof onProgress === 'function') {
        onProgress({
          current: i + 1,
          total: totalPositions,
          percent: Math.round(((i + 1) / totalPositions) * 100),
          source: evalSource,
          depth: evalDepth,
          stockfishCount,
          partialPositionEvals: posEvals.slice(0, i + 1)
        });
      }
    }

    // Classify every move (ply 1..N) using MultiPV-2 before-eval, played after-eval, and SEE sacrifices
    const allSans = moves.map((m) => m.san);
    const openingMatch = detectOpeningWithEco(allSans);
    const openingName = openingMatch ? openingMatch.name : null;
    const openingEco = openingMatch ? openingMatch.eco : null;

    const classifiedMoves = [];
    const whiteMoveMetrics = [];
    const blackMoveMetrics = [];

    const summary = {
      w: { brilliant: 0, great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
      b: { brilliant: 0, great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 }
    };

    const coachPicker = new CoachPhrasePicker();

    for (let idx = 0; idx < moves.length; idx++) {
      const move = moves[idx];
      const before = posEvals[idx];
      const after = posEvals[idx + 1];
      const posAfterMeta = positions[idx + 1];

      const isWhite = move.color === 'w';
      const moverWinPctBefore = isWhite ? before.whiteWinPct : 100 - before.whiteWinPct;
      const moverWinPctAfter = isWhite ? after.whiteWinPct : 100 - after.whiteWinPct;

      const playedBest = Boolean(before.bestMove && move.uci === before.bestMove);
      const winPercentLoss = playedBest ? 0 : Math.max(0, moverWinPctBefore - moverWinPctAfter);
      const deltaW = winPercentLoss / 100;

      const moverCpBefore = isWhite ? before.whiteCp : -before.whiteCp;
      const moverCpAfter = isWhite ? after.whiteCp : -after.whiteCp;
      const cpLoss = playedBest ? 0 : Math.max(0, moverCpBefore - moverCpAfter);

      // MultiPV 2 separation: difference between best move (MultiPV 1) and second-best move (MultiPV 2)
      let secondMoverWinPct = null;
      let secondMoverCp = null;
      let multiPvWinGap = 0;
      let multiPvCpGap = 0;
      if (before.hasSecondPv && before.secondWhiteWinPct !== null) {
        secondMoverWinPct = isWhite
          ? before.secondWhiteWinPct
          : 100 - before.secondWhiteWinPct;
        secondMoverCp = isWhite ? before.secondWhiteCp : -before.secondWhiteCp;
        multiPvWinGap = Math.max(0, moverWinPctBefore - secondMoverWinPct);
        multiPvCpGap = Math.max(0, moverCpBefore - secondMoverCp);
      }

      // Check forced-mate swings from mover's perspective
      const moverHadMate =
        before.whiteMate !== null &&
        before.whiteMate !== undefined &&
        ((isWhite && before.whiteMate > 0) || (!isWhite && before.whiteMate < 0));

      const moverDeliveredOrKeepsMate =
        posAfterMeta.isCheckmate ||
        (after.whiteMate !== null &&
          after.whiteMate !== undefined &&
          ((isWhite && after.whiteMate > 0) || (!isWhite && after.whiteMate < 0)));

      const moverAllowedMate =
        (posAfterMeta.isCheckmate && posAfterMeta.turn === move.color) ||
        (after.whiteMate !== null &&
          after.whiteMate !== undefined &&
          ((isWhite && after.whiteMate < 0) || (!isWhite && after.whiteMate > 0)));

      const opponentAlreadyHadMate =
        before.whiteMate !== null &&
        before.whiteMate !== undefined &&
        ((isWhite && before.whiteMate < 0) || (!isWhite && before.whiteMate > 0));

      const missedForcedMate = Boolean(moverHadMate && !moverDeliveredOrKeepsMate);
      const allowedNewMate = Boolean(!opponentAlreadyHadMate && moverAllowedMate);

      // Compute capped Centipawn Loss (effectiveCpl) for strict accuracy weighting
      let effectiveCpl = 0;
      if (!playedBest) {
        if (allowedNewMate) {
          effectiveCpl = Math.max(360, Math.min(700, Math.max(-350, moverCpBefore) + 700));
        } else if (missedForcedMate) {
          effectiveCpl = moverWinPctAfter < 65 ? 400 : moverWinPctAfter < 85 ? 220 : 120;
        } else if (opponentAlreadyHadMate && moverAllowedMate) {
          effectiveCpl = 15;
        } else if (Math.abs(moverCpBefore) >= 600) {
          effectiveCpl = cpLoss <= 50 ? cpLoss * 0.25 : Math.min(500, cpLoss * 0.65);
        } else {
          effectiveCpl = Math.min(600, cpLoss);
        }
      }

      const deliveredCheckmate = Boolean(posAfterMeta.isCheckmate || move.san.includes('#'));

      // Book Move (📖): First ~10 plies inside curated local Opening Book with <=2% Win% drop
      const isEarlyOpeningPly = idx < 10;
      const inLocalBook = isPrefixInBook(allSans.slice(0, idx + 1));
      const isBookMove = Boolean(
        isEarlyOpeningPly &&
          inLocalBook &&
          winPercentLoss <= 2 &&
          !deliveredCheckmate &&
          !allowedNewMate &&
          !missedForcedMate
      );

      // Strict True-Sacrifice Detection for Brilliant (!!) & Rook Sacrifice:
      // 1) Material Sacrifice: leaves a non-pawn piece (N, B, R, Q) genuinely en prise / loses
      //    immediate material (materialAfter < materialBefore by >= 2 pts, not a simple recapture)
      // 2) Matches pv1[0] (or within 15 cp) and leads to forced mate OR decisive advantage (>= +250 cp)
      //    over a multi-move tactical sequence (pv1 length >= 3 plies)
      // 3) Narrow winning path: pv1 outperforms pv2 by >= 150 cp (or finds forced mate pv2 misses)
      // 4) Not garbage-time: baseline evalBefore is within [-300 cp, +550 cp]
      let isTrueSacrifice = false;
      let isTrueRookSacrifice = false;
      let sacrificeInfo = null;

      if (!move.promotion && !deliveredCheckmate && !inLocalBook && idx >= 4) {
        if (typeof sacrificeEvaluator === 'function') {
          const sacRes = sacrificeEvaluator({
            move,
            idx,
            positions,
            moves,
            bestReplyUci: after.bestMove
          });
          if (sacRes && sacRes.isTrueSacrifice && sacRes.netSacrificed >= 2) {
            isTrueSacrifice = true;
            isTrueRookSacrifice = Boolean(sacRes.isRookSacrifice);
            sacrificeInfo = sacRes;
          }
        } else if (posAfterMeta.legalCaptures && posAfterMeta.legalCaptures.length > 0) {
          const capturedVal = move.captured ? PIECE_VALUES[move.captured] || 0 : 0;
          const bestReplyUci = after.bestMove;
          for (const cap of posAfterMeta.legalCaptures) {
            const victimVal = PIECE_VALUES[cap.captured] || 0;
            if (
              bestReplyUci &&
              cap.uci === bestReplyUci &&
              cap.to === move.to &&
              victimVal >= 3 &&
              victimVal - capturedVal >= 2
            ) {
              isTrueSacrifice = true;
              const pNames = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };
              sacrificeInfo = {
                isTrueSacrifice: true,
                isRookSacrifice: cap.captured === 'r',
                netSacrificed: victimVal - capturedVal,
                sacrificedPiece: cap.captured,
                sacrificedPieceName: pNames[cap.captured] || 'Piece',
                sacrificedSquare: cap.to
              };
              if (cap.captured === 'r') {
                isTrueRookSacrifice = true;
              }
            }
          }
        }
      }

      const moverMateAfter =
        after.whiteMate !== null && after.whiteMate !== undefined
          ? isWhite
            ? after.whiteMate
            : -after.whiteMate
          : null;
      const secondMoverHasMate = Boolean(
        before.hasSecondPv &&
          before.secondWhiteMate !== null &&
          before.secondWhiteMate !== undefined &&
          ((isWhite && before.secondWhiteMate > 0) || (!isWhite && before.secondWhiteMate < 0))
      );

      const pv1Length = Array.isArray(before.pv) ? before.pv.length : 0;
      const matchesBestForBrilliant =
        playedBest || (cpLoss <= 15 && !missedForcedMate && !allowedNewMate);
      const leadsToForcedMate = Boolean(moverMateAfter !== null && moverMateAfter > 0);
      const leadsToDecisiveGain = Boolean(
        !leadsToForcedMate && moverCpAfter >= 250 && !moverAllowedMate
      );
      const hasMultiMovePayoff = pv1Length >= 3;
      const uniqueNarrowContinuation = Boolean(
        before.hasSecondPv &&
          ((moverHadMate && !secondMoverHasMate) || (!moverHadMate && multiPvCpGap >= 150))
      );
      // When pv1 itself is a forced mate, use pv2's CP score as the pre-sacrifice baseline
      // so forced-mate sacrifices from equal/sharp positions qualify while garbage-time mates do not.
      const baselineEvalBefore =
        moverHadMate && before.hasSecondPv ? secondMoverCp : moverCpBefore;
      const notGarbageTime = Boolean(
        baselineEvalBefore !== null &&
          baselineEvalBefore <= 550 &&
          baselineEvalBefore >= -300 &&
          !(moverHadMate && secondMoverHasMate)
      );

      const qualifiesBrilliant = Boolean(
        isTrueSacrifice &&
          matchesBestForBrilliant &&
          (leadsToForcedMate || leadsToDecisiveGain) &&
          hasMultiMovePayoff &&
          uniqueNarrowContinuation &&
          notGarbageTime
      );

      // Great Move (!) gates: played top move (or <= 2% Win% loss) when 2nd best loses > 150 cp
      const isOnlyGoodMoveMultiPv = Boolean(
        before.hasSecondPv &&
          secondMoverWinPct !== null &&
          secondMoverWinPct < 90 &&
          moverWinPctAfter >= 28 &&
          (multiPvCpGap > 150 || (moverHadMate && !secondMoverHasMate))
      );

      const isMateBreakthroughFallback = Boolean(
        !before.hasSecondPv &&
          idx >= 4 &&
          !moverHadMate &&
          moverDeliveredOrKeepsMate &&
          moverCpBefore < 500
      );

      let classification;

      if (qualifiesBrilliant) {
        classification = {
          key: 'brilliant',
          label: 'Brilliant',
          symbol: '!!',
          badgeText: '!!',
          summaryBucket: 'brilliant'
        };
      } else if (isBookMove) {
        classification = {
          key: 'book',
          label: 'Book Move',
          symbol: '📖',
          badgeText: 'Book',
          summaryBucket: 'good'
        };
      } else if (
        (playedBest || winPercentLoss <= 2) &&
        !missedForcedMate &&
        !allowedNewMate &&
        (isOnlyGoodMoveMultiPv || isMateBreakthroughFallback)
      ) {
        classification = {
          key: 'great',
          label: 'Great Move',
          symbol: '!',
          badgeText: '!',
          summaryBucket: 'great'
        };
      } else if (
        playedBest ||
        (winPercentLoss <= 2 && !missedForcedMate && !allowedNewMate)
      ) {
        classification = {
          key: 'best',
          label: 'Best Move',
          symbol: '★',
          badgeText: '★',
          summaryBucket: 'best'
        };
      } else if (
        winPercentLoss > 20 ||
        effectiveCpl >= 350 ||
        allowedNewMate ||
        missedForcedMate
      ) {
        classification = {
          key: 'blunder',
          label: 'Blunder',
          symbol: '??',
          badgeText: '??',
          summaryBucket: 'blunder'
        };
      } else if (winPercentLoss > 10) {
        classification = {
          key: 'mistake',
          label: 'Mistake',
          symbol: '?',
          badgeText: '?',
          summaryBucket: 'mistake'
        };
      } else if (winPercentLoss > 5) {
        classification = {
          key: 'inaccuracy',
          label: 'Inaccuracy',
          symbol: '?!',
          badgeText: '?!',
          summaryBucket: 'inaccuracy'
        };
      } else {
        classification = {
          key: 'good',
          label: 'Good Move',
          symbol: '✓',
          badgeText: '✓',
          summaryBucket: 'good'
        };
      }

      const lossMetric = playedBest ? 0 : computeMoveLossMetric(winPercentLoss, effectiveCpl);
      const accuracy = playedBest ? 100 : computeMoveAccuracy(winPercentLoss, effectiveCpl);
      if (isWhite) {
        whiteMoveMetrics.push({ accuracy, lossMetric, winPercentLoss, effectiveCpl });
        summary.w[classification.summaryBucket]++;
      } else {
        blackMoveMetrics.push({ accuracy, lossMetric, winPercentLoss, effectiveCpl });
        summary.b[classification.summaryBucket]++;
      }

      const bestMoveUci = before.bestMove;
      const bestMoveSan =
        bestMoveUci && typeof uciToSanHelper === 'function'
          ? uciToSanHelper(move.fenBefore, bestMoveUci)
          : bestMoveUci;

      const bestPvUci = Array.isArray(before.pv) ? before.pv : bestMoveUci ? [bestMoveUci] : [];
      const bestPvSan = Array.isArray(before.pvSan) ? before.pvSan : bestMoveSan ? [bestMoveSan] : [];
      const bestPvLineText = before.pvLineText || bestPvSan.join(' ');
      const bestFollowUpUci = bestPvUci.length > 1 ? bestPvUci[1] : null;

      const afterPvUci = Array.isArray(after.pv) ? after.pv : [];
      const afterPvSan = Array.isArray(after.pvSan) ? after.pvSan : [];
      const afterPvLineText = after.pvLineText || afterPvSan.join(' ');

      const secondBestMoveUci = before.secondBestMove || null;
      const secondBestMoveSan =
        secondBestMoveUci && typeof uciToSanHelper === 'function'
          ? uciToSanHelper(move.fenBefore, secondBestMoveUci)
          : secondBestMoveUci;
      const secondBestEvalLabel = before.hasSecondPv
        ? formatEvalLabel(before.secondWhiteCp, before.secondWhiteMate)
        : null;

      // Pick deterministic, non-repeating Hype Chess Coach commentary line.
      // Only genuine Brilliant (!!) sacrifices can trigger Brilliant or "THE ROOOOOOK!!" reactions!
      let coachCategory;
      let coachLine;
      const isRookSacMove = Boolean(isTrueRookSacrifice && classification.key === 'brilliant');

      if (deliveredCheckmate) {
        coachCategory = 'checkmate';
        coachLine = coachPicker.pick('checkmate');
      } else if (isRookSacMove) {
        coachCategory = 'rook_sacrifice';
        coachLine = coachPicker.pick('rook_sacrifice');
      } else if (classification.key === 'brilliant') {
        coachCategory = 'brilliant';
        coachLine = coachPicker.pick('brilliant');
      } else if (classification.key === 'great') {
        coachCategory = 'great';
        coachLine = coachPicker.pick('great');
      } else if (classification.key === 'best' || classification.key === 'book') {
        coachCategory = 'best';
        coachLine = coachPicker.pick('best');
      } else if (classification.key === 'inaccuracy') {
        coachCategory = 'inaccuracy';
        coachLine = coachPicker.pick('inaccuracy');
      } else if (classification.key === 'mistake') {
        coachCategory = 'mistake';
        coachLine = coachPicker.pick('mistake');
      } else if (classification.key === 'blunder') {
        coachCategory = 'blunder';
        coachLine = coachPicker.pick('blunder');
      } else {
        // 'good' move: solid playable move, draws cleanly from 'best' deck
        coachCategory = 'best';
        coachLine = coachPicker.pick('best');
      }

      const brilliantMeta =
        classification.key === 'brilliant'
          ? {
              sacrificedPiece: sacrificeInfo?.sacrificedPiece || (isRookSacMove ? 'r' : null),
              sacrificedPieceName:
                sacrificeInfo?.sacrificedPieceName || (isRookSacMove ? 'Rook' : 'Piece'),
              sacrificedSquare: sacrificeInfo?.sacrificedSquare || move.to,
              netSacrificed: sacrificeInfo?.netSacrificed || 2,
              materialBefore:
                typeof sacrificeInfo?.materialBefore === 'number'
                  ? sacrificeInfo.materialBefore
                  : null,
              materialAfter:
                typeof sacrificeInfo?.materialAfter === 'number'
                  ? sacrificeInfo.materialAfter
                  : null,
              leadsToForcedMate,
              mateIn: leadsToForcedMate ? moverMateAfter : null,
              decisiveEvalLabel: after.evalLabel,
              multiPvCpGap
            }
          : null;

      classifiedMoves.push({
        ...move,
        classification,
        isRookSacrifice: isRookSacMove,
        brilliantMeta,
        deliveredCheckmate,
        coachCategory,
        coachLine,
        accuracy,
        winPercentLoss,
        effectiveCpl,
        deltaW,
        cpLoss,
        multiPvCpGap,
        multiPvWinGap,
        evalBefore: before,
        evalAfter: after,
        bestMoveUci,
        bestMoveSan,
        bestFollowUpUci,
        bestPvUci,
        bestPvSan,
        bestPvLineText,
        afterPvUci,
        afterPvSan,
        afterPvLineText,
        secondBestMoveUci,
        secondBestMoveSan,
        secondBestEvalLabel
      });
    }

    const avgDepth = stockfishCount > 0 ? Math.round(totalDepthSum / stockfishCount) : 0;

    return {
      aborted: false,
      openingName,
      openingEco,
      positionEvals: posEvals,
      moves: classifiedMoves,
      accuracy: {
        w: computeGameAccuracy(whiteMoveMetrics),
        b: computeGameAccuracy(blackMoveMetrics)
      },
      summary,
      engineStats: {
        stockfishPositions: stockfishCount,
        avgDepth,
        totalPositions
      }
    };
  }
}
