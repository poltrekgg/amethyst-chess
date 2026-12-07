/**
 * engine.js
 * Stockfish Web Worker controller (loaded via cross-origin safe Blob Worker),
 * 10 calibrated difficulty levels, UCI command serializer, and Chess.com-style
 * post-game move evaluation & classification pipeline.
 */

const STOCKFISH_CDNS = [
  'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js',
  'https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.js',
  './stockfish.js'
];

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
 * Converts White-perspective centipawns / mate into White Expected Win Probability [0..1].
 */
export function whiteWinProbability(whiteCp, whiteMate = null) {
  if (whiteMate !== null && whiteMate !== undefined) {
    if (whiteMate > 0) return 1.0;
    if (whiteMate < 0) return 0.0;
  }
  const clamped = Math.max(-1500, Math.min(1500, whiteCp || 0));
  return 1 / (1 + Math.exp(-0.00368208 * clamped));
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
 * Computes percentage fill [4..96] (or 0 / 100 for mate) for White's portion of the Eval Bar.
 */
export function evalToWhiteBarPercent(whiteCp, whiteMate = null) {
  if (whiteMate !== null && whiteMate !== undefined) {
    return whiteMate > 0 ? 100 : 0;
  }
  const winProb = whiteWinProbability(whiteCp, null);
  return Math.max(4, Math.min(96, winProb * 100));
}

/**
 * Detects the best matching opening name for a sequence of SAN moves.
 */
export function detectOpening(sanList) {
  if (!sanList || sanList.length === 0) return null;
  const joined = sanList.slice(0, 12).join(' ');
  let best = null;
  for (const entry of OPENING_BOOK) {
    if (joined === entry.moves || joined.startsWith(entry.moves + ' ')) {
      if (!best || entry.moves.length > best.moves.length) {
        best = entry;
      }
    }
  }
  return best ? best.name : null;
}

/**
 * Checks whether the exact prefix up to ply (1-based) is inside our Opening Book.
 */
function isPrefixInBook(sanListUpToPly) {
  if (!sanListUpToPly || sanListUpToPly.length === 0 || sanListUpToPly.length > 10) {
    return false;
  }
  const prefix = sanListUpToPly.join(' ');
  return OPENING_BOOK.some(
    (entry) => entry.moves === prefix || entry.moves.startsWith(prefix + ' ')
  );
}

/**
 * Move accuracy formula (0 - 100) from win-probability drop deltaW in [0..1].
 */
export function computeMoveAccuracy(deltaW) {
  const winLossPct = Math.max(0, deltaW * 100);
  const raw = 103.1668 * Math.exp(-0.04354 * winLossPct) - 3.1669;
  return Math.max(0, Math.min(100, raw));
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
   * Spawns Stockfish inside a Blob Web Worker so cross-origin CDN loading
   * works cleanly on any static server without freezing the main UI thread.
   */
  async init() {
    if (this.ready && this.worker) return true;
    if (this.initializing) return this.initializing;

    this.initializing = this._doInit();
    return this.initializing;
  }

  async _doInit() {
    this._emitStatus('loading', 'Loading Stockfish Worker...');

    let lastErr = null;
    for (const cdnUrl of STOCKFISH_CDNS) {
      try {
        const worker = await this._createWorkerFromCdn(cdnUrl);
        await this._handshakeWorker(worker);
        this.worker = worker;
        this.worker.onmessage = (e) => {
          const line = typeof e.data === 'string' ? e.data.trim() : '';
          if (!line) return;
          for (const fn of Array.from(this._listeners)) {
            fn(line);
          }
        };
        this.ready = true;
        this._emitStatus('ready', 'Stockfish 10 Ready');
        return true;
      } catch (err) {
        lastErr = err;
        console.warn(`Stockfish load failed from ${cdnUrl}:`, err);
      }
    }

    this.initializing = null;
    this._emitStatus('error', 'Engine unavailable (check network)');
    throw lastErr || new Error('Failed to load Stockfish Web Worker');
  }

  async _createWorkerFromCdn(cdnUrl) {
    // Strategy 1: Fetch source via CORS and instantiate a self-contained Blob Worker
    try {
      const response = await fetch(cdnUrl, { mode: 'cors' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const scriptText = await response.text();
      const blob = new Blob([scriptText], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      // Revoke after short tick so worker finishes booting script cleanly
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
      return worker;
    } catch (fetchErr) {
      // Strategy 2: Fallback to importScripts inside a Blob Worker
      const bootstrap = `importScripts(${JSON.stringify(cdnUrl)});`;
      const blob = new Blob([bootstrap], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
      return worker;
    }
  }

  _handshakeWorker(worker) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        worker.terminate();
        reject(new Error('Stockfish UCI handshake timed out'));
      }, 10000);

      let gotUciOk = false;
      worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data.trim() : '';
        if (line === 'uciok') {
          gotUciOk = true;
          worker.postMessage('isready');
        } else if (line === 'readyok' && gotUciOk) {
          clearTimeout(timeout);
          resolve(true);
        }
      };
      worker.onerror = (err) => {
        clearTimeout(timeout);
        worker.terminate();
        reject(err);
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
   * Runs a single UCI evaluation on a non-terminal FEN position.
   * Returns { bestMove, ponder, whiteCp, whiteMate, pv, depth }.
   */
  async evaluatePosition(fen, { skill = 20, depth = 12, movetime = null } = {}) {
    await this.init();

    return this._enqueue(async () => {
      const turn = fen.split(' ')[1] || 'w';
      const perspectiveSign = turn === 'w' ? 1 : -1;

      this._send(`setoption name Skill Level value ${skill}`);
      await this._syncReady();

      let latestDepth = 0;
      let whiteCp = 0;
      let whiteMate = null;
      let latestPv = [];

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
            const depthMatch = line.match(/\bdepth\s+(\d+)/);
            const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
            const pvMatch = line.match(
              /\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/
            );

            if (scoreMatch) {
              const d = depthMatch ? parseInt(depthMatch[1], 10) : latestDepth;
              if (!isBound || d > latestDepth || latestDepth === 0) {
                latestDepth = Math.max(latestDepth, d);
                const scoreType = scoreMatch[1];
                const rawVal = parseInt(scoreMatch[2], 10);

                if (scoreType === 'cp') {
                  whiteCp = rawVal * perspectiveSign;
                  whiteMate = null;
                } else {
                  whiteMate = rawVal * perspectiveSign;
                  const sign = whiteMate >= 0 ? 1 : -1;
                  whiteCp = sign * (10000 - Math.min(99, Math.abs(whiteMate)) * 100);
                }

                if (pvMatch) {
                  latestPv = pvMatch[1].trim().split(/\s+/);
                }
              }
            }
          } else if (line.startsWith('bestmove ')) {
            clearTimeout(safetyTimer);
            clearTimeout(failTimer);
            this._listeners.delete(listener);
            this._searching = false;

            const parts = line.split(/\s+/);
            const rawBest = parts[1] && parts[1] !== '(none)' ? parts[1] : null;
            const ponderIdx = parts.indexOf('ponder');
            const ponder = ponderIdx !== -1 ? parts[ponderIdx + 1] : null;

            resolve({
              bestMove: rawBest || latestPv[0] || null,
              ponder,
              whiteCp,
              whiteMate,
              pv: latestPv,
              depth: latestDepth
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
   * Performs a complete Chess.com-style post-game analysis across all positions in the game.
   *
   * @param {Object} params
   * @param {Array<Object>} params.positions Array of { ply, fen, isCheckmate, isDraw, turn, legalCaptures }
   *   from ply 0 (startpos) through ply N (final position).
   * @param {Array<Object>} params.moves Array of N move records (ply 1..N):
   *   { ply, color, san, uci, from, to, piece, captured, promotion, flags, fenBefore, fenAfter }
   * @param {Function} params.uciToSanHelper Function (fen, uci) => SAN string
   * @param {Function} params.onProgress Callback ({ current, total, percent })
   */
  async analyzeFullGame({ positions, moves, uciToSanHelper, onProgress = null }) {
    await this.init();

    // Cancel any ongoing play/analysis search first
    this.abortActiveTasks();
    const myAbortId = this._analysisAbortId;

    await this.startNewGame();

    const totalPositions = positions.length;
    const analysisDepth = moves.length > 70 ? 10 : 12;
    const analysisMoveTime = moves.length > 70 ? 140 : 190;

    const posEvals = new Array(totalPositions);

    for (let i = 0; i < totalPositions; i++) {
      if (this._analysisAbortId !== myAbortId) {
        return { aborted: true };
      }

      const pos = positions[i];
      if (pos.isCheckmate) {
        // Side to move is checkmated -> the other side delivered checkmate
        const whiteWon = pos.turn === 'b';
        posEvals[i] = {
          bestMove: null,
          isCheckmate: true,
          whiteWon,
          whiteCp: whiteWon ? 10000 : -10000,
          whiteMate: null,
          matedTurn: pos.turn,
          whiteWinProb: whiteWon ? 1.0 : 0.0,
          evalLabel: whiteWon ? '1-0' : '0-1',
          barPercent: whiteWon ? 100 : 0
        };
      } else if (pos.isDraw) {
        posEvals[i] = {
          bestMove: null,
          whiteCp: 0,
          whiteMate: null,
          whiteWinProb: 0.5,
          evalLabel: '0.0',
          barPercent: 50
        };
      } else {
        const res = await this.evaluatePosition(pos.fen, {
          skill: 20,
          depth: analysisDepth,
          movetime: analysisMoveTime
        });

        if (this._analysisAbortId !== myAbortId) {
          return { aborted: true };
        }

        posEvals[i] = {
          bestMove: res.bestMove,
          pv: res.pv,
          whiteCp: res.whiteCp,
          whiteMate: res.whiteMate,
          whiteWinProb: whiteWinProbability(res.whiteCp, res.whiteMate),
          evalLabel: formatEvalLabel(res.whiteCp, res.whiteMate),
          barPercent: evalToWhiteBarPercent(res.whiteCp, res.whiteMate)
        };
      }

      if (typeof onProgress === 'function') {
        onProgress({
          current: i + 1,
          total: totalPositions,
          percent: Math.round(((i + 1) / totalPositions) * 100)
        });
      }
    }

    // Classify every move (ply 1..N) using posEvals[i - 1] -> posEvals[i]
    const allSans = moves.map((m) => m.san);
    const openingName = detectOpening(allSans);

    const classifiedMoves = [];
    const whiteAccuracies = [];
    const blackAccuracies = [];

    const summary = {
      w: { brilliant: 0, great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
      b: { brilliant: 0, great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 }
    };

    const coachPicker = new CoachPhrasePicker();
    let prevDeltaW = 0;

    for (let idx = 0; idx < moves.length; idx++) {
      const move = moves[idx];
      const before = posEvals[idx];
      const after = posEvals[idx + 1];
      const posAfterMeta = positions[idx + 1];

      const isWhite = move.color === 'w';
      const moverWinBefore = isWhite ? before.whiteWinProb : 1 - before.whiteWinProb;
      const moverWinAfter = isWhite ? after.whiteWinProb : 1 - after.whiteWinProb;

      const playedBest = Boolean(before.bestMove && move.uci === before.bestMove);
      const rawDeltaW = moverWinBefore - moverWinAfter;
      const deltaW = playedBest ? 0 : Math.max(0, rawDeltaW);

      const moverCpBefore = isWhite ? before.whiteCp : -before.whiteCp;
      const moverCpAfter = isWhite ? after.whiteCp : -after.whiteCp;
      const cpLoss = playedBest ? 0 : Math.max(0, moverCpBefore - moverCpAfter);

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
        after.whiteMate !== null &&
        after.whiteMate !== undefined &&
        ((isWhite && after.whiteMate < 0) || (!isWhite && after.whiteMate > 0));

      const opponentAlreadyHadMate =
        before.whiteMate !== null &&
        before.whiteMate !== undefined &&
        ((isWhite && before.whiteMate < 0) || (!isWhite && before.whiteMate > 0));

      // Sacrifice check for Brilliant (!!) and Rook Sacrifice detection:
      const capturedVal = move.captured ? PIECE_VALUES[move.captured] || 0 : 0;
      let offeredSacrifice = false;
      let offeredRookSacrifice = false;

      if (posAfterMeta.legalCaptures && posAfterMeta.legalCaptures.length > 0) {
        const bestReplyUci = after.bestMove;
        for (const cap of posAfterMeta.legalCaptures) {
          const victimVal = PIECE_VALUES[cap.captured] || 0;
          const attackerVal = PIECE_VALUES[cap.piece] || 0;
          const isBestReply = bestReplyUci && cap.uci === bestReplyUci;

          if (
            (isBestReply && victimVal >= 3 && victimVal > capturedVal) ||
            (victimVal >= 3 && victimVal - attackerVal >= 2 && victimVal > capturedVal) ||
            (cap.captured === 'r' &&
              move.piece === 'r' &&
              cap.to === move.to &&
              victimVal > capturedVal &&
              (isBestReply || attackerVal <= 5))
          ) {
            offeredSacrifice = true;
            if (cap.captured === 'r') {
              offeredRookSacrifice = true;
            }
          }
        }
      }

      const inBook = isPrefixInBook(allSans.slice(0, idx + 1));
      const deliveredCheckmate = Boolean(posAfterMeta.isCheckmate || move.san.includes('#'));

      let classification;

      if (
        offeredSacrifice &&
        deltaW <= 0.025 &&
        moverWinAfter >= 0.52 &&
        moverWinBefore <= 0.985 &&
        idx >= 4
      ) {
        classification = {
          key: 'brilliant',
          label: 'Brilliant',
          symbol: '!!',
          badgeText: '!!',
          summaryBucket: 'brilliant'
        };
      } else if (
        (playedBest || deltaW <= 0.012) &&
        !inBook &&
        idx >= 4 &&
        ((!moverHadMate && moverDeliveredOrKeepsMate && moverWinBefore < 0.94) ||
          (prevDeltaW >= 0.12 && moverWinAfter >= 0.55 && moverWinBefore <= 0.9) ||
          (moverWinBefore >= 0.3 &&
            moverWinBefore <= 0.72 &&
            (move.captured || move.san.includes('+')) &&
            playedBest))
      ) {
        classification = {
          key: 'great',
          label: 'Great Move',
          symbol: '!',
          badgeText: '!',
          summaryBucket: 'great'
        };
      } else if (inBook && deltaW <= 0.025) {
        classification = {
          key: 'book',
          label: 'Book Move',
          symbol: '📖',
          badgeText: 'Book',
          summaryBucket: 'good'
        };
      } else if (playedBest || (deltaW <= 0.015 && cpLoss <= 15)) {
        classification = {
          key: 'best',
          label: 'Best Move',
          symbol: '★',
          badgeText: '★',
          summaryBucket: 'best'
        };
      } else if (
        deltaW > 0.2 ||
        (!opponentAlreadyHadMate && moverAllowedMate) ||
        (moverHadMate && !moverDeliveredOrKeepsMate && moverWinAfter < 0.65)
      ) {
        classification = {
          key: 'blunder',
          label: 'Blunder',
          symbol: '??',
          badgeText: '??',
          summaryBucket: 'blunder'
        };
      } else if (
        deltaW > 0.105 ||
        (moverHadMate && !moverDeliveredOrKeepsMate && moverWinAfter < 0.85)
      ) {
        classification = {
          key: 'mistake',
          label: 'Mistake',
          symbol: '?',
          badgeText: '?',
          summaryBucket: 'mistake'
        };
      } else if (deltaW > 0.05 || (moverHadMate && !moverDeliveredOrKeepsMate)) {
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

      const accuracy = computeMoveAccuracy(deltaW);
      if (isWhite) {
        whiteAccuracies.push(accuracy);
        summary.w[classification.summaryBucket]++;
      } else {
        blackAccuracies.push(accuracy);
        summary.b[classification.summaryBucket]++;
      }

      const bestMoveUci = before.bestMove;
      const bestMoveSan =
        bestMoveUci && typeof uciToSanHelper === 'function'
          ? uciToSanHelper(move.fenBefore, bestMoveUci)
          : bestMoveUci;

      // Pick deterministic, non-repeating Hype Chess Coach commentary line
      let coachCategory;
      let coachLine;
      const isRookSacMove =
        offeredRookSacrifice &&
        (classification.key === 'brilliant' || classification.key === 'great');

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
        // 'good' move: solid playable move, draws cleanly from 'best' deck or notes alternative
        coachCategory = 'best';
        coachLine = coachPicker.pick('best');
      }

      classifiedMoves.push({
        ...move,
        classification,
        isRookSacrifice: isRookSacMove,
        deliveredCheckmate,
        coachCategory,
        coachLine,
        accuracy,
        deltaW,
        cpLoss,
        evalBefore: before,
        evalAfter: after,
        bestMoveUci,
        bestMoveSan
      });

      prevDeltaW = deltaW;
    }

    const avg = (arr) =>
      arr.length === 0 ? 100 : arr.reduce((sum, v) => sum + v, 0) / arr.length;

    return {
      aborted: false,
      openingName,
      positionEvals: posEvals,
      moves: classifiedMoves,
      accuracy: {
        w: Number(avg(whiteAccuracies).toFixed(1)),
        b: Number(avg(blackAccuracies).toFixed(1))
      },
      summary
    };
  }
}
