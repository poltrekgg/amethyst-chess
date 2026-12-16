/**
 * app.js
 * Main application controller for Amethyst Chess:
 * - Interactive 2D SVG chessboard (smooth pointer drag-and-drop + click-to-move)
 * - Complete chess rules via chess.js (castling, en passant, promotion, checkmate, draws)
 * - Dual high-precision chess clocks with timeout handling
 * - 10-level Stockfish AI integration & Chess.com-style Post-Game Analysis / Review
 */

import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.0.0/+esm';
import { audio } from './audio.js';
import {
  StockfishEngine,
  DIFFICULTY_LEVELS,
  PIECE_VALUES,
  formatEvalLabel,
  evalToWhiteBarPercent,
  detectOpening,
  detectOpeningWithEco,
  setEcoOpeningsMap,
  computeRealisticBotDelayMs,
  normalizeStandardUciMove
} from './engine.js';
import { P2PMultiplayerManager, normalizeRoomCode } from './multiplayer.js';
import {
  RankedMultiplayerManager,
  BADGE_DEFINITIONS,
  getUtcDateString,
  computeNextDailyStreak,
  calculatePuzzleRatingChange,
  getRankedTimeControl,
  getProfileEloForCategory,
  computeEloBounds,
  formatEloTransitionText
} from './ranked.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

const STORAGE_KEY_NICKNAME = 'amethyst_chess_nickname';
const STORAGE_KEY_THEME = 'amethyst_chess_theme';
const STORAGE_KEY_PUZZLE_LOCAL = 'amethyst_chess_puzzle_local';

export const COLOR_THEMES = [
  {
    id: 'amethyst',
    name: 'Amethyst',
    short: 'Amethyst',
    light: '#e2e8f0',
    dark: '#4a3c6e'
  },
  {
    id: 'emerald',
    name: 'Emerald Classic',
    short: 'Emerald',
    light: '#eeeed2',
    dark: '#769656'
  },
  {
    id: 'ocean',
    name: 'Midnight Ocean',
    short: 'Ocean',
    light: '#eae9d2',
    dark: '#4b7399'
  },
  {
    id: 'crimson',
    name: 'Crimson Onyx',
    short: 'Crimson',
    light: '#e5e7eb',
    dark: '#7f1d1d'
  },
  {
    id: 'carbon',
    name: 'Monochrome Carbon',
    short: 'Carbon',
    light: '#f5f5f5',
    dark: '#404040'
  }
];

const OPERA_GAME_MOVES = [
  'e4', 'e5', 'Nf3', 'd6', 'd4', 'Bg4', 'dxe5', 'Bxf3',
  'Qxf3', 'dxe5', 'Bc4', 'Nf6', 'Qb3', 'Qe7', 'Nc3', 'c6',
  'Bg5', 'b5', 'Nxb5', 'cxb5', 'Bxb5+', 'Nbd7', 'O-O-O', 'Rd8',
  'Rxd7', 'Rxd7', 'Rd1', 'Qe6', 'Bxd7+', 'Nxd7', 'Qb8+', 'Nxb8',
  'Rd8#'
];

/* ==========================================================================
   Chess.js Compatibility & Position Helpers
   ========================================================================== */

const MAX_PREMOVE_QUEUE = 16;

/**
 * Computes Chess.com / Lichess style pseudo-legal pre-move destination squares
 * on a virtual board state (`piece` at `originSq`), allowing speculative captures/recaptures
 * and lines through current blockers that may vacate or open after opponent replies.
 */
function computePseudoLegalPremoveTargetsForPiece(
  piece,
  originSq,
  playerColor,
  { canCastleKingside = false, canCastleQueenside = false } = {}
) {
  if (!piece || piece.color !== playerColor) return [];

  const f0 = originSq.charCodeAt(0) - 97;
  const r0 = parseInt(originSq[1], 10);
  const targets = [];

  for (let f = 0; f < 8; f++) {
    for (let r = 1; r <= 8; r++) {
      if (f === f0 && r === r0) continue;
      const df = f - f0;
      const dr = r - r0;
      const adf = Math.abs(df);
      const adr = Math.abs(dr);
      let ok = false;

      switch (piece.type) {
        case 'n':
          ok = (adf === 1 && adr === 2) || (adf === 2 && adr === 1);
          break;
        case 'b':
          ok = adf === adr;
          break;
        case 'r':
          ok = df === 0 || dr === 0;
          break;
        case 'q':
          ok = df === 0 || dr === 0 || adf === adr;
          break;
        case 'k': {
          const homeRank = playerColor === 'w' ? 1 : 8;
          const isKingsideCastle =
            canCastleKingside && f0 === 4 && r0 === homeRank && r === homeRank && (f === 6 || f === 7);
          const isQueensideCastle =
            canCastleQueenside && f0 === 4 && r0 === homeRank && r === homeRank && (f === 2 || f === 0);
          ok = (adf <= 1 && adr <= 1) || isKingsideCastle || isQueensideCastle;
          break;
        }
        case 'p': {
          const dir = playerColor === 'w' ? 1 : -1;
          const startRank = playerColor === 'w' ? 2 : 7;
          ok =
            (df === 0 && dr === dir) ||
            (df === 0 && r0 === startRank && dr === 2 * dir) ||
            (adf === 1 && dr === dir);
          break;
        }
        default:
          ok = false;
      }

      if (ok) {
        targets.push(`${FILES[f]}${r}`);
      }
    }
  }

  return targets;
}

function checkIsInCheck(chess) {
  return typeof chess.inCheck === 'function' ? chess.inCheck() : chess.isCheck();
}

/**
 * Creates a properly scaled SVG element referencing the 45x45 cburnett piece sprite.
 */
function createPieceSvgEl(pieceCode, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 45 45');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  if (className) {
    svg.setAttribute('class', className);
  }
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#piece-${pieceCode}`);
  use.setAttribute('x', '0');
  use.setAttribute('y', '0');
  use.setAttribute('width', '45');
  use.setAttribute('height', '45');
  svg.appendChild(use);
  return svg;
}

function findKingSquare(chess, color) {
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (p && p.type === 'k' && p.color === color) {
        return `${FILES[c]}${8 - r}`;
      }
    }
  }
  return null;
}

function extractLegalCaptures(chess) {
  const moves = chess.moves({ verbose: true });
  return moves
    .filter((m) => m.captured || (m.flags && m.flags.includes('e')))
    .map((m) => ({
      uci: `${m.from}${m.to}${m.promotion || ''}`,
      from: m.from,
      to: m.to,
      piece: m.piece,
      captured: m.captured || 'p'
    }));
}

function hasMatingMaterial(chess, color) {
  const board = chess.board();
  let minors = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p || p.color !== color || p.type === 'k') continue;
      if (p.type === 'p' || p.type === 'r' || p.type === 'q') return true;
      if (p.type === 'n' || p.type === 'b') minors++;
    }
  }
  return minors >= 2; // Lone king or single minor piece flagged opponent -> draw if lone king
}

function hasOnlyLoneKing(chess, color) {
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (p && p.color === color && p.type !== 'k') return false;
    }
  }
  return true;
}

const LVA_ATTACKER_ORDER = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100
};

/**
 * Computes exact legal-move Static Exchange Evaluation (SEE) material gain
 * for the side-to-move capturing onto `targetSq` in `chessInstance`.
 * Uses real chess.js legal moves at every depth so pins, checks, overloaded
 * defenders, and discovered checks are handled accurately.
 */
function computeSeeGainOnSquare(chessInstance, targetSq, depth = 0) {
  if (depth > 8) return 0;
  const legalCaps = chessInstance
    .moves({ verbose: true })
    .filter((m) => m.to === targetSq && (m.captured || (m.flags && m.flags.includes('e'))));

  if (legalCaps.length === 0) return 0;

  legalCaps.sort(
    (a, b) => (LVA_ATTACKER_ORDER[a.piece] ?? 99) - (LVA_ATTACKER_ORDER[b.piece] ?? 99)
  );

  const lva = legalCaps[0];
  const capturedType = lva.captured || 'p';
  const capturedVal = PIECE_VALUES[capturedType] || 0;
  const promoGain = lva.promotion ? (PIECE_VALUES[lva.promotion] || 0) - PIECE_VALUES.p : 0;
  const immediateGain = capturedVal + promoGain;

  const next = new Chess(chessInstance.fen());
  const executed = next.move({
    from: lva.from,
    to: lva.to,
    promotion: lva.promotion || undefined
  });
  if (!executed) return 0;
  if (next.isCheckmate()) return immediateGain;

  const replyGain = computeSeeGainOnSquare(next, targetSq, depth + 1);
  return Math.max(0, immediateGain - replyGain);
}

/**
 * Evaluates whether `move` is a genuine non-pawn material sacrifice (>= 2 points net material
 * offered/given up compared to before the move, excluding simple promotions, defended pieces,
 * equal trades/recaptures, and two-square equal/winning piece trades).
 */
function computeMaterialBalanceFromFen(fen, color) {
  if (!fen || typeof fen !== 'string') return 0;
  const placement = fen.split(' ')[0] || '';
  let score = 0;
  for (let i = 0; i < placement.length; i++) {
    const ch = placement[i];
    if (ch === '/' || (ch >= '1' && ch <= '8')) continue;
    const lower = ch.toLowerCase();
    if (lower === 'k') continue;
    const val = PIECE_VALUES[lower] || 0;
    const pColor = ch === lower ? 'b' : 'w';
    score += pColor === color ? val : -val;
  }
  return score;
}

const SAC_PIECE_NAMES = {
  q: 'Queen',
  r: 'Rook',
  b: 'Bishop',
  n: 'Knight',
  p: 'Pawn'
};

export function evaluateMoveSacrifice({ move, idx, positions, bestReplyUci }) {
  const noSac = {
    isTrueSacrifice: false,
    isRookSacrifice: false,
    netSacrificed: 0,
    materialBefore: 0,
    materialAfter: 0,
    sacrificedPiece: null,
    sacrificedPieceName: null,
    sacrificedSquare: null
  };
  if (!move || move.promotion || !move.fenBefore || !move.fenAfter) {
    return noSac;
  }

  let chessBefore = null;
  let chessAfter = null;
  try {
    chessBefore = new Chess(move.fenBefore);
    chessAfter = new Chess(move.fenAfter);
  } catch {
    return noSac;
  }

  if (chessAfter.isCheckmate() || chessAfter.isDraw()) {
    return noSac;
  }

  const moverColor = move.color;
  const materialBefore = computeMaterialBalanceFromFen(move.fenBefore, moverColor);
  const capturedVal = move.captured ? PIECE_VALUES[move.captured] || 0 : 0;
  const bestReplyTo = bestReplyUci && bestReplyUci.length >= 4 ? bestReplyUci.slice(2, 4) : null;

  // Find all squares holding a friendly non-pawn piece (N, B, R, Q) that opponent can legally capture
  const oppCaps = chessAfter
    .moves({ verbose: true })
    .filter((m) => m.captured || (m.flags && m.flags.includes('e')));
  if (oppCaps.length === 0) return noSac;

  const candidateSquares = new Set();
  for (const cap of oppCaps) {
    const p = chessAfter.get(cap.to);
    if (p && p.color === moverColor && (PIECE_VALUES[p.type] || 0) >= 3) {
      candidateSquares.add(cap.to);
    }
  }
  if (candidateSquares.size === 0) return noSac;

  let chessPrevOppTurn = null;
  let bestNetSacrificed = 0;
  let sacrificedRook = false;
  let sacrificedPiece = null;
  let sacrificedSquare = null;

  for (const sq of candidateSquares) {
    const victimPiece = chessAfter.get(sq);
    if (!victimPiece) continue;

    const seeGain = computeSeeGainOnSquare(chessAfter, sq);
    const rawNetLoss = seeGain - capturedVal;
    if (rawNetLoss < 2) continue;

    // Guard A: Ensure the piece was actively sacrificed/offered on THIS turn
    // (moved onto sq, captured by engine best reply, or newly left en prise since mover's last turn)
    let activelyOffered = move.to === sq || bestReplyTo === sq;
    if (!activelyOffered) {
      const prevOppSnap = positions && idx >= 1 ? positions[idx - 1] : null;
      if (!prevOppSnap || !prevOppSnap.fen) {
        activelyOffered = true;
      } else {
        if (!chessPrevOppTurn) {
          try {
            chessPrevOppTurn = new Chess(prevOppSnap.fen);
          } catch {
            chessPrevOppTurn = null;
          }
        }
        const prevPiece = chessPrevOppTurn ? chessPrevOppTurn.get(sq) : null;
        if (!prevPiece || prevPiece.color !== moverColor || prevPiece.type !== victimPiece.type) {
          activelyOffered = true;
        } else {
          const prevSee = computeSeeGainOnSquare(chessPrevOppTurn, sq);
          activelyOffered = prevSee < 2;
        }
      }
    }
    if (!activelyOffered) continue;

    // Guard B: Exclude two-square equal piece trades or discovered-attack free-piece grabs
    // (e.g., leaving Ra1 to Rxa1 because move just created Qxh8 winning a Rook/Queen back)
    const sqCaps = oppCaps
      .filter((m) => m.to === sq)
      .sort(
        (a, b) => (LVA_ATTACKER_ORDER[a.piece] ?? 99) - (LVA_ATTACKER_ORDER[b.piece] ?? 99)
      );
    let maxNewlyCreatedPieceCounter = 0;

    if (sqCaps.length > 0) {
      const simOpp = new Chess(move.fenAfter);
      const capExec = simOpp.move({
        from: sqCaps[0].from,
        to: sqCaps[0].to,
        promotion: sqCaps[0].promotion || undefined
      });

      if (capExec && !simOpp.isCheckmate()) {
        const moverCounterCaps = simOpp
          .moves({ verbose: true })
          .filter(
            (m) =>
              m.to !== sq &&
              (m.captured || (m.flags && m.flags.includes('e'))) &&
              (PIECE_VALUES[m.captured || 'p'] || 0) >= 3
          );

        if (moverCounterCaps.length > 0) {
          if (!chessBefore) {
            try {
              chessBefore = new Chess(move.fenBefore);
            } catch {
              chessBefore = null;
            }
          }
          const checkedOther = new Set();
          for (const mc of moverCounterCaps) {
            if (checkedOther.has(mc.to)) continue;
            checkedOther.add(mc.to);
            const afterSee = computeSeeGainOnSquare(simOpp, mc.to);
            if (afterSee >= 3) {
              const beforeSee = chessBefore ? computeSeeGainOnSquare(chessBefore, mc.to) : 0;
              const newlyCreated = Math.max(0, afterSee - beforeSee);
              if (newlyCreated > maxNewlyCreatedPieceCounter) {
                maxNewlyCreatedPieceCounter = newlyCreated;
              }
            }
          }
        }
      }
    }

    const effectiveNetSac = rawNetLoss - maxNewlyCreatedPieceCounter;
    if (effectiveNetSac >= 2) {
      if (effectiveNetSac > bestNetSacrificed) {
        bestNetSacrificed = effectiveNetSac;
        sacrificedPiece = victimPiece.type;
        sacrificedSquare = sq;
      }
      if (victimPiece.type === 'r') {
        sacrificedRook = true;
      }
    }
  }

  if (bestNetSacrificed >= 2) {
    const materialAfter = materialBefore - bestNetSacrificed;
    if (materialAfter < materialBefore) {
      return {
        isTrueSacrifice: true,
        isRookSacrifice: sacrificedRook,
        netSacrificed: bestNetSacrificed,
        materialBefore,
        materialAfter,
        sacrificedPiece: sacrificedPiece || (sacrificedRook ? 'r' : null),
        sacrificedPieceName: SAC_PIECE_NAMES[sacrificedPiece || (sacrificedRook ? 'r' : '')] || 'Piece',
        sacrificedSquare
      };
    }
  }
  return noSac;
}

function convertUciToSan(fen, uci) {
  if (!fen || !uci || uci.length < 4) return uci || '';
  const normUci =
    (typeof normalizeStandardUciMove === 'function' ? normalizeStandardUciMove(fen, uci) : uci) ||
    uci;
  try {
    const temp = new Chess(fen);
    const move = temp.move({
      from: normUci.slice(0, 2),
      to: normUci.slice(2, 4),
      promotion: normUci.length > 4 ? normUci[4] : undefined
    });
    return move ? move.san : normUci;
  } catch {
    return normUci;
  }
}

/**
 * Converts a Stockfish UCI Principal Variation (`pv`) array into SAN notation via chess.js
 * along with a compact move-numbered display line (e.g. "14. Rxd7 Rxd7 15. Rd1").
 */
function convertPvToSan(fen, pvUciArray, maxMoves = 6) {
  if (!fen || !Array.isArray(pvUciArray) || pvUciArray.length === 0) {
    return { sanMoves: [], formattedLine: '' };
  }
  const sanMoves = [];
  const formattedTokens = [];
  try {
    const temp = new Chess(fen);
    const fenParts = fen.trim().split(/\s+/);
    let fullMoveNum = Math.max(1, parseInt(fenParts[5] || '1', 10) || 1);
    const limit = Math.min(pvUciArray.length, Math.max(1, maxMoves));

    for (let i = 0; i < limit; i++) {
      const rawUci = pvUciArray[i];
      if (!rawUci || rawUci.length < 4) break;
      const curFen = temp.fen();
      const normUci =
        (typeof normalizeStandardUciMove === 'function'
          ? normalizeStandardUciMove(curFen, rawUci)
          : rawUci) || rawUci;
      const turnBefore = temp.turn();
      const mv = temp.move({
        from: normUci.slice(0, 2),
        to: normUci.slice(2, 4),
        promotion: normUci.length > 4 ? normUci[4] : undefined
      });
      if (!mv) break;
      sanMoves.push(mv.san);
      if (turnBefore === 'w') {
        formattedTokens.push(`${fullMoveNum}. ${mv.san}`);
      } else {
        if (i === 0) {
          formattedTokens.push(`${fullMoveNum}... ${mv.san}`);
        } else {
          formattedTokens.push(mv.san);
        }
        fullMoveNum++;
      }
    }
  } catch {
    // Return partial PV converted so far
  }
  return {
    sanMoves,
    formattedLine: formattedTokens.join(' ')
  };
}

function computeCapturedAndMaterial(fen) {
  const startCounts = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const current = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 }
  };

  const placement = fen.split(' ')[0];
  for (const ch of placement) {
    const lower = ch.toLowerCase();
    if (current.w[lower] !== undefined) {
      const side = ch === lower ? 'b' : 'w';
      current[side][lower]++;
    }
  }

  // Pieces captured BY White = missing Black pieces (ordered high to low value)
  const order = ['q', 'r', 'b', 'n', 'p'];
  const capturedByWhite = [];
  const capturedByBlack = [];

  for (const type of order) {
    const missingBlack = Math.max(0, startCounts[type] - current.b[type]);
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(`b${type.toUpperCase()}`);

    const missingWhite = Math.max(0, startCounts[type] - current.w[type]);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(`w${type.toUpperCase()}`);
  }

  const scoreSide = (counts) =>
    Object.entries(counts).reduce((acc, [t, n]) => acc + (PIECE_VALUES[t] || 0) * n, 0);

  const whiteMat = scoreSide(current.w);
  const blackMat = scoreSide(current.b);

  return {
    w: { capturedPieces: capturedByWhite, diff: whiteMat - blackMat },
    b: { capturedPieces: capturedByBlack, diff: blackMat - whiteMat }
  };
}

/* ==========================================================================
   Application State
   ========================================================================== */

const state = {
  // User profile & theme preferences (persisted in localStorage)
  playerNickname: (localStorage.getItem(STORAGE_KEY_NICKNAME) || 'Player').slice(0, 18),
  themeId: localStorage.getItem(STORAGE_KEY_THEME) || 'amethyst',

  // Setup preferences
  setupMode: 'ai', // 'ai' | 'ranked' | 'p2p'
  setupSide: 'w', // 'w' | 'b' | 'random'
  setupSeconds: 600, // 0 = Unlimited
  setupIncrement: 0, // Fischer increment in seconds (e.g. 10 for 15+10)
  setupTimeLabel: 'Rapid 10+0',
  setupLevel: 4, // 1..10

  // Supabase Auth, Profile & Ranked ELO Matchmaking state
  authUser: null,
  authProfile: null,
  authVerified: false,
  authUnverifiedEmail: null,
  authModalMode: 'signin', // 'signin' | 'signup'
  authBusy: false,

  isRanked: false,
  rankedMatchId: null,
  rankedTimeCode: '10+0',
  rankedCategory: 'rapid', // 'bullet' | 'blitz' | 'rapid'
  rankedRange: '250', // '100' | '250' | '500' | 'any'
  rankedSearching: false,
  rankedSearchStartedAt: 0,
  rankedLobbyErrorMsg: '',
  rankedMissingSchema: false,
  rankedMyElo: 1000,
  rankedOpponentElo: 1000,
  rankedOpponentUsername: 'Opponent',
  rankedEloSummary: null, // null | { eloBefore, eloAfter, delta, formatted, category }

  // Top-15 Ranked Leaderboard state
  leaderboardCategory: 'rapid', // 'bullet' | 'blitz' | 'rapid'
  leaderboardRows: [],
  leaderboardLoading: false,
  leaderboardError: '',
  leaderboardLoadedOnce: false,

  // 1v1 Online Multiplayer ("Play with Friend") state
  p2pSetupSide: 'random', // 'w' | 'b' | 'random'
  p2pSetupSeconds: 600,
  p2pSetupIncrement: 0,
  p2pSetupTimeLabel: 'Rapid 10+0',
  isMultiplayer: false,
  p2pRole: null, // 'host' | 'guest' | null
  p2pRoomCode: null,
  p2pCreatingRoom: false,
  p2pHostingWaiting: false,
  p2pJoining: false,
  p2pConnected: false,
  p2pSessionActive: false,
  opponentNickname: 'Friend',
  p2pMatchSeconds: 600,
  p2pMatchIncrement: 0,
  p2pMatchTimeLabel: 'Rapid 10+0',
  p2pLobbyErrorMsg: '',
  drawOfferSent: false,
  drawOfferReceived: false,
  rematchOfferSent: false,
  rematchOfferReceived: false,
  p2pAlert: null, // null | { type: 'draw-offer' | 'rematch-offer' | 'disconnect' | 'info', text: string }

  // Active match configuration
  chess: new Chess(),
  playerColor: 'w',
  orientation: 'w', // 'w' (White bottom) | 'b' (Black bottom)
  difficultyLevel: 4,
  initialTimeMs: 600 * 1000,
  incrementMs: 0,
  unlimitedTime: false,
  clocksMs: { w: 600 * 1000, b: 600 * 1000 },
  matchActive: false,
  isSampleGame: false,
  gameOver: null, // null or { outcome, winner, title, subtitle, badge }

  // Timeline & Navigation
  positions: [], // Snapshot at each ply 0..N
  moveRecords: [], // Move metadata for ply 1..N
  viewPly: 0,

  // Board interaction & Multi-Premove Queue state
  selectedSquare: null,
  legalTargetsFromSelected: [], // verbose chess.js moves from selectedSquare
  premoveQueue: [], // Ordered array of { from, to, promotion, pieceType, pieceCode }
  virtualFen: '', // Simulated virtual FEN applying all queued premoves sequentially
  virtualPremoveState: null, // Cached virtual board map, FEN, highlighted squares & queue badges
  premoveSelectedSq: null,
  premoveTargets: [], // string[] of reachable pre-move target squares on the virtual board
  promotionPending: null, // { from, to }
  aiThinking: false,
  showLiveEval: false,
  liveEvalCache: { whiteCp: 20, whiteMate: null },

  // Drag-and-drop pointer state
  drag: {
    active: false,
    moved: false,
    ghostVisible: false,
    isPremoveDrag: false,
    pointerId: null,
    pointerType: 'mouse',
    originSq: null,
    pieceCode: null, // e.g. 'wN'
    wasAlreadySelected: false,
    startX: 0,
    startY: 0,
    hoverSq: null,
    boardRect: null,
    sqSize: 60
  },

  // Custom right-click tactical arrows drawn by user (cleared on left-click)
  customArrows: [], // Array of { from, to, color }
  rightDrag: {
    active: false,
    fromSq: null,
    toSq: null,
    boardRect: null
  },

  // UI tabs & Analysis state
  activeTab: 'setup', // 'setup' | 'play' | 'analysis'
  analysisRunning: false,
  analysisResult: null, // Output of engine.analyzeFullGame()

  // Tactical Puzzles (Daily Puzzle & 3-Minute Puzzle Rush) + Local Guest Fallback Stats
  isPuzzleMode: false,
  puzzle: {
    loaded: false,
    loading: false,
    list: [],
    subMode: 'daily', // 'daily' | 'rush'
    activePuzzle: null,
    isDailySlot: true,
    stepIndex: 0,
    awaitingSetupAnim: false,
    awaitingReplyAnim: false,
    solved: false,
    failed: false,
    failedOnThisPuzzle: false,
    hintSquare: null,
    feedback: null, // { type: 'success'|'error'|'hint', text: string }
    rushActive: false,
    rushScore: 0,
    rushStrikes: 0,
    rushRemainingMs: 180000,
    rushEndPerf: 0,
    rushCurrentTargetRating: 820,
    rushUsedIds: new Set(),
    rushHistory: [] // Array<{ id, rating, ok }>
  },
  localStats: loadLocalPuzzleAndStreakStats(),

  // Clickable Player Profile Modal (Own or Leaderboard Player) + 15-Game Match History
  profileView: {
    userId: null,
    profile: null,
    isOwn: true,
    history: [],
    loadingHistory: false
  },
  historyReviewMatchMeta: null, // Optional { whiteName, blackName } when reviewing a PGN from Match History

  // Ephemeral In-Game Quick Chat & Reactions (Supabase Realtime Broadcast / PeerJS — zero DB writes)
  chat: {
    open: false,
    unread: 0,
    messages: [], // Array<{ id, senderName, text, isMe, isQuick, ts }>
    toastPreview: ''
  }
};

function loadLocalPuzzleAndStreakStats() {
  const defaults = {
    puzzle_rating: 1000,
    puzzle_rush_best: 0,
    current_streak: 0,
    last_active_date: null,
    daily_completed_date: null,
    badges: []
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PUZZLE_LOCAL);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      puzzle_rating: Number.isFinite(Number(parsed.puzzle_rating))
        ? Math.max(400, Math.round(Number(parsed.puzzle_rating)))
        : 1000,
      puzzle_rush_best: Number.isFinite(Number(parsed.puzzle_rush_best))
        ? Math.max(0, Math.round(Number(parsed.puzzle_rush_best)))
        : 0,
      current_streak: Number.isFinite(Number(parsed.current_streak))
        ? Math.max(0, Math.round(Number(parsed.current_streak)))
        : 0,
      last_active_date: parsed.last_active_date ? String(parsed.last_active_date).slice(0, 10) : null,
      daily_completed_date: parsed.daily_completed_date
        ? String(parsed.daily_completed_date).slice(0, 10)
        : null,
      badges: Array.isArray(parsed.badges) ? Array.from(new Set(parsed.badges)) : []
    };
  } catch {
    return defaults;
  }
}

function saveLocalPuzzleAndStreakStats() {
  try {
    localStorage.setItem(STORAGE_KEY_PUZZLE_LOCAL, JSON.stringify(state.localStats));
  } catch {
    // Ignore storage quota errors
  }
}

function getEffectivePuzzleRating() {
  if (state.authVerified && state.authProfile) {
    return state.authProfile.puzzle_rating ?? 1000;
  }
  return state.localStats.puzzle_rating ?? 1000;
}

function getEffectiveRushBest() {
  if (state.authVerified && state.authProfile) {
    return Math.max(state.authProfile.puzzle_rush_best ?? 0, state.localStats.puzzle_rush_best ?? 0);
  }
  return state.localStats.puzzle_rush_best ?? 0;
}

function getEffectiveCurrentStreak() {
  if (state.authVerified && state.authProfile) {
    return state.authProfile.current_streak ?? 0;
  }
  return state.localStats.current_streak ?? 0;
}

function getEffectiveBadges() {
  const merged = new Set(state.localStats.badges || []);
  if (state.authVerified && state.authProfile && Array.isArray(state.authProfile.badges)) {
    for (const b of state.authProfile.badges) merged.add(b);
  }
  return Array.from(merged);
}

function isOnlineHumanMatch() {
  return Boolean(state.isMultiplayer || state.isRanked);
}

function getPlayerNickname() {
  if (state.isRanked && state.authProfile && state.authProfile.username) {
    return state.authProfile.username.slice(0, 18);
  }
  const clean = (state.playerNickname || '').trim();
  if (clean.length > 0 && clean !== 'Player') {
    return clean.slice(0, 18);
  }
  if (state.authVerified && state.authProfile && state.authProfile.username) {
    return state.authProfile.username.slice(0, 18);
  }
  return clean.length > 0 ? clean.slice(0, 18) : 'Player';
}

function getAvatarInitialsForName(rawName) {
  const name = (rawName || '').trim() || 'Player';
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function getPlayerAvatarInitials() {
  return getAvatarInitialsForName(getPlayerNickname());
}

function getOpponentNickname() {
  if (state.isRanked) {
    const cleanRanked = (state.rankedOpponentUsername || '').trim();
    return cleanRanked.length > 0 ? cleanRanked.slice(0, 18) : 'Opponent';
  }
  const clean = (state.opponentNickname || '').trim();
  return clean.length > 0 ? clean.slice(0, 18) : 'Friend';
}

function getOpponentDisplayName() {
  if (state.isRanked || state.isMultiplayer) {
    return getOpponentNickname();
  }
  return `Stockfish Lv. ${state.difficultyLevel}`;
}

/* ==========================================================================
   DOM References
   ========================================================================== */

const dom = {
  modeTabAi: document.getElementById('mode-tab-ai'),
  modeTabRanked: document.getElementById('mode-tab-ranked'),
  rankedLiveDot: document.getElementById('ranked-live-dot'),
  modeTabP2p: document.getElementById('mode-tab-p2p'),
  p2pLiveDot: document.getElementById('p2p-live-dot'),
  modeTabPuzzles: document.getElementById('mode-tab-puzzles'),
  puzzlesLiveDot: document.getElementById('puzzles-live-dot'),
  enginePill: document.getElementById('engine-status-pill'),
  engineText: document.getElementById('engine-status-text'),
  btnOpenAuth: document.getElementById('btn-open-auth'),
  btnOpenProfile: document.getElementById('btn-open-profile'),
  topbarProfileAvatar: document.getElementById('topbar-profile-avatar'),
  topbarProfileName: document.getElementById('topbar-profile-name'),
  topbarProfileStreak: document.getElementById('topbar-profile-streak'),
  topbarProfileElo: document.getElementById('topbar-profile-elo'),
  themeMenuWrap: document.getElementById('theme-menu-wrap'),
  btnTheme: document.getElementById('btn-board-theme'),
  topbarThemeLabel: document.getElementById('topbar-theme-label'),
  themePopover: document.getElementById('theme-popover'),
  btnFlip: document.getElementById('btn-flip'),
  btnMute: document.getElementById('btn-mute'),
  iconSoundOn: document.getElementById('icon-sound-on'),
  iconSoundOff: document.getElementById('icon-sound-off'),
  btnTopNewGame: document.getElementById('btn-top-new-game'),

  // Multiplayer live alert strip above board
  p2pAlertBar: document.getElementById('p2p-alert-bar'),
  p2pAlertText: document.getElementById('p2p-alert-text'),
  p2pAlertActions: document.getElementById('p2p-alert-actions'),
  btnP2pAlertAccept: document.getElementById('btn-p2p-alert-accept'),
  btnP2pAlertDecline: document.getElementById('btn-p2p-alert-decline'),

  // Eval bar
  evalContainer: document.getElementById('eval-bar-container'),
  evalBar: document.getElementById('eval-bar'),
  evalFillWhite: document.getElementById('eval-fill-white'),
  evalScoreTop: document.getElementById('eval-score-top'),
  evalScoreBottom: document.getElementById('eval-score-bottom'),

  // Player cards & clocks
  cardTop: document.getElementById('player-card-top'),
  avatarTop: document.getElementById('avatar-top'),
  nameTop: document.getElementById('name-top'),
  badgeTop: document.getElementById('badge-top'),
  thinkingTop: document.getElementById('thinking-top'),
  capturedTop: document.getElementById('captured-top'),
  clockTop: document.getElementById('clock-top'),

  cardBottom: document.getElementById('player-card-bottom'),
  avatarBottom: document.getElementById('avatar-bottom'),
  nameBottom: document.getElementById('name-bottom'),
  badgeBottom: document.getElementById('badge-bottom'),
  thinkingBottom: document.getElementById('thinking-bottom'),
  capturedBottom: document.getElementById('captured-bottom'),
  clockBottom: document.getElementById('clock-bottom'),

  // Live ECO Opening Explorer Banner
  openingExplorerBanner: document.getElementById('opening-explorer-banner'),
  openingEcoCode: document.getElementById('opening-eco-code'),
  openingEcoName: document.getElementById('opening-eco-name'),

  // Collapsible In-Game Quick Chat & Reactions
  quickChatWidget: document.getElementById('quick-chat-widget'),
  btnChatToggle: document.getElementById('btn-chat-toggle'),
  chatUnreadBadge: document.getElementById('chat-unread-badge'),
  chatToastPreview: document.getElementById('chat-toast-preview'),
  quickChatBody: document.getElementById('quick-chat-body'),
  chatMessagesList: document.getElementById('chat-messages-list'),
  quickReactionsRow: document.getElementById('quick-reactions-row'),
  chatInputForm: document.getElementById('chat-input-form'),
  chatTextInput: document.getElementById('chat-text-input'),
  btnChatSend: document.getElementById('btn-chat-send'),

  // Board & overlays
  boardFrame: document.getElementById('board-frame'),
  board: document.getElementById('chessboard'),
  arrowsSvg: document.getElementById('board-arrows'),
  dragGhost: document.getElementById('drag-ghost'),

  promotionModal: document.getElementById('promotion-modal'),
  promotionChoices: document.getElementById('promotion-choices'),
  btnCancelPromotion: document.getElementById('btn-cancel-promotion'),

  gameoverOverlay: document.getElementById('gameover-overlay'),
  btnCloseGameover: document.getElementById('btn-close-gameover'),
  gameoverBadge: document.getElementById('gameover-badge'),
  gameoverTitle: document.getElementById('gameover-title'),
  gameoverSubtitle: document.getElementById('gameover-subtitle'),
  gameoverEloPill: document.getElementById('gameover-elo-pill'),
  btnGameoverAnalyze: document.getElementById('btn-gameover-analyze'),
  btnGameoverRematch: document.getElementById('btn-gameover-rematch'),
  btnGameoverNew: document.getElementById('btn-gameover-new'),

  // Tabs
  tabBtnSetup: document.getElementById('tab-btn-setup'),
  tabBtnPlay: document.getElementById('tab-btn-play'),
  tabBtnAnalysis: document.getElementById('tab-btn-analysis'),
  panelSetup: document.getElementById('panel-setup'),
  panelPlay: document.getElementById('panel-play'),
  panelAnalysis: document.getElementById('panel-analysis'),

  // Setup controls (AI + Ranked ELO + 1v1 Friend)
  guestNicknameGroup: document.getElementById('guest-nickname-group'),
  nicknameInput: document.getElementById('nickname-input'),
  setupAiControls: document.getElementById('setup-ai-controls'),
  setupAiFooter: document.getElementById('setup-ai-footer'),
  sideSelector: document.getElementById('side-selector'),
  timeSelector: document.getElementById('time-selector'),
  levelGrid: document.getElementById('level-grid'),
  selectedEloPill: document.getElementById('selected-elo-pill'),
  levelDetailTitle: document.getElementById('level-detail-title'),
  levelDetailElo: document.getElementById('level-detail-elo'),
  levelDetailDesc: document.getElementById('level-detail-desc'),

  // Ranked ELO Matchmaking & Top-15 Leaderboard controls
  setupRankedControls: document.getElementById('setup-ranked-controls'),
  rankedLobbyError: document.getElementById('ranked-lobby-error'),
  rankedSchemaHint: document.getElementById('ranked-schema-hint'),
  btnCopySqlSchema: document.getElementById('btn-copy-sql-schema'),
  rankedAuthGateCard: document.getElementById('ranked-auth-gate-card'),
  btnRankedOpenAuth: document.getElementById('btn-ranked-open-auth'),
  rankedVerifiedLobby: document.getElementById('ranked-verified-lobby'),
  rankedSummaryCatLabel: document.getElementById('ranked-summary-cat-label'),
  rankedCurrentElo: document.getElementById('ranked-current-elo'),
  rankedSummaryUsername: document.getElementById('ranked-summary-username'),
  rankedSummaryWld: document.getElementById('ranked-summary-wld'),
  rankedSearchingCard: document.getElementById('ranked-searching-card'),
  rankedSearchStatusText: document.getElementById('ranked-search-status-text'),
  rankedSearchTimer: document.getElementById('ranked-search-timer'),
  rankedSearchMeta: document.getElementById('ranked-search-meta'),
  btnCancelRankedQueue: document.getElementById('btn-cancel-ranked-queue'),
  rankedConfigurationCard: document.getElementById('ranked-configuration-card'),
  rankedTimeSelector: document.getElementById('ranked-time-selector'),
  rankedRangeSelector: document.getElementById('ranked-range-selector'),
  btnFindRankedMatch: document.getElementById('btn-find-ranked-match'),
  leaderboardCatBadge: document.getElementById('leaderboard-cat-badge'),
  btnRefreshLeaderboard: document.getElementById('btn-refresh-leaderboard'),
  leaderboardCatTabs: document.getElementById('leaderboard-cat-tabs'),
  leaderboardStatus: document.getElementById('leaderboard-status'),
  leaderboardList: document.getElementById('leaderboard-list'),
  setupP2pControls: document.getElementById('setup-p2p-controls'),
  p2pLobbyError: document.getElementById('p2p-lobby-error'),
  p2pActiveRoomCard: document.getElementById('p2p-active-room-card'),
  p2pRoomStatusPill: document.getElementById('p2p-room-status-pill'),
  p2pRoomStatusText: document.getElementById('p2p-room-status-text'),
  p2pRoomCodeDisplay: document.getElementById('p2p-room-code-display'),
  btnCopyRoomCode: document.getElementById('btn-copy-room-code'),
  copyCodeBtnText: document.getElementById('copy-code-btn-text'),
  p2pRoomMeta: document.getElementById('p2p-room-meta'),
  btnLeaveRoom: document.getElementById('btn-leave-room'),
  p2pCreateCard: document.getElementById('p2p-create-card'),
  p2pSideSelector: document.getElementById('p2p-side-selector'),
  p2pTimeSelector: document.getElementById('p2p-time-selector'),
  btnCreateRoom: document.getElementById('btn-create-room'),
  p2pOrDivider: document.getElementById('p2p-or-divider'),
  p2pJoinCard: document.getElementById('p2p-join-card'),
  p2pJoinCodeInput: document.getElementById('p2p-join-code-input'),
  btnJoinRoom: document.getElementById('btn-join-room'),

  // Tactical Puzzles controls (Daily Puzzle & 3-Minute Puzzle Rush)
  setupPuzzlesControls: document.getElementById('setup-puzzles-controls'),
  puzzleSubtabDaily: document.getElementById('puzzle-subtab-daily'),
  puzzleSubtabRush: document.getElementById('puzzle-subtab-rush'),
  puzzleUserRating: document.getElementById('puzzle-user-rating'),
  puzzleRushBest: document.getElementById('puzzle-rush-best'),
  puzzleUserStreak: document.getElementById('puzzle-user-streak'),
  puzzleDailyCard: document.getElementById('puzzle-daily-card'),
  puzzleDailyTitle: document.getElementById('puzzle-daily-title'),
  puzzleDailyRatingPill: document.getElementById('puzzle-daily-rating-pill'),
  puzzleDailyTurnBadge: document.getElementById('puzzle-daily-turn-badge'),
  puzzleDailyDate: document.getElementById('puzzle-daily-date'),
  puzzleDailyThemes: document.getElementById('puzzle-daily-themes'),
  puzzleDailyFeedback: document.getElementById('puzzle-daily-feedback'),
  btnPuzzleHint: document.getElementById('btn-puzzle-hint'),
  btnPuzzleSolution: document.getElementById('btn-puzzle-solution'),
  btnPuzzleRetry: document.getElementById('btn-puzzle-retry'),
  btnPuzzleNextRandom: document.getElementById('btn-puzzle-next-random'),
  puzzleRushCard: document.getElementById('puzzle-rush-card'),
  rushTimerDisplay: document.getElementById('rush-timer-display'),
  rushScoreDisplay: document.getElementById('rush-score-display'),
  rushLivesDisplay: document.getElementById('rush-lives-display'),
  rushTurnBadge: document.getElementById('rush-turn-badge'),
  rushCurrentRating: document.getElementById('rush-current-rating'),
  rushFeedback: document.getElementById('rush-feedback'),
  rushHistoryStrip: document.getElementById('rush-history-strip'),
  btnRushStart: document.getElementById('btn-rush-start'),
  btnRushStop: document.getElementById('btn-rush-stop'),

  selectedThemePill: document.getElementById('selected-theme-pill'),
  setupThemeGrid: document.getElementById('setup-theme-grid'),
  btnStartGame: document.getElementById('btn-start-game'),
  btnLoadSample: document.getElementById('btn-load-sample'),

  // Live Match controls
  liveTurnBadge: document.getElementById('live-turn-badge'),
  chkLiveEval: document.getElementById('chk-live-eval'),
  liveOpeningLabel: document.getElementById('live-opening-label'),
  premoveBanner: document.getElementById('premove-banner'),
  premoveBannerText: document.getElementById('premove-banner-text'),
  btnCancelPremove: document.getElementById('btn-cancel-premove'),
  rewindBanner: document.getElementById('history-rewind-banner'),
  btnJumpLatest: document.getElementById('btn-jump-latest'),
  liveEmptyState: document.getElementById('live-empty-state'),
  liveMovesList: document.getElementById('live-moves-list'),
  liveMovesContainer: document.getElementById('live-moves-container'),
  btnLiveFirst: document.getElementById('btn-live-first'),
  btnLivePrev: document.getElementById('btn-live-prev'),
  btnLiveNext: document.getElementById('btn-live-next'),
  btnLiveLast: document.getElementById('btn-live-last'),
  btnAnalyzeLive: document.getElementById('btn-analyze-live'),
  btnOfferDraw: document.getElementById('btn-offer-draw'),
  btnLiveRematch: document.getElementById('btn-live-rematch'),
  btnResign: document.getElementById('btn-resign'),

  // Analysis / Game Review controls
  analysisEmptyState: document.getElementById('analysis-empty-state'),
  btnEmptySample: document.getElementById('btn-empty-sample'),
  analysisContent: document.getElementById('analysis-content'),
  analysisProgressCard: document.getElementById('analysis-progress-card'),
  analysisProgressText: document.getElementById('analysis-progress-text'),
  analysisProgressPct: document.getElementById('analysis-progress-pct'),
  analysisProgressFill: document.getElementById('analysis-progress-fill'),
  accWhiteLabel: document.getElementById('acc-white-label'),
  accBlackLabel: document.getElementById('acc-black-label'),
  accWhiteVal: document.getElementById('acc-white-val'),
  accBlackVal: document.getElementById('acc-black-val'),
  reviewOpeningName: document.getElementById('review-opening-name'),
  graphEvalReadout: document.getElementById('graph-eval-readout'),
  advantageGraphBox: document.getElementById('advantage-graph-box'),
  advantageSvg: document.getElementById('advantage-svg'),
  coachCard: document.getElementById('coach-card'),
  coachAvatarImg: document.getElementById('coach-avatar-img'),
  coachAvatarFallback: document.getElementById('coach-avatar-fallback'),
  coachBadge: document.getElementById('coach-badge'),
  coachTitle: document.getElementById('coach-title'),
  coachEvalTag: document.getElementById('coach-eval-tag'),
  coachDetail: document.getElementById('coach-detail'),
  coachSubhint: document.getElementById('coach-subhint'),
  clsBreakdown: document.getElementById('cls-breakdown'),
  analysisMovesContainer: document.getElementById('analysis-moves-container'),
  analysisMovesList: document.getElementById('analysis-moves-list'),
  btnRevFirst: document.getElementById('btn-rev-first'),
  btnRevPrev: document.getElementById('btn-rev-prev'),
  btnRevNext: document.getElementById('btn-rev-next'),
  btnRevLast: document.getElementById('btn-rev-last'),
  btnNextKey: document.getElementById('btn-next-key'),

  // Supabase Auth Modal & Profile Modal
  authModal: document.getElementById('auth-modal'),
  btnCloseAuthModal: document.getElementById('btn-close-auth-modal'),
  authFormView: document.getElementById('auth-form-view'),
  authTabSignin: document.getElementById('auth-tab-signin'),
  authTabSignup: document.getElementById('auth-tab-signup'),
  authFeedbackBanner: document.getElementById('auth-feedback-banner'),
  authForm: document.getElementById('auth-form'),
  authUsernameGroup: document.getElementById('auth-username-group'),
  authUsernameInput: document.getElementById('auth-username-input'),
  authEmailInput: document.getElementById('auth-email-input'),
  authPasswordInput: document.getElementById('auth-password-input'),
  btnAuthSubmit: document.getElementById('btn-auth-submit'),
  authVerifyView: document.getElementById('auth-verify-view'),
  authVerifyEmailLabel: document.getElementById('auth-verify-email-label'),
  authVerifyFeedback: document.getElementById('auth-verify-feedback'),
  btnResendVerification: document.getElementById('btn-resend-verification'),
  btnBackToSignin: document.getElementById('btn-back-to-signin'),

  profileModal: document.getElementById('profile-modal'),
  btnCloseProfileModal: document.getElementById('btn-close-profile-modal'),
  profileModalAvatar: document.getElementById('profile-modal-avatar'),
  profileModalUsername: document.getElementById('profile-modal-username'),
  profileModalStreak: document.getElementById('profile-modal-streak'),
  profileModalEmail: document.getElementById('profile-modal-email'),
  profileEloBullet: document.getElementById('profile-elo-bullet'),
  profileEloBlitz: document.getElementById('profile-elo-blitz'),
  profileEloRapid: document.getElementById('profile-elo-rapid'),
  profileStatWins: document.getElementById('profile-stat-wins'),
  profileStatLosses: document.getElementById('profile-stat-losses'),
  profileStatDraws: document.getElementById('profile-stat-draws'),
  profileStatWinrate: document.getElementById('profile-stat-winrate'),
  profilePuzzleRating: document.getElementById('profile-puzzle-rating'),
  profileRushBest: document.getElementById('profile-rush-best'),
  profileBadgesCount: document.getElementById('profile-badges-count'),
  profileBadgesGrid: document.getElementById('profile-badges-grid'),
  profileEloChartMeta: document.getElementById('profile-elo-chart-meta'),
  profileEloChartSvg: document.getElementById('profile-elo-chart-svg'),
  profileEloChartEmpty: document.getElementById('profile-elo-chart-empty'),
  profileHistoryCount: document.getElementById('profile-history-count'),
  profileHistoryStatus: document.getElementById('profile-history-status'),
  profileMatchHistoryList: document.getElementById('profile-match-history-list'),
  btnRefreshProfile: document.getElementById('btn-refresh-profile'),
  btnSignOut: document.getElementById('btn-sign-out')
};

/* ==========================================================================
   Engine Instance & Clock Loop
   ========================================================================== */

const engine = new StockfishEngine({
  onStatusChange({ state: st, message }) {
    dom.enginePill.classList.remove('status-loading', 'status-ready', 'status-error');
    dom.enginePill.classList.add(`status-${st}`);
    dom.engineText.textContent = message;
  }
});

let clockTimerId = null;
let lastClockTickPerf = 0;
let matchGeneration = 0; // Incremented on new game to discard stale async engine replies

function startClockLoop() {
  stopClockLoop();
  if (state.unlimitedTime) return;
  lastClockTickPerf = performance.now();
  clockTimerId = setInterval(() => {
    const now = performance.now();
    const dt = now - lastClockTickPerf;
    lastClockTickPerf = now;

    if (!state.matchActive || state.gameOver || state.unlimitedTime) return;

    const activeTurn = state.chess.turn();
    state.clocksMs[activeTurn] = Math.max(0, state.clocksMs[activeTurn] - dt);
    renderClocks();

    if (state.clocksMs[activeTurn] <= 0) {
      handleFlagTimeout(activeTurn);
    }
  }, 80);
}

function stopClockLoop() {
  if (clockTimerId !== null) {
    clearInterval(clockTimerId);
    clockTimerId = null;
  }
}

function formatClockMs(ms, unlimited = false) {
  if (unlimited) return '∞';
  const clamped = Math.max(0, ms);
  const totalTenths = Math.floor(clamped / 100);
  const totalSec = Math.floor(totalTenths / 10);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const tenths = totalTenths % 10;

  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (clamped < 20000 && mins === 0) {
    return `${mm}:${ss}.${tenths}`;
  }
  return `${mm}:${ss}`;
}

/* ==========================================================================
   1v1 WebRTC P2P Multiplayer Controller (PeerJS 4-Character Room Codes)
   ========================================================================== */

let copyCodeFeedbackTimerId = null;
let p2pInfoAlertTimerId = null;

function clearP2PInfoAlertTimer() {
  if (p2pInfoAlertTimerId !== null) {
    clearTimeout(p2pInfoAlertTimerId);
    p2pInfoAlertTimerId = null;
  }
}

function showTemporaryP2PInfoAlert(text, durationMs = 3500) {
  clearP2PInfoAlertTimer();
  state.p2pAlert = { type: 'info', text };
  renderP2PAlertBar();
  p2pInfoAlertTimerId = setTimeout(() => {
    p2pInfoAlertTimerId = null;
    if (state.p2pAlert && state.p2pAlert.type === 'info') {
      state.p2pAlert = null;
      renderP2PAlertBar();
    }
  }, durationMs);
}

const multiplayer = new P2PMultiplayerManager({
  onRoomCreated({ roomCode }) {
    state.p2pCreatingRoom = false;
    state.p2pHostingWaiting = true;
    state.p2pConnected = false;
    state.p2pSessionActive = false;
    state.p2pRole = 'host';
    state.p2pRoomCode = roomCode;
    state.p2pLobbyErrorMsg = '';
    if (dom.copyCodeBtnText) {
      dom.copyCodeBtnText.textContent = 'Copy Code';
    }

    const previewColor = state.p2pSetupSide === 'b' ? 'b' : 'w';
    resetBoardState({
      playerColor: previewColor,
      level: state.setupLevel,
      seconds: state.p2pMatchSeconds,
      increment: state.p2pMatchIncrement,
      startActive: false,
      isMultiplayer: true
    });
    renderAll();
  },

  onChannelOpen({ roomCode }) {
    if (roomCode) {
      state.p2pRoomCode = roomCode;
    }
    multiplayer.send({
      type: 'HELLO',
      nickname: getPlayerNickname()
    });
  },

  onMessage(pkt) {
    handleMultiplayerPacket(pkt);
  },

  onPeerDisconnected() {
    handleRemotePeerDisconnected();
  },

  onError({ message }) {
    state.p2pCreatingRoom = false;
    state.p2pJoining = false;
    state.p2pHostingWaiting = false;
    state.p2pConnected = false;
    state.p2pSessionActive = false;
    state.p2pLobbyErrorMsg =
      message || 'Room not found or full — check the 4-character code.';
    renderAll();
  }
});

function teardownP2PSession({ notifyPeer = true } = {}) {
  clearP2PInfoAlertTimer();
  if (notifyPeer && state.p2pConnected) {
    multiplayer.send({ type: 'LEAVE' });
  }
  multiplayer.disconnect({ silent: true });

  state.p2pConnected = false;
  state.p2pHostingWaiting = false;
  state.p2pCreatingRoom = false;
  state.p2pJoining = false;
  state.p2pSessionActive = false;
  state.p2pRole = null;
  state.p2pRoomCode = null;
  state.p2pLobbyErrorMsg = '';
  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  state.rematchOfferSent = false;
  state.rematchOfferReceived = false;
  state.p2pAlert = null;
}

function switchSetupMode(mode, { openSetupTab = false } = {}) {
  const nextMode =
    mode === 'p2p'
      ? 'p2p'
      : mode === 'ranked'
        ? 'ranked'
        : mode === 'puzzles'
          ? 'puzzles'
          : 'ai';
  const wasPuzzles = state.setupMode === 'puzzles' || state.isPuzzleMode;
  state.setupMode = nextMode;
  state.p2pLobbyErrorMsg = '';
  state.rankedLobbyErrorMsg = '';

  if (nextMode !== 'puzzles' && wasPuzzles) {
    exitPuzzleMode({ restoreDefaultBoard: !state.matchActive });
  }

  if (nextMode === 'ranked' && !state.leaderboardLoadedOnce && !state.leaderboardLoading) {
    refreshLeaderboard();
  }

  if (nextMode === 'puzzles') {
    enterPuzzleMode(state.puzzle.subMode || 'daily');
  }

  if (openSetupTab && state.activeTab !== 'setup') {
    switchTab('setup');
    return;
  }

  // Update idle preview clocks & player card when no match has started yet
  if (!state.matchActive && state.moveRecords.length === 0 && !state.isSampleGame) {
    if (nextMode === 'ai' && !state.p2pHostingWaiting && !state.p2pConnected && !state.rankedSearching) {
      state.isMultiplayer = false;
      state.isRanked = false;
      const side = state.setupSide === 'b' ? 'b' : 'w';
      state.playerColor = side;
      state.orientation = side;
      state.unlimitedTime = state.setupSeconds <= 0;
      state.initialTimeMs = state.setupSeconds * 1000;
      state.incrementMs = state.setupSeconds > 0 ? state.setupIncrement * 1000 : 0;
      state.clocksMs = { w: state.setupSeconds * 1000, b: state.setupSeconds * 1000 };
    } else if (nextMode === 'ranked' && !state.isRanked) {
      const tc = getRankedTimeControl(state.rankedTimeCode);
      state.playerColor = 'w';
      state.orientation = 'w';
      state.unlimitedTime = false;
      state.initialTimeMs = tc.seconds * 1000;
      state.incrementMs = tc.increment * 1000;
      state.clocksMs = { w: tc.seconds * 1000, b: tc.seconds * 1000 };
    } else if (nextMode === 'p2p' && !state.p2pConnected) {
      const side = state.p2pSetupSide === 'b' ? 'b' : 'w';
      state.playerColor = side;
      state.orientation = side;
      state.unlimitedTime = state.p2pSetupSeconds <= 0;
      state.initialTimeMs = state.p2pSetupSeconds * 1000;
      state.incrementMs = state.p2pSetupSeconds > 0 ? state.p2pSetupIncrement * 1000 : 0;
      state.clocksMs = { w: state.p2pSetupSeconds * 1000, b: state.p2pSetupSeconds * 1000 };
    }
  }

  renderAll();
}

async function handleCreateRoom() {
  if (state.p2pCreatingRoom || state.p2pJoining) return;
  audio.ensureContext();
  if (state.p2pConnected) {
    multiplayer.send({ type: 'LEAVE' });
  }
  clearP2PInfoAlertTimer();

  state.p2pLobbyErrorMsg = '';
  state.p2pAlert = null;
  state.p2pCreatingRoom = true;
  state.p2pJoining = false;
  state.p2pHostingWaiting = false;
  state.p2pConnected = false;
  state.p2pSessionActive = false;
  state.p2pRole = 'host';
  state.p2pRoomCode = null;

  state.p2pMatchSeconds = state.p2pSetupSeconds;
  state.p2pMatchIncrement = state.p2pSetupIncrement;
  state.p2pMatchTimeLabel = state.p2pSetupTimeLabel;

  renderAll();
  await multiplayer.createRoom();
}

async function handleCopyRoomCode() {
  const code = state.p2pRoomCode;
  if (!code) return;

  let copied = false;
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(code);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (!copied && typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (dom.copyCodeBtnText) {
    dom.copyCodeBtnText.textContent = copied ? 'Copied!' : code;
    if (copyCodeFeedbackTimerId !== null) {
      clearTimeout(copyCodeFeedbackTimerId);
    }
    copyCodeFeedbackTimerId = setTimeout(() => {
      copyCodeFeedbackTimerId = null;
      if (dom.copyCodeBtnText) {
        dom.copyCodeBtnText.textContent = 'Copy Code';
      }
    }, 1800);
  }
}

async function handleJoinRoom() {
  if (state.p2pJoining || state.p2pCreatingRoom) return;
  audio.ensureContext();

  const code = normalizeRoomCode(dom.p2pJoinCodeInput.value);
  dom.p2pJoinCodeInput.value = code;
  if (code.length !== 4) {
    state.p2pLobbyErrorMsg = 'Please enter a valid 4-character room code.';
    renderP2PLobby();
    return;
  }

  if (state.p2pConnected) {
    multiplayer.send({ type: 'LEAVE' });
  }
  clearP2PInfoAlertTimer();

  state.p2pLobbyErrorMsg = '';
  state.p2pAlert = null;
  state.p2pJoining = true;
  state.p2pCreatingRoom = false;
  state.p2pHostingWaiting = false;
  state.p2pConnected = false;
  state.p2pSessionActive = false;
  state.p2pRole = 'guest';
  state.p2pRoomCode = code;

  renderAll();
  await multiplayer.joinRoom(code);
}

function handleLeaveP2PRoom() {
  const wasInLiveMatch = state.isMultiplayer && state.matchActive && !state.gameOver;
  teardownP2PSession({ notifyPeer: true });

  if (wasInLiveMatch) {
    state.matchActive = false;
    if (state.drag && state.drag.active) {
      releaseActiveDragState();
    }
    clearPremove(false);
    stopClockLoop();
    state.gameOver = {
      outcome: 'loss',
      winner: state.playerColor === 'w' ? 'b' : 'w',
      badge: 'LEFT ROOM',
      title: 'Left Multiplayer Room',
      subtitle: 'You left the 1v1 online room'
    };
  } else if (!state.matchActive && state.moveRecords.length === 0) {
    state.isMultiplayer = false;
  }

  renderAll();
  syncGameOverModalButtons();
}

function startMultiplayerMatch({ myColor, seconds, increment, timeLabel }) {
  clearP2PInfoAlertTimer();
  state.isMultiplayer = true;
  state.p2pConnected = true;
  state.p2pHostingWaiting = false;
  state.p2pCreatingRoom = false;
  state.p2pJoining = false;
  state.p2pSessionActive = true;
  state.p2pLobbyErrorMsg = '';

  state.p2pMatchSeconds = seconds;
  state.p2pMatchIncrement = increment;
  state.p2pMatchTimeLabel = timeLabel || '1v1 Match';

  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  state.rematchOfferSent = false;
  state.rematchOfferReceived = false;
  state.p2pAlert = null;

  resetBoardState({
    playerColor: myColor,
    level: state.setupLevel,
    seconds,
    increment,
    startActive: true,
    isMultiplayer: true
  });

  switchTab('play');
  audio.playGameStart();

  if (!state.unlimitedTime) {
    startClockLoop();
  }

  renderAll();
}

function executeMultiplayerRematch() {
  const swappedColor = state.playerColor === 'w' ? 'b' : 'w';
  startMultiplayerMatch({
    myColor: swappedColor,
    seconds: state.p2pMatchSeconds,
    increment: state.p2pMatchIncrement,
    timeLabel: state.p2pMatchTimeLabel
  });
}

function concludeDrawByAgreement({ isRemote = false } = {}) {
  clearP2PInfoAlertTimer();
  state.matchActive = false;
  state.aiThinking = false;
  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  if (state.p2pAlert && state.p2pAlert.type === 'draw-offer') {
    state.p2pAlert = null;
  }
  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  state.gameOver = {
    outcome: 'draw',
    winner: null,
    badge: 'DRAW AGREED',
    title: 'Draw by Agreement',
    subtitle: `${getPlayerNickname()} & ${getOpponentNickname()} agreed to a draw`
  };
  audio.playGameOver('draw');
  renderAll();
  showGameOverModal();

  if (state.isRanked) {
    applyRankedGameOverElo('draw', 'draw_agreement', { isRemoteTrigger: isRemote });
  }
}

function handleOfferDrawClick() {
  const canDrawP2p = state.isMultiplayer && state.p2pConnected;
  const canDrawRanked = state.isRanked && Boolean(state.rankedMatchId);
  if ((!canDrawP2p && !canDrawRanked) || !state.matchActive || state.gameOver) {
    return;
  }
  if (state.drawOfferReceived) {
    respondToDrawOffer(true);
    return;
  }
  if (state.drawOfferSent) return;

  state.drawOfferSent = true;
  if (state.isRanked) {
    ranked.publishDrawState(state.playerColor);
  } else {
    multiplayer.send({ type: 'DRAW_OFFER' });
  }
  renderAll();
}

function respondToDrawOffer(accepted) {
  if ((!state.isMultiplayer && !state.isRanked) || !state.drawOfferReceived) return;
  state.drawOfferReceived = false;
  if (state.p2pAlert && state.p2pAlert.type === 'draw-offer') {
    state.p2pAlert = null;
  }

  if (accepted) {
    if (state.isRanked) {
      concludeDrawByAgreement({ isRemote: false });
    } else {
      multiplayer.send({ type: 'DRAW_ACCEPT' });
      concludeDrawByAgreement({ isRemote: false });
    }
  } else {
    if (state.isRanked) {
      const oppColor = state.playerColor === 'w' ? 'b' : 'w';
      ranked.publishDrawState(`declined_${oppColor}`);
    } else {
      multiplayer.send({ type: 'DRAW_DECLINE' });
    }
    renderAll();
  }
}

function handleRematchClick() {
  const canP2pRematch = Boolean(state.isMultiplayer && state.p2pConnected && state.gameOver);
  const canRankedRematch = Boolean(state.isRanked && state.rankedMatchId && state.gameOver && ranked);
  if (!canP2pRematch && !canRankedRematch) return;

  if (state.rematchOfferReceived) {
    respondToRematchOffer(true);
    return;
  }
  if (state.rematchOfferSent) return;

  state.rematchOfferSent = true;
  if (canRankedRematch) {
    ranked.sendRematchOffer();
  } else {
    multiplayer.send({ type: 'REMATCH_OFFER' });
  }
  renderAll();
  syncGameOverModalButtons();
}

async function respondToRematchOffer(accepted) {
  if (!isOnlineHumanMatch() || !state.rematchOfferReceived) return;
  state.rematchOfferReceived = false;
  if (state.p2pAlert && state.p2pAlert.type === 'rematch-offer') {
    state.p2pAlert = null;
  }

  if (state.isRanked && ranked) {
    if (accepted) {
      try {
        showTemporaryP2PInfoAlert('Starting rematch with swapped colors...');
        await ranked.acceptRematchAndCreateMatch();
      } catch (err) {
        showTemporaryP2PInfoAlert(err?.message || 'Could not start ranked rematch.');
        renderAll();
        syncGameOverModalButtons();
      }
    } else {
      ranked.declineRematchOffer();
      renderAll();
      syncGameOverModalButtons();
    }
    return;
  }

  if (accepted) {
    multiplayer.send({ type: 'REMATCH_ACCEPT' });
    executeMultiplayerRematch();
  } else {
    multiplayer.send({ type: 'REMATCH_DECLINE' });
    renderAll();
    syncGameOverModalButtons();
  }
}

function handleP2PAlertAction(accepted) {
  if (!state.p2pAlert) return;
  if (state.p2pAlert.type === 'draw-offer') {
    respondToDrawOffer(accepted);
  } else if (state.p2pAlert.type === 'rematch-offer') {
    respondToRematchOffer(accepted);
  } else {
    clearP2PInfoAlertTimer();
    state.p2pAlert = null;
    renderP2PAlertBar();
  }
}

function handleRemotePeerDisconnected() {
  if (!state.p2pConnected && !state.p2pSessionActive) return;
  clearP2PInfoAlertTimer();

  const oppName = getOpponentNickname();
  state.p2pConnected = false;
  state.p2pHostingWaiting = false;
  state.p2pCreatingRoom = false;
  state.p2pJoining = false;
  state.p2pSessionActive = false;
  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  state.rematchOfferSent = false;
  state.rematchOfferReceived = false;
  state.p2pAlert = {
    type: 'disconnect',
    text: `Opponent disconnected (${oppName} left the room)`
  };

  if (state.isMultiplayer && state.matchActive && !state.gameOver) {
    state.matchActive = false;
    state.aiThinking = false;
    if (state.drag && state.drag.active) {
      releaseActiveDragState();
    }
    clearPremove(false);
    stopClockLoop();

    const nick = getPlayerNickname();
    const winLabel = state.playerColor === 'w' ? 'White' : 'Black';
    state.gameOver = {
      outcome: 'win',
      winner: state.playerColor,
      badge: 'DISCONNECTED',
      title: 'Opponent Disconnected',
      subtitle: `${oppName} disconnected — ${nick} (${winLabel}) wins`
    };
    audio.playGameOver('win');
    renderAll();
    showGameOverModal();
    return;
  }

  renderAll();
  syncGameOverModalButtons();
}

function handleMultiplayerPacket(pkt) {
  if (!pkt || typeof pkt !== 'object') return;

  switch (pkt.type) {
    case 'HELLO': {
      if (typeof pkt.nickname === 'string' && pkt.nickname.trim()) {
        state.opponentNickname = pkt.nickname.trim().slice(0, 18);
      }
      if (state.p2pRole === 'host' && !state.p2pSessionActive) {
        const hostColor =
          state.p2pSetupSide === 'random'
            ? Math.random() < 0.5
              ? 'w'
              : 'b'
            : state.p2pSetupSide;
        const guestColor = hostColor === 'w' ? 'b' : 'w';

        multiplayer.send({
          type: 'HELLO',
          nickname: getPlayerNickname()
        });
        multiplayer.send({
          type: 'MATCH_START',
          hostColor,
          guestColor,
          hostNickname: getPlayerNickname(),
          seconds: state.p2pMatchSeconds,
          increment: state.p2pMatchIncrement,
          timeLabel: state.p2pMatchTimeLabel
        });

        startMultiplayerMatch({
          myColor: hostColor,
          seconds: state.p2pMatchSeconds,
          increment: state.p2pMatchIncrement,
          timeLabel: state.p2pMatchTimeLabel
        });
      } else {
        renderPlayerCards();
        renderP2PLobby();
        if (state.activeTab === 'analysis') {
          renderAnalysisPanel();
        }
      }
      break;
    }

    case 'MATCH_START': {
      if (typeof pkt.hostNickname === 'string' && pkt.hostNickname.trim()) {
        state.opponentNickname = pkt.hostNickname.trim().slice(0, 18);
      }
      const myColor = pkt.guestColor === 'w' ? 'w' : 'b';
      const seconds = typeof pkt.seconds === 'number' ? pkt.seconds : 600;
      const increment = typeof pkt.increment === 'number' ? pkt.increment : 0;
      const timeLabel = pkt.timeLabel || '1v1 Match';
      startMultiplayerMatch({ myColor, seconds, increment, timeLabel });
      break;
    }

    case 'MOVE': {
      if (!state.isMultiplayer || !state.matchActive || state.gameOver) return;
      if (state.chess.turn() === state.playerColor) return;
      commitMove({
        from: pkt.from,
        to: pkt.to,
        promotion: pkt.promotion || undefined,
        isRemote: true,
        syncClocks: {
          w: pkt.whiteTimeMs,
          b: pkt.blackTimeMs
        }
      });
      break;
    }

    case 'TIMEOUT': {
      if (!state.isMultiplayer || !state.matchActive || state.gameOver) return;
      const flaggedColor = pkt.flaggedColor === 'w' ? 'w' : 'b';
      handleFlagTimeout(flaggedColor, { isRemote: true });
      break;
    }

    case 'RESIGN': {
      if (!state.isMultiplayer || !state.matchActive || state.gameOver) return;
      const resignedColor =
        pkt.color === 'w' || pkt.color === 'b'
          ? pkt.color
          : state.playerColor === 'w'
            ? 'b'
            : 'w';
      handleResign({ isRemote: true, resignedColor });
      break;
    }

    case 'DRAW_OFFER': {
      if (!state.isMultiplayer || !state.matchActive || state.gameOver) return;
      if (state.drawOfferSent) {
        multiplayer.send({ type: 'DRAW_ACCEPT' });
        concludeDrawByAgreement();
        return;
      }
      clearP2PInfoAlertTimer();
      state.drawOfferReceived = true;
      state.p2pAlert = {
        type: 'draw-offer',
        text: `${getOpponentNickname()} offered a draw`
      };
      audio.playPremoveQueue();
      renderAll();
      break;
    }

    case 'DRAW_ACCEPT': {
      if (!state.isMultiplayer || !state.matchActive || state.gameOver) return;
      concludeDrawByAgreement();
      break;
    }

    case 'DRAW_DECLINE': {
      state.drawOfferSent = false;
      showTemporaryP2PInfoAlert(`${getOpponentNickname()} declined the draw offer`);
      renderLiveHeader();
      break;
    }

    case 'REMATCH_OFFER': {
      if (!state.isMultiplayer || !state.p2pConnected) return;
      if (state.rematchOfferSent) {
        multiplayer.send({ type: 'REMATCH_ACCEPT' });
        executeMultiplayerRematch();
        return;
      }
      clearP2PInfoAlertTimer();
      state.rematchOfferReceived = true;
      state.p2pAlert = {
        type: 'rematch-offer',
        text: `${getOpponentNickname()} wants a rematch (colors swap)!`
      };
      audio.playPremoveQueue();
      renderAll();
      syncGameOverModalButtons();
      break;
    }

    case 'REMATCH_ACCEPT': {
      if (!state.isMultiplayer || !state.p2pConnected) return;
      executeMultiplayerRematch();
      break;
    }

    case 'REMATCH_DECLINE': {
      state.rematchOfferSent = false;
      showTemporaryP2PInfoAlert(`${getOpponentNickname()} declined the rematch`);
      renderLiveHeader();
      syncGameOverModalButtons();
      break;
    }

    case 'CHAT': {
      if (!state.isMultiplayer || !pkt.text) return;
      receiveIncomingChatMessage({
        id: pkt.id || `${Date.now()}`,
        senderName: pkt.senderName || getOpponentNickname(),
        text: String(pkt.text).slice(0, 120),
        isQuick: Boolean(pkt.isQuick)
      });
      break;
    }

    case 'LEAVE': {
      multiplayer.disconnect({ silent: true });
      handleRemotePeerDisconnected();
      break;
    }

    default:
      break;
  }
}

/* ==========================================================================
   Supabase Auth, Profile Stats, Ranked ELO Matchmaking & Top-15 Leaderboard
   ========================================================================== */

let rankedSearchTickId = null;

function stopRankedSearchTimer() {
  if (rankedSearchTickId !== null) {
    clearInterval(rankedSearchTickId);
    rankedSearchTickId = null;
  }
}

function startRankedSearchTimer() {
  stopRankedSearchTimer();
  const updateTimerText = () => {
    if (!state.rankedSearching || !dom.rankedSearchTimer) return;
    const elapsedSec = Math.max(
      0,
      Math.floor((Date.now() - (state.rankedSearchStartedAt || Date.now())) / 1000)
    );
    const mins = Math.floor(elapsedSec / 60);
    const secs = String(elapsedSec % 60).padStart(2, '0');
    dom.rankedSearchTimer.textContent = `${mins}:${secs}`;
  };
  updateTimerText();
  rankedSearchTickId = setInterval(updateTimerText, 1000);
}

const ranked =
  typeof RankedMultiplayerManager === 'function'
    ? new RankedMultiplayerManager({
        onAuthChange({ user, profile, isVerified, unverifiedEmail, missingSchema }) {
          state.authUser = user;
          state.authProfile = profile;
          state.authVerified = Boolean(isVerified);
          state.authUnverifiedEmail = unverifiedEmail || null;
          if (missingSchema) {
            state.rankedMissingSchema = true;
          }

          if (state.authVerified && dom.authModal && !dom.authModal.classList.contains('hidden')) {
            closeAuthModal();
          }

          renderAccountControls();
          renderRankedLobby();
          renderPlayerCards();
          renderLeaderboard();
          if (state.setupMode === 'ranked' && !state.leaderboardLoadedOnce) {
            refreshLeaderboard();
          }
        },

        onQueueStateChange({ searching, timeControl, myElo, minElo, maxElo }) {
          state.rankedSearching = Boolean(searching);
          if (searching) {
            state.rankedSearchStartedAt = Date.now();
            if (timeControl && dom.rankedSearchMeta) {
              const rangeLabel =
                minElo === 0 && maxElo >= 9999 ? 'Any ELO' : `${minElo} – ${maxElo} ELO`;
              dom.rankedSearchMeta.textContent = `${timeControl.label} • Your ELO ${myElo} (${rangeLabel})`;
            }
            startRankedSearchTimer();
          } else {
            stopRankedSearchTimer();
          }
          renderTopbarModeTabs();
          renderRankedLobby();
        },

        onMatchFound(matchCtx) {
          stopRankedSearchTimer();
          state.rankedSearching = false;
          startRankedMatchFromPairing(matchCtx);
        },

        onMatchUpdate(matchRow, broadcastEvent) {
          handleRankedMatchUpdate(matchRow, broadcastEvent);
        },

        onError({ message, missingSchema }) {
          if (missingSchema) {
            state.rankedMissingSchema = true;
          }
          state.rankedLobbyErrorMsg = message || 'Ranked matchmaking error occurred.';
          renderRankedLobby();
        }
      })
    : null;

function openAuthModal(mode = 'signin') {
  state.authModalMode = mode === 'signup' ? 'signup' : 'signin';
  dom.authFormView.classList.remove('hidden');
  dom.authVerifyView.classList.add('hidden');
  clearAuthFeedback();
  syncAuthModalModeUi();
  dom.authModal.classList.remove('hidden');
  if (state.authModalMode === 'signup' && dom.authUsernameInput) {
    dom.authUsernameInput.focus();
  } else if (dom.authEmailInput) {
    dom.authEmailInput.focus();
  }
}

function openVerifyEmailView(email) {
  state.authUnverifiedEmail = email || state.authUnverifiedEmail || '';
  dom.authVerifyEmailLabel.textContent = state.authUnverifiedEmail || 'your inbox';
  dom.authVerifyFeedback.classList.add('hidden');
  dom.authVerifyFeedback.classList.remove('is-success');
  dom.authVerifyFeedback.textContent = '';
  dom.authFormView.classList.add('hidden');
  dom.authVerifyView.classList.remove('hidden');
  dom.authModal.classList.remove('hidden');
}

function closeAuthModal() {
  dom.authModal.classList.add('hidden');
}

function clearAuthFeedback() {
  dom.authFeedbackBanner.textContent = '';
  dom.authFeedbackBanner.classList.add('hidden');
  dom.authFeedbackBanner.classList.remove('is-success');
}

function showAuthFeedback(message, { isSuccess = false, inVerify = false } = {}) {
  const el = inVerify ? dom.authVerifyFeedback : dom.authFeedbackBanner;
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('is-success', Boolean(isSuccess));
  el.classList.remove('hidden');
}

function syncAuthModalModeUi() {
  const isSignup = state.authModalMode === 'signup';
  dom.authTabSignin.classList.toggle('active', !isSignup);
  dom.authTabSignin.setAttribute('aria-selected', String(!isSignup));
  dom.authTabSignup.classList.toggle('active', isSignup);
  dom.authTabSignup.setAttribute('aria-selected', String(isSignup));
  dom.authUsernameGroup.classList.toggle('hidden', !isSignup);
  dom.authPasswordInput.setAttribute(
    'autocomplete',
    isSignup ? 'new-password' : 'current-password'
  );
  dom.btnAuthSubmit.disabled = state.authBusy;
  dom.btnAuthSubmit.textContent = state.authBusy
    ? isSignup
      ? 'Creating Account...'
      : 'Signing In...'
    : isSignup
      ? 'Create Account'
      : 'Sign In';
}

async function handleAuthFormSubmit(e) {
  e.preventDefault();
  if (!ranked || state.authBusy) return;

  clearAuthFeedback();
  const email = (dom.authEmailInput.value || '').trim();
  const password = dom.authPasswordInput.value || '';
  const username = (dom.authUsernameInput.value || '').trim();

  state.authBusy = true;
  syncAuthModalModeUi();

  try {
    if (state.authModalMode === 'signup') {
      const res = await ranked.signUp({ username, email, password });
      if (res.requiresVerification) {
        openVerifyEmailView(res.email);
      } else {
        closeAuthModal();
      }
    } else {
      const res = await ranked.signIn({ email, password });
      if (res.requiresVerification) {
        openVerifyEmailView(res.email);
      } else {
        closeAuthModal();
      }
    }
  } catch (err) {
    showAuthFeedback(err?.message || 'Authentication failed.');
  } finally {
    state.authBusy = false;
    syncAuthModalModeUi();
  }
}

async function handleResendVerificationClick() {
  if (!ranked || !state.authUnverifiedEmail) return;
  dom.btnResendVerification.disabled = true;
  dom.btnResendVerification.textContent = 'Sending...';
  try {
    await ranked.resendVerificationEmail(state.authUnverifiedEmail);
    showAuthFeedback(
      'Confirmation email resent! Check your inbox and spam folder.',
      { isSuccess: true, inVerify: true }
    );
  } catch (err) {
    showAuthFeedback(err?.message || 'Could not resend confirmation email.', {
      isSuccess: false,
      inVerify: true
    });
  } finally {
    dom.btnResendVerification.disabled = false;
    dom.btnResendVerification.textContent = 'Resend Confirmation Email';
  }
}

function openProfileModal() {
  if (!state.authVerified || !state.authProfile) {
    openAuthModal('signin');
    return;
  }
  openPlayerProfileModal(state.authUser?.id || state.authProfile.id, state.authProfile);
}

async function openPlayerProfileModal(userId, initialProfile = null) {
  const isOwn = Boolean(
    state.authVerified &&
      state.authUser &&
      (!userId || userId === state.authUser.id)
  );
  const targetId = userId || state.authUser?.id || initialProfile?.id || null;
  const seedProfile = initialProfile || (isOwn ? state.authProfile : null);

  const canFetchHistory = Boolean(state.authVerified);
  state.profileView = {
    userId: targetId,
    profile: seedProfile,
    isOwn,
    history: [],
    loadingHistory: Boolean(targetId && ranked && canFetchHistory),
    requiresAuthForHistory: !canFetchHistory
  };

  renderProfileModal();
  dom.profileModal.classList.remove('hidden');

  if (!targetId || !ranked) return;

  try {
    const [freshProf, history] = await Promise.all([
      isOwn ? ranked.refreshProfile() : ranked.fetchProfileById(targetId),
      canFetchHistory ? ranked.fetchPlayerMatchHistory(targetId, 15) : Promise.resolve([])
    ]);
    if (state.profileView.userId !== targetId) return;
    if (freshProf) {
      state.profileView.profile = freshProf;
    }
    state.profileView.history = Array.isArray(history) ? history : [];
    state.profileView.loadingHistory = false;
    renderProfileModal();
  } catch (err) {
    if (state.profileView.userId !== targetId) return;
    state.profileView.loadingHistory = false;
    renderProfileModal();
  }
}

function closeProfileModal() {
  dom.profileModal.classList.add('hidden');
}

function renderProfileModal() {
  const view = state.profileView;
  const isOwn = Boolean(view?.isOwn || (!view?.userId && state.authVerified));
  const prof = view?.profile || (isOwn ? state.authProfile : null);
  if (!prof) return;

  dom.profileModalAvatar.textContent = getAvatarInitialsForName(prof.username);
  dom.profileModalUsername.textContent = prof.username;
  if (dom.profileModalStreak) {
    const st = isOwn ? getEffectiveCurrentStreak() : prof.current_streak ?? 0;
    dom.profileModalStreak.textContent = `🔥 ${st}`;
    dom.profileModalStreak.title = `${st}-day active streak`;
  }
  dom.profileModalEmail.textContent = isOwn
    ? state.authUser?.email
      ? `${state.authUser.email} • Verified`
      : 'Verified Ranked Account'
    : 'Public Ranked Player Profile';

  if (dom.btnSignOut) {
    dom.btnSignOut.classList.toggle('hidden', !isOwn);
  }

  dom.profileEloBullet.textContent = String(prof.elo_bullet ?? 1000);
  dom.profileEloBlitz.textContent = String(prof.elo_blitz ?? 1000);
  dom.profileEloRapid.textContent = String(prof.elo_rapid ?? 1000);
  dom.profileStatWins.textContent = String(prof.wins ?? 0);
  dom.profileStatLosses.textContent = String(prof.losses ?? 0);
  dom.profileStatDraws.textContent = String(prof.draws ?? 0);

  const totalGames = (prof.wins ?? 0) + (prof.losses ?? 0) + (prof.draws ?? 0);
  dom.profileStatWinrate.textContent =
    totalGames > 0 ? `${Math.round(((prof.wins ?? 0) / totalGames) * 100)}%` : '--%';

  if (dom.profilePuzzleRating) {
    dom.profilePuzzleRating.textContent = String(
      isOwn ? getEffectivePuzzleRating() : prof.puzzle_rating ?? 1000
    );
  }
  if (dom.profileRushBest) {
    dom.profileRushBest.textContent = String(
      isOwn ? getEffectiveRushBest() : prof.puzzle_rush_best ?? 0
    );
  }

  if (dom.profileBadgesGrid) {
    const unlockedSet = new Set(
      isOwn ? getEffectiveBadges() : Array.isArray(prof.badges) ? prof.badges : []
    );
    const defs = Array.isArray(BADGE_DEFINITIONS) ? BADGE_DEFINITIONS : [];
    dom.profileBadgesGrid.innerHTML = '';
    let unlockedCount = 0;
    for (const def of defs) {
      const unlocked = unlockedSet.has(def.id);
      if (unlocked) unlockedCount++;
      const chip = document.createElement('span');
      chip.className = `badge-chip ${unlocked ? `badge-unlocked badge-tier-${def.tier || 'purple'}` : ''}`;
      chip.title = unlocked ? `Unlocked: ${def.desc}` : `Locked: ${def.desc}`;
      chip.textContent = `${def.icon} ${def.label}`;
      dom.profileBadgesGrid.appendChild(chip);
    }
    if (dom.profileBadgesCount) {
      dom.profileBadgesCount.textContent = `${unlockedCount} / ${defs.length}`;
    }
  }

  renderProfileEloChart(view?.history || [], prof);
  renderProfileMatchHistory(
    view?.history || [],
    Boolean(view?.loadingHistory),
    Boolean(view?.requiresAuthForHistory)
  );
}

function renderProfileEloChart(historyDesc, profile) {
  if (!dom.profileEloChartSvg || !dom.profileEloChartEmpty) return;
  const chrono = Array.isArray(historyDesc) ? [...historyDesc].reverse() : [];
  if (chrono.length === 0) {
    dom.profileEloChartSvg.classList.add('hidden');
    dom.profileEloChartEmpty.classList.remove('hidden');
    if (dom.profileEloChartMeta) {
      dom.profileEloChartMeta.textContent = 'No completed matches yet';
    }
    return;
  }

  // Build ELO points starting from first match's pre-match ELO through each post-match ELO
  const points = [chrono[0].myEloBefore];
  for (const m of chrono) {
    points.push(m.myEloAfter);
  }

  const minVal = Math.min(...points);
  const maxVal = Math.max(...points);
  const padMin = Math.floor((minVal - 20) / 10) * 10;
  const padMax = Math.ceil((maxVal + 20) / 10) * 10;
  const span = Math.max(40, padMax - padMin);

  const W = 460;
  const H = 116;
  const left = 40;
  const right = 12;
  const top = 12;
  const bottom = 18;
  const plotW = W - left - right;
  const plotH = H - top - bottom;

  const xAt = (i) =>
    points.length <= 1 ? left + plotW / 2 : left + (i / (points.length - 1)) * plotW;
  const yAt = (val) => top + plotH - ((val - padMin) / span) * plotH;

  const coords = points.map((v, i) => ({ x: xAt(i), y: yAt(v), v }));
  const linePts = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPts = `${coords[0].x.toFixed(1)},${(top + plotH).toFixed(1)} ${linePts} ${coords[
    coords.length - 1
  ].x.toFixed(1)},${(top + plotH).toFixed(1)}`;
  const midVal = Math.round((padMin + padMax) / 2);

  dom.profileEloChartSvg.innerHTML = `
    <line x1="${left}" y1="${top}" x2="${W - right}" y2="${top}" stroke="rgba(255,255,255,0.08)" stroke-width="1" />
    <line x1="${left}" y1="${(top + plotH / 2).toFixed(1)}" x2="${W - right}" y2="${(top + plotH / 2).toFixed(1)}" stroke="rgba(255,255,255,0.1)" stroke-dasharray="3,3" stroke-width="1" />
    <line x1="${left}" y1="${top + plotH}" x2="${W - right}" y2="${top + plotH}" stroke="rgba(255,255,255,0.1)" stroke-width="1" />
    <text x="${left - 6}" y="${top + 4}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="JetBrains Mono, monospace">${padMax}</text>
    <text x="${left - 6}" y="${(top + plotH / 2 + 3).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="JetBrains Mono, monospace">${midVal}</text>
    <text x="${left - 6}" y="${top + plotH + 3}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="JetBrains Mono, monospace">${padMin}</text>
    <polygon points="${areaPts}" fill="var(--purple-subtle)" />
    <polyline points="${linePts}" fill="none" stroke="var(--purple-500)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
    ${coords
      .map(
        (p, idx) =>
          `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${
            idx === coords.length - 1 ? 4.2 : 2.8
          }" fill="var(--purple-400)" stroke="var(--bg-charcoal)" stroke-width="1.4"><title>${p.v} ELO</title></circle>`
      )
      .join('')}
  `;

  dom.profileEloChartSvg.classList.remove('hidden');
  dom.profileEloChartEmpty.classList.add('hidden');
  if (dom.profileEloChartMeta) {
    dom.profileEloChartMeta.textContent = `Last ${chrono.length} games • ${minVal}–${maxVal} ELO`;
  }
}

function renderProfileMatchHistory(historyDesc, loading, requiresAuth = false) {
  if (!dom.profileMatchHistoryList || !dom.profileHistoryStatus) return;
  dom.profileMatchHistoryList.innerHTML = '';

  if (dom.profileHistoryCount) {
    dom.profileHistoryCount.textContent = `${historyDesc.length} ${
      historyDesc.length === 1 ? 'game' : 'games'
    }`;
  }

  if (loading) {
    dom.profileHistoryStatus.textContent = 'Loading recent matches...';
    dom.profileHistoryStatus.classList.remove('hidden');
    return;
  }

  if (requiresAuth && (!historyDesc || historyDesc.length === 0)) {
    dom.profileHistoryStatus.textContent = 'Sign in to view full match history & ELO progression.';
    dom.profileHistoryStatus.classList.remove('hidden');
    return;
  }

  if (!historyDesc || historyDesc.length === 0) {
    dom.profileHistoryStatus.textContent = 'No completed ranked matches recorded yet.';
    dom.profileHistoryStatus.classList.remove('hidden');
    return;
  }

  dom.profileHistoryStatus.classList.add('hidden');
  const frag = document.createDocumentFragment();

  for (const m of historyDesc) {
    const row = document.createElement('div');
    row.className = 'history-match-row';

    const left = document.createElement('div');
    left.className = 'history-match-left';

    const outcomePill = document.createElement('span');
    outcomePill.className = `history-outcome-pill is-${m.outcome}`;
    outcomePill.textContent = m.outcome === 'win' ? 'WIN' : m.outcome === 'loss' ? 'LOSS' : 'DRAW';
    left.appendChild(outcomePill);

    const meta = document.createElement('div');
    meta.className = 'history-match-meta';

    const top = document.createElement('div');
    top.className = 'history-match-top';
    const oppSpan = document.createElement('span');
    oppSpan.textContent = `vs. ${m.opponentUsername} (${m.opponentElo})`;
    top.appendChild(oppSpan);

    const deltaSpan = document.createElement('span');
    const sign = m.eloDelta > 0 ? '+' : '';
    deltaSpan.className = `history-elo-delta ${
      m.eloDelta > 0 ? 'is-gain' : m.eloDelta < 0 ? 'is-loss' : ''
    }`;
    deltaSpan.textContent = `${sign}${m.eloDelta}`;
    top.appendChild(deltaSpan);
    meta.appendChild(top);

    const sub = document.createElement('div');
    sub.className = 'history-match-sub';
    const openLabel = m.openingName
      ? m.openingEco
        ? `${m.openingEco} ${m.openingName}`
        : m.openingName
      : 'Standard Game';
    const accLabel = m.myAccuracy !== null ? ` • Acc: ${m.myAccuracy}%` : '';
    sub.textContent = `${m.timeControl} • ${openLabel}${accLabel}`;
    sub.title = sub.textContent;
    meta.appendChild(sub);

    left.appendChild(meta);
    row.appendChild(left);

    const actions = document.createElement('div');
    actions.className = 'history-match-actions';

    const btnAnalyze = document.createElement('button');
    btnAnalyze.type = 'button';
    btnAnalyze.className = 'history-mini-btn btn-analyze-hist';
    btnAnalyze.textContent = 'Analyze';
    btnAnalyze.disabled = !m.pgn && (!m.moves || m.moves.length === 0);
    btnAnalyze.addEventListener('click', () => loadMatchHistoryGameIntoAnalysis(m));
    actions.appendChild(btnAnalyze);

    const btnCopyPgn = document.createElement('button');
    btnCopyPgn.type = 'button';
    btnCopyPgn.className = 'history-mini-btn';
    btnCopyPgn.textContent = 'Copy PGN';
    btnCopyPgn.disabled = !m.pgn;
    btnCopyPgn.addEventListener('click', async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText && m.pgn) {
          await navigator.clipboard.writeText(m.pgn);
        }
        btnCopyPgn.textContent = 'Copied!';
        setTimeout(() => {
          btnCopyPgn.textContent = 'Copy PGN';
        }, 1600);
      } catch {
        btnCopyPgn.textContent = 'Copy failed';
      }
    });
    actions.appendChild(btnCopyPgn);

    row.appendChild(actions);
    frag.appendChild(row);
  }

  dom.profileMatchHistoryList.appendChild(frag);
}

/**
 * Loads a completed match's PGN (or move list) from Match History directly into
 * the local Stockfish WASM Post-Game Analysis view.
 */
function loadMatchHistoryGameIntoAnalysis(matchItem) {
  if (!matchItem) return;
  closeProfileModal();
  audio.ensureContext();
  if (state.isPuzzleMode) {
    exitPuzzleMode({ restoreDefaultBoard: false });
  }
  if (state.p2pConnected || state.p2pHostingWaiting) {
    teardownP2PSession({ notifyPeer: true });
  }
  if (ranked && state.rankedSearching) {
    handleCancelRankedQueue();
  }
  if (ranked && state.isRanked) {
    ranked.leaveActiveMatchChannel();
  }

  const parsedMoves = [];
  let loadedOk = false;
  if (matchItem.pgn) {
    try {
      const parser = new Chess();
      parser.loadPgn(matchItem.pgn);
      const hist = parser.history({ verbose: true });
      if (hist.length > 0) {
        for (const h of hist) parsedMoves.push(h.san);
        loadedOk = true;
      }
    } catch {
      loadedOk = false;
    }
  }
  if (!loadedOk && Array.isArray(matchItem.moves) && matchItem.moves.length > 0) {
    for (const m of matchItem.moves) {
      const san = typeof m === 'string' ? m : m?.san;
      if (san) parsedMoves.push(san);
    }
  }
  if (parsedMoves.length === 0) return;

  resetBoardState({
    playerColor: matchItem.myColor || 'w',
    level: state.setupLevel,
    seconds: 0,
    startActive: false,
    isMultiplayer: false,
    isRanked: false
  });
  state.isSampleGame = false;
  state.historyReviewMatchMeta = {
    whiteName: matchItem.whiteUsername || 'White',
    blackName: matchItem.blackUsername || 'Black',
    matchId: matchItem.id || null
  };

  for (const san of parsedMoves) {
    const fenBefore = state.chess.fen();
    const moveObj = state.chess.move(san);
    if (!moveObj) break;
    const ply = state.moveRecords.length + 1;
    const snap = createPositionSnapshot(state.chess, ply, {
      from: moveObj.from,
      to: moveObj.to
    });
    state.positions.push(snap);
    state.moveRecords.push({
      ply,
      moveNumber: Math.ceil(ply / 2),
      color: moveObj.color,
      san: moveObj.san,
      uci: `${moveObj.from}${moveObj.to}${moveObj.promotion || ''}`,
      from: moveObj.from,
      to: moveObj.to,
      piece: moveObj.piece,
      captured: moveObj.captured || (moveObj.flags.includes('e') ? 'p' : null),
      promotion: moveObj.promotion || null,
      flags: moveObj.flags || '',
      fenBefore,
      fenAfter: snap.fen
    });
  }

  state.gameOver = {
    outcome: matchItem.outcome || 'draw',
    winner:
      matchItem.outcome === 'win'
        ? matchItem.myColor
        : matchItem.outcome === 'loss'
          ? matchItem.myColor === 'w'
            ? 'b'
            : 'w'
          : null,
    badge: 'MATCH REVIEW',
    title: `${matchItem.whiteUsername} vs. ${matchItem.blackUsername}`,
    subtitle: `${matchItem.timeControl}${matchItem.openingName ? ` • ${matchItem.openingName}` : ''}`
  };
  state.viewPly = state.positions.length - 1;
  launchGameReview();
}

function buildCurrentGamePgn() {
  if (!state.moveRecords || state.moveRecords.length === 0) return '';
  const whiteName =
    state.playerColor === 'w' ? getPlayerNickname() : getOpponentDisplayName();
  const blackName =
    state.playerColor === 'b' ? getPlayerNickname() : getOpponentDisplayName();
  const opening = getDeepestOpeningForFullGame();
  const resultTag =
    state.gameOver?.winner === 'w'
      ? '1-0'
      : state.gameOver?.winner === 'b'
        ? '0-1'
        : state.gameOver
          ? '1/2-1/2'
          : '*';

  const headers = [
    `[Event "Amethyst Chess ${state.isRanked ? 'Ranked' : 'Match'}"]`,
    `[White "${String(whiteName).replace(/"/g, '')}"]`,
    `[Black "${String(blackName).replace(/"/g, '')}"]`
  ];
  if (opening?.eco) headers.push(`[ECO "${opening.eco}"]`);
  if (opening?.name) headers.push(`[Opening "${opening.name.replace(/"/g, '')}"]`);
  headers.push(`[Result "${resultTag}"]`);

  const tokens = [];
  for (let i = 0; i < state.moveRecords.length; i++) {
    const mv = state.moveRecords[i];
    if (i % 2 === 0) {
      tokens.push(`${Math.floor(i / 2) + 1}. ${mv.san}`);
    } else {
      tokens.push(mv.san);
    }
  }
  tokens.push(resultTag);
  return `${headers.join('\n')}\n\n${tokens.join(' ')}`;
}

/* ==========================================================================
   In-Game Quick Chat & Reactions Controller (Ephemeral Realtime Broadcast)
   ========================================================================== */

let chatToastClearTimer = null;

function resetQuickChatState() {
  if (chatToastClearTimer) {
    clearTimeout(chatToastClearTimer);
    chatToastClearTimer = null;
  }
  state.chat = {
    open: false,
    unread: 0,
    messages: [],
    toastPreview: ''
  };
}

function toggleQuickChatWidget() {
  state.chat.open = !state.chat.open;
  if (state.chat.open) {
    state.chat.unread = 0;
    state.chat.toastPreview = '';
  }
  renderQuickChatWidget();
  if (state.chat.open && dom.chatMessagesList) {
    dom.chatMessagesList.scrollTop = dom.chatMessagesList.scrollHeight;
  }
}

function sendQuickChatMessage(rawText, isQuick = false) {
  const clean = String(rawText || '').trim().slice(0, 120);
  if (!clean) return;
  const canSendRanked = Boolean(state.isRanked && state.rankedMatchId && ranked);
  const canSendP2p = Boolean(state.isMultiplayer && state.p2pConnected);
  if (!canSendRanked && !canSendP2p) return;

  const senderName = getPlayerNickname();
  const msg = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    senderName,
    text: clean,
    isMe: true,
    isQuick: Boolean(isQuick),
    ts: Date.now()
  };

  if (canSendRanked) {
    ranked.sendChatMessage({ text: clean, isQuick });
  } else {
    multiplayer.send({
      type: 'CHAT',
      id: msg.id,
      senderName,
      text: clean,
      isQuick: Boolean(isQuick)
    });
  }

  state.chat.messages.push(msg);
  if (state.chat.messages.length > 50) {
    state.chat.messages.shift();
  }
  renderQuickChatWidget();
  if (dom.chatMessagesList) {
    dom.chatMessagesList.scrollTop = dom.chatMessagesList.scrollHeight;
  }
}

function receiveIncomingChatMessage({ id, senderName, text, isQuick = false }) {
  const clean = String(text || '').trim().slice(0, 120);
  if (!clean) return;
  const from = String(senderName || getOpponentNickname()).trim().slice(0, 18);

  state.chat.messages.push({
    id: id || `${Date.now()}`,
    senderName: from,
    text: clean,
    isMe: false,
    isQuick: Boolean(isQuick),
    ts: Date.now()
  });
  if (state.chat.messages.length > 50) {
    state.chat.messages.shift();
  }

  if (!state.chat.open) {
    state.chat.unread = Math.min(99, (state.chat.unread || 0) + 1);
    state.chat.toastPreview = `${from}: ${clean}`;
    if (chatToastClearTimer) clearTimeout(chatToastClearTimer);
    chatToastClearTimer = setTimeout(() => {
      state.chat.toastPreview = '';
      renderQuickChatWidget();
    }, 5500);
  }

  audio.playPremoveQueue();
  renderQuickChatWidget();
  if (state.chat.open && dom.chatMessagesList) {
    dom.chatMessagesList.scrollTop = dom.chatMessagesList.scrollHeight;
  }
}

function renderQuickChatWidget() {
  if (!dom.quickChatWidget) return;
  const visible = Boolean(
    (state.isMultiplayer && state.p2pConnected) || (state.isRanked && state.rankedMatchId)
  );
  dom.quickChatWidget.classList.toggle('hidden', !visible);
  if (!visible) return;

  dom.quickChatWidget.classList.toggle('is-open', state.chat.open);
  dom.quickChatWidget.classList.toggle('has-unread', state.chat.unread > 0);
  if (dom.btnChatToggle) {
    dom.btnChatToggle.setAttribute('aria-expanded', String(state.chat.open));
  }
  if (dom.quickChatBody) {
    dom.quickChatBody.classList.toggle('hidden', !state.chat.open);
  }
  if (dom.chatUnreadBadge) {
    dom.chatUnreadBadge.textContent = String(state.chat.unread || 0);
    dom.chatUnreadBadge.classList.toggle('hidden', state.chat.open || state.chat.unread <= 0);
  }
  if (dom.chatToastPreview) {
    const showToast = !state.chat.open && Boolean(state.chat.toastPreview);
    dom.chatToastPreview.textContent = state.chat.toastPreview || '';
    dom.chatToastPreview.classList.toggle('hidden', !showToast);
  }

  if (dom.chatMessagesList) {
    dom.chatMessagesList.innerHTML = '';
    if (state.chat.messages.length === 0) {
      const hint = document.createElement('div');
      hint.className = 'chat-empty-hint';
      hint.textContent = 'Send a quick reaction or say hello!';
      dom.chatMessagesList.appendChild(hint);
    } else {
      const frag = document.createDocumentFragment();
      for (const m of state.chat.messages) {
        const row = document.createElement('div');
        row.className = `chat-msg-row${m.isMe ? ' is-me' : ''}`;
        const sender = document.createElement('span');
        sender.className = 'chat-msg-sender';
        sender.textContent = `${m.senderName}:`;
        const body = document.createElement('span');
        body.className = 'chat-msg-text';
        body.textContent = m.text;
        row.appendChild(sender);
        row.appendChild(body);
        frag.appendChild(row);
      }
      dom.chatMessagesList.appendChild(frag);
    }
  }
}

async function handleSignOutClick() {
  if (!ranked) return;
  closeProfileModal();
  if (state.isRanked && state.matchActive && !state.gameOver) {
    handleResign();
  }
  await ranked.signOut();
  state.rankedSearching = false;
  state.isRanked = false;
  state.rankedMatchId = null;
  resetQuickChatState();
  stopRankedSearchTimer();
  renderAll();
}

function selectRankedTimeControl(code) {
  const tc = getRankedTimeControl(code);
  state.rankedTimeCode = tc.code;
  state.rankedCategory = tc.category;
  state.leaderboardCategory = tc.category;

  for (const btn of dom.rankedTimeSelector.querySelectorAll('.time-option')) {
    btn.classList.toggle('active', btn.dataset.tc === tc.code);
  }
  if (!state.matchActive && state.moveRecords.length === 0 && state.setupMode === 'ranked') {
    state.unlimitedTime = false;
    state.initialTimeMs = tc.seconds * 1000;
    state.incrementMs = tc.increment * 1000;
    state.clocksMs = { w: tc.seconds * 1000, b: tc.seconds * 1000 };
    renderClocks();
  }
  renderAccountControls();
  renderRankedLobby();
  refreshLeaderboard();
}

function selectRankedRange(rangeId) {
  state.rankedRange = rangeId || '250';
  for (const btn of dom.rankedRangeSelector.querySelectorAll('.range-option')) {
    btn.classList.toggle('active', btn.dataset.range === state.rankedRange);
  }
  renderPlayerCards();
}

async function handleFindRankedMatch() {
  if (!ranked) return;
  audio.ensureContext();
  if (!state.authVerified || !state.authUser) {
    openAuthModal('signin');
    return;
  }

  if (state.p2pConnected || state.p2pHostingWaiting || state.p2pCreatingRoom || state.p2pJoining) {
    teardownP2PSession({ notifyPeer: true });
  }

  state.rankedLobbyErrorMsg = '';
  dom.btnFindRankedMatch.disabled = true;
  dom.btnFindRankedMatch.textContent = 'Matching...';

  try {
    await ranked.findRankedMatch({
      timeControlCode: state.rankedTimeCode,
      rangeSetting: state.rankedRange
    });
  } catch (err) {
    state.rankedLobbyErrorMsg = err?.message || 'Unable to start ranked matchmaking.';
  } finally {
    dom.btnFindRankedMatch.disabled = false;
    dom.btnFindRankedMatch.textContent = 'Find Ranked Match';
    renderRankedLobby();
  }
}

async function handleCancelRankedQueue() {
  if (!ranked) return;
  stopRankedSearchTimer();
  await ranked.cancelMatchmaking();
  state.rankedSearching = false;
  renderAll();
}

function startRankedMatchFromPairing(matchCtx) {
  clearP2PInfoAlertTimer();
  if (state.p2pConnected || state.p2pHostingWaiting) {
    teardownP2PSession({ notifyPeer: true });
  }

  state.isRanked = true;
  state.isMultiplayer = false;
  state.rankedMatchId = matchCtx.matchId;
  state.rankedCategory = matchCtx.category || 'rapid';
  state.rankedTimeCode = matchCtx.timeControlCode || state.rankedTimeCode;
  state.rankedMyElo = matchCtx.myElo;
  state.rankedOpponentElo = matchCtx.opponentElo;
  state.rankedOpponentUsername = matchCtx.opponentUsername || 'Opponent';
  state.rankedEloSummary = null;
  state.rankedLobbyErrorMsg = '';
  state.p2pAlert = null;
  state.rematchOfferSent = false;
  state.rematchOfferReceived = false;
  state.historyReviewMatchMeta = null;
  dom.gameoverOverlay.classList.add('hidden');
  resetQuickChatState();

  resetBoardState({
    playerColor: matchCtx.myColor,
    level: state.setupLevel,
    seconds: matchCtx.seconds,
    increment: matchCtx.increment,
    startActive: true,
    isMultiplayer: false,
    isRanked: true
  });

  switchTab('play');
  audio.playGameStart();
  if (!state.unlimitedTime) {
    startClockLoop();
  }
  renderAll();
}

function handleRankedMatchUpdate(matchRow, broadcastEvent) {
  if (!state.isRanked || !state.rankedMatchId) return;
  if (matchRow && matchRow.id !== state.rankedMatchId) return;

  const oppColor = state.playerColor === 'w' ? 'b' : 'w';

  // 1) Fast broadcast events (low-latency move, draw offer, or immediate game over)
  if (broadcastEvent) {
    if (broadcastEvent.type === 'MOVE' && broadcastEvent.moveEntry) {
      const m = broadcastEvent.moveEntry;
      if (
        state.matchActive &&
        !state.gameOver &&
        m.ply === state.moveRecords.length + 1 &&
        state.chess.turn() !== state.playerColor
      ) {
        commitMove({
          from: m.from,
          to: m.to,
          promotion: m.promotion || undefined,
          isRemote: true,
          syncClocks: {
            w: broadcastEvent.whiteTimeMs,
            b: broadcastEvent.blackTimeMs
          }
        });
      }
      return;
    }

    if (broadcastEvent.type === 'DRAW_STATE' && state.matchActive && !state.gameOver) {
      const offerBy = broadcastEvent.drawOfferBy;
      if (offerBy === oppColor && !state.drawOfferReceived) {
        clearP2PInfoAlertTimer();
        state.drawOfferReceived = true;
        state.p2pAlert = {
          type: 'draw-offer',
          text: `${getOpponentNickname()} offered a draw`
        };
        audio.playPremoveQueue();
        renderAll();
      } else if (offerBy === `declined_${state.playerColor}` && state.drawOfferSent) {
        state.drawOfferSent = false;
        showTemporaryP2PInfoAlert(`${getOpponentNickname()} declined the draw offer`);
        renderLiveHeader();
      }
      return;
    }

    if (broadcastEvent.type === 'GAME_OVER' && !state.gameOver) {
      concludeRankedFromRemote(broadcastEvent.winner, broadcastEvent.reason);
      return;
    }

    if (broadcastEvent.type === 'REMATCH_OFFER') {
      if (state.rematchOfferSent) {
        respondToRematchOffer(true);
        return;
      }
      clearP2PInfoAlertTimer();
      state.rematchOfferReceived = true;
      state.p2pAlert = {
        type: 'rematch-offer',
        text: `${getOpponentNickname()} wants a rematch (colors swap)!`
      };
      audio.playPremoveQueue();
      renderAll();
      syncGameOverModalButtons();
      return;
    }

    if (broadcastEvent.type === 'REMATCH_DECLINE') {
      state.rematchOfferSent = false;
      showTemporaryP2PInfoAlert(`${getOpponentNickname()} declined the rematch`);
      renderLiveHeader();
      syncGameOverModalButtons();
      return;
    }

    if (broadcastEvent.type === 'MATCH_CHAT') {
      receiveIncomingChatMessage(broadcastEvent);
      return;
    }
  }

  if (!matchRow) return;

  // 2) Authoritative Postgres UPDATE catch-up for any missed moves
  if (
    Array.isArray(matchRow.moves) &&
    matchRow.moves.length > state.moveRecords.length &&
    state.matchActive &&
    !state.gameOver
  ) {
    for (let k = state.moveRecords.length; k < matchRow.moves.length; k++) {
      const mv = matchRow.moves[k];
      if (!mv || !mv.from || !mv.to) break;
      commitMove({
        from: mv.from,
        to: mv.to,
        promotion: mv.promotion || undefined,
        isRemote: true,
        syncClocks: {
          w: typeof mv.whiteTimeMs === 'number' ? mv.whiteTimeMs : matchRow.white_time_ms,
          b: typeof mv.blackTimeMs === 'number' ? mv.blackTimeMs : matchRow.black_time_ms
        }
      });
    }
  }

  // 3) Sync draw offer state persisted in Postgres
  if (state.matchActive && !state.gameOver) {
    if (matchRow.draw_offer_by === oppColor && !state.drawOfferReceived) {
      clearP2PInfoAlertTimer();
      state.drawOfferReceived = true;
      state.p2pAlert = {
        type: 'draw-offer',
        text: `${getOpponentNickname()} offered a draw`
      };
      audio.playPremoveQueue();
      renderAll();
    } else if (
      matchRow.draw_offer_by === `declined_${state.playerColor}` &&
      state.drawOfferSent
    ) {
      state.drawOfferSent = false;
      showTemporaryP2PInfoAlert(`${getOpponentNickname()} declined the draw offer`);
      renderLiveHeader();
    }
  }

  // 4) Sync completed status from Postgres
  if (matchRow.status === 'completed' && !state.gameOver) {
    concludeRankedFromRemote(matchRow.winner || 'draw', matchRow.result_reason || 'completed');
  }
}

function concludeRankedFromRemote(winner, reason) {
  if (state.gameOver) return;
  if (reason === 'draw_agreement' || winner === 'draw') {
    concludeDrawByAgreement({ isRemote: true });
    return;
  }
  if (reason === 'resignation') {
    const loserColor = winner === 'w' ? 'b' : 'w';
    handleResign({ isRemote: true, resignedColor: loserColor });
    return;
  }
  if (reason === 'timeout') {
    const flaggedColor = winner === 'w' ? 'b' : 'w';
    handleFlagTimeout(flaggedColor, { isRemote: true });
    return;
  }

  // Fallback generic conclusion (e.g. checkmate already detected or remote end)
  state.matchActive = false;
  clearPremove(false);
  stopClockLoop();
  const playerWon = winner === state.playerColor;
  const nick = getPlayerNickname();
  const opp = getOpponentNickname();
  state.gameOver = {
    outcome: playerWon ? 'win' : 'loss',
    winner,
    badge: playerWon ? 'RANKED VICTORY' : 'MATCH COMPLETE',
    title: playerWon ? `${nick} Wins!` : `${opp} Wins!`,
    subtitle: playerWon ? `${nick} won the ranked match` : `${opp} won the ranked match`
  };
  audio.playGameOver(playerWon ? 'win' : 'loss');
  renderAll();
  showGameOverModal();
  applyRankedGameOverElo(winner, reason || 'completed', { isRemoteTrigger: true });
}

async function applyRankedGameOverElo(winner, reason, { isRemoteTrigger = false } = {}) {
  if (!ranked || !state.isRanked || !state.rankedMatchId) return;
  try {
    const opening = getDeepestOpeningForFullGame();
    const summary = await ranked.finalizeMatch({
      winner: winner || 'draw',
      reason: reason || 'completed',
      finalFen: state.chess.fen(),
      whiteTimeMs: Math.max(0, Math.round(state.clocksMs.w)),
      blackTimeMs: Math.max(0, Math.round(state.clocksMs.b)),
      ecoCode: opening?.eco || null,
      openingName: opening?.name || null,
      pgn: buildCurrentGamePgn(),
      isRemoteTrigger
    });
    if (summary) {
      state.rankedEloSummary = summary;
      state.rankedMyElo = summary.eloAfter;
      syncGameOverModalButtons();
      renderAccountControls();
      renderRankedLobby();
      renderProfileModal();
      refreshLeaderboard();
    }
  } catch (err) {
    console.warn('Ranked ELO finalize error:', err);
  }
}

async function refreshLeaderboard(forceCategory = null) {
  if (!ranked) return;
  if (forceCategory) {
    state.leaderboardCategory = forceCategory;
  }
  state.leaderboardLoading = true;
  state.leaderboardError = '';
  renderLeaderboard();

  try {
    const rows = await ranked.fetchLeaderboard(state.leaderboardCategory, 15);
    state.leaderboardRows = rows;
    state.leaderboardLoadedOnce = true;
    state.rankedMissingSchema = false;
  } catch (err) {
    state.leaderboardError = err?.message || 'Unable to load leaderboard.';
    if (ranked.missingSchema) {
      state.rankedMissingSchema = true;
      renderRankedLobby();
    }
  } finally {
    state.leaderboardLoading = false;
    renderLeaderboard();
  }
}

function renderLeaderboard() {
  if (!dom.leaderboardList || !dom.leaderboardStatus) return;

  const catTitle =
    state.leaderboardCategory === 'bullet'
      ? 'Bullet'
      : state.leaderboardCategory === 'blitz'
        ? 'Blitz'
        : 'Rapid';
  if (dom.leaderboardCatBadge) {
    dom.leaderboardCatBadge.textContent = catTitle;
  }
  if (dom.leaderboardCatTabs) {
    for (const btn of dom.leaderboardCatTabs.querySelectorAll('.lb-cat-tab')) {
      btn.classList.toggle('active', btn.dataset.lbCat === state.leaderboardCategory);
    }
  }
  if (dom.btnRefreshLeaderboard) {
    dom.btnRefreshLeaderboard.disabled = state.leaderboardLoading;
  }

  dom.leaderboardList.innerHTML = '';

  if (state.leaderboardLoading && state.leaderboardRows.length === 0) {
    dom.leaderboardStatus.textContent = `Loading top ${catTitle} players...`;
    dom.leaderboardStatus.classList.remove('hidden');
    return;
  }

  if (state.leaderboardError) {
    dom.leaderboardStatus.textContent = state.leaderboardError;
    dom.leaderboardStatus.classList.remove('hidden');
    return;
  }

  if (!state.leaderboardRows || state.leaderboardRows.length === 0) {
    dom.leaderboardStatus.textContent =
      'No ranked players yet — create an account and claim #1!';
    dom.leaderboardStatus.classList.remove('hidden');
    return;
  }

  dom.leaderboardStatus.classList.add('hidden');
  const myId = state.authUser ? state.authUser.id : null;
  const frag = document.createDocumentFragment();

  for (const row of state.leaderboardRows) {
    const isMe = Boolean(myId && row.id === myId);
    const rowEl = document.createElement('div');
    rowEl.className = `leaderboard-row${isMe ? ' is-me' : ''}`;

    const rankBadge = document.createElement('span');
    rankBadge.className = `lb-rank-badge${row.rank <= 3 ? ` rank-${row.rank}` : ''}`;
    rankBadge.textContent = `#${row.rank}`;

    const playerCell = document.createElement('div');
    playerCell.className = 'lb-player-cell';
    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'lb-username lb-username-btn';
    nameBtn.textContent = row.username;
    nameBtn.title = `View ${row.username}'s profile & match history`;
    nameBtn.addEventListener('click', () => openPlayerProfileModal(row.id, row));
    playerCell.appendChild(nameBtn);
    if (isMe) {
      const meTag = document.createElement('span');
      meTag.className = 'lb-me-tag';
      meTag.textContent = 'YOU';
      playerCell.appendChild(meTag);
    }

    const eloCell = document.createElement('span');
    eloCell.className = 'lb-elo-cell';
    eloCell.textContent = String(row.elo);

    const wldCell = document.createElement('span');
    wldCell.className = 'lb-wld-cell';
    wldCell.textContent = `${row.wins}/${row.losses}/${row.draws}`;

    rowEl.appendChild(rankBadge);
    rowEl.appendChild(playerCell);
    rowEl.appendChild(eloCell);
    rowEl.appendChild(wldCell);
    frag.appendChild(rowEl);
  }

  dom.leaderboardList.appendChild(frag);
}

async function handleCopySqlSchema() {
  try {
    const resp = await fetch('./supabase_schema.sql');
    const sqlText = resp.ok ? await resp.text() : 'See supabase_schema.sql in project root.';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(sqlText);
    }
    dom.btnCopySqlSchema.textContent = 'Copied SQL Schema!';
    setTimeout(() => {
      if (dom.btnCopySqlSchema) {
        dom.btnCopySqlSchema.textContent = 'Copy Supabase SQL Schema';
      }
    }, 2000);
  } catch {
    dom.btnCopySqlSchema.textContent = 'Open supabase_schema.sql in repo';
  }
}

/* ==========================================================================
   Match Initialization & Reset
   ========================================================================== */

function createPositionSnapshot(chess, ply, lastMove = null) {
  const inCheck = checkIsInCheck(chess);
  const turn = chess.turn();
  return {
    ply,
    fen: chess.fen(),
    turn,
    inCheck,
    kingInCheckSq: inCheck ? findKingSquare(chess, turn) : null,
    isCheckmate: chess.isCheckmate(),
    isDraw: chess.isDraw(),
    lastMove,
    legalCaptures: extractLegalCaptures(chess)
  };
}

function resetBoardState({
  playerColor = 'w',
  level = 4,
  seconds = 600,
  increment = 0,
  startActive = true,
  isMultiplayer = false,
  isRanked = false
} = {}) {
  matchGeneration++;
  engine.abortActiveTasks();
  stopClockLoop();
  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }
  state.customArrows = [];
  if (state.rightDrag) {
    state.rightDrag.active = false;
    state.rightDrag.fromSq = null;
    state.rightDrag.toSq = null;
    state.rightDrag.boardRect = null;
  }

  state.chess = new Chess();
  state.isMultiplayer = isMultiplayer;
  state.isRanked = isRanked;
  if (!isRanked) {
    if (ranked && state.rankedMatchId) {
      ranked.leaveActiveMatchChannel();
    }
    state.rankedMatchId = null;
    state.rankedEloSummary = null;
  }
  if (!isRanked && !isMultiplayer) {
    resetQuickChatState();
    state.historyReviewMatchMeta = null;
  }
  state.playerColor = playerColor;
  state.orientation = playerColor;
  state.difficultyLevel = level;
  state.unlimitedTime = seconds <= 0;
  state.initialTimeMs = seconds * 1000;
  state.incrementMs = seconds > 0 ? increment * 1000 : 0;
  state.clocksMs = { w: seconds * 1000, b: seconds * 1000 };
  state.matchActive = startActive;
  state.isSampleGame = false;
  state.gameOver = null;

  state.positions = [createPositionSnapshot(state.chess, 0, null)];
  state.moveRecords = [];
  state.viewPly = 0;

  state.selectedSquare = null;
  state.legalTargetsFromSelected = [];
  state.premoveQueue = [];
  state.premoveSelectedSq = null;
  state.premoveTargets = [];
  state.virtualPremoveState = null;
  state.virtualFen = state.chess.fen();
  state.promotionPending = null;
  state.aiThinking = false;
  state.liveEvalCache = { whiteCp: 20, whiteMate: null };

  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  state.rematchOfferSent = false;
  state.rematchOfferReceived = false;

  state.analysisRunning = false;
  state.analysisPartialEvals = [];
  state.analysisResult = null;

  dom.analysisProgressCard.classList.remove('is-active');
  dom.analysisProgressCard.classList.add('hidden');
  dom.promotionModal.classList.add('hidden');
  dom.gameoverOverlay.classList.add('hidden');

  if (!isMultiplayer && !isRanked) {
    engine.startNewGame().catch(() => {});
  }
}

function startNewMatchFromSetup() {
  audio.ensureContext();
  if (state.p2pConnected || state.p2pHostingWaiting || state.p2pCreatingRoom || state.p2pJoining) {
    teardownP2PSession({ notifyPeer: true });
  }
  if (ranked && (state.rankedSearching || state.isRanked)) {
    ranked.cancelMatchmaking({ silent: true });
    ranked.leaveActiveMatchChannel();
    state.rankedSearching = false;
    stopRankedSearchTimer();
  }
  state.setupMode = 'ai';
  state.p2pAlert = null;

  const chosenSide =
    state.setupSide === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : state.setupSide;

  resetBoardState({
    playerColor: chosenSide,
    level: state.setupLevel,
    seconds: state.setupSeconds,
    increment: state.setupIncrement,
    startActive: true,
    isMultiplayer: false,
    isRanked: false
  });

  switchTab('play');
  audio.playGameStart();

  if (!state.unlimitedTime) {
    startClockLoop();
  }

  renderAll();

  if (state.chess.turn() !== state.playerColor) {
    triggerAiTurn();
  }
}

/* ==========================================================================
   Move Execution, Rules, Clocks & AI Turn
   ========================================================================== */

function canUserMoveNow() {
  if (state.isPuzzleMode) {
    const p = state.puzzle;
    if (!p.activePuzzle || p.awaitingSetupAnim || p.awaitingReplyAnim) return false;
    if (p.solved || p.failed) return false;
    if (p.subMode === 'rush' && !p.rushActive) return false;
    if (state.promotionPending) return false;
    return state.chess.turn() === state.playerColor;
  }
  if (state.activeTab === 'analysis') return false;
  if (state.gameOver || state.promotionPending || state.aiThinking) return false;
  if (state.viewPly !== state.positions.length - 1) return false;

  // Allow seamless instant move from initial Stockfish setup board if White pieces are dragged directly
  if (!state.matchActive && state.moveRecords.length === 0) {
    if (state.setupMode !== 'ai' || isOnlineHumanMatch()) return false;
    return state.chess.turn() === 'w' && state.setupSide !== 'b';
  }
  return state.matchActive && state.chess.turn() === state.playerColor;
}

function tryPlayerMove(fromSq, toSq) {
  if (!canUserMoveNow()) return false;

  if (state.isPuzzleMode) {
    const legalVerbose = state.chess.moves({ square: fromSq, verbose: true });
    const matching = legalVerbose.filter((m) => m.to === toSq);
    if (matching.length === 0) return false;
    if (matching.some((m) => Boolean(m.promotion))) {
      openPromotionModal(fromSq, toSq, state.chess.turn());
      return true;
    }
    handlePuzzlePlayerMove(fromSq, toSq, undefined);
    return true;
  }

  // If user dragged a piece directly from initial Setup screen without clicking Start Match:
  if (!state.matchActive && state.moveRecords.length === 0) {
    state.playerColor = 'w';
    state.difficultyLevel = state.setupLevel;
    state.unlimitedTime = state.setupSeconds <= 0;
    state.initialTimeMs = state.setupSeconds * 1000;
    state.incrementMs = state.setupSeconds > 0 ? state.setupIncrement * 1000 : 0;
    state.clocksMs = { w: state.setupSeconds * 1000, b: state.setupSeconds * 1000 };
    state.matchActive = true;
    switchTab('play');
    if (!state.unlimitedTime) {
      startClockLoop();
    }
  }

  const legalVerbose = state.chess.moves({ square: fromSq, verbose: true });
  const matching = legalVerbose.filter((m) => m.to === toSq);
  if (matching.length === 0) return false;

  // Check if pawn promotion is required
  if (matching.some((m) => Boolean(m.promotion))) {
    openPromotionModal(fromSq, toSq, state.chess.turn());
    return true;
  }

  commitMove({ from: fromSq, to: toSq });
  return true;
}

function openPromotionModal(from, to, color) {
  state.promotionPending = { from, to, color };
  const pieces = [
    { code: 'q', label: 'Queen', sym: `${color}Q` },
    { code: 'r', label: 'Rook', sym: `${color}R` },
    { code: 'b', label: 'Bishop', sym: `${color}B` },
    { code: 'n', label: 'Knight', sym: `${color}N` }
  ];

  dom.promotionChoices.innerHTML = '';
  for (const p of pieces) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'promo-btn';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'promo-piece-wrap';
    iconWrap.appendChild(createPieceSvgEl(p.sym, 'promo-piece-svg'));

    const labelSpan = document.createElement('span');
    labelSpan.textContent = p.label;

    btn.appendChild(iconWrap);
    btn.appendChild(labelSpan);

    btn.addEventListener('click', () => {
      const pending = state.promotionPending;
      closePromotionModal();
      if (pending) {
        if (state.isPuzzleMode) {
          handlePuzzlePlayerMove(pending.from, pending.to, p.code);
        } else {
          commitMove({ from: pending.from, to: pending.to, promotion: p.code });
        }
      }
    });
    dom.promotionChoices.appendChild(btn);
  }

  dom.promotionModal.classList.remove('hidden');
}

function closePromotionModal() {
  state.promotionPending = null;
  dom.promotionModal.classList.add('hidden');
  renderBoard();
}

function canUserQueuePremoveNow() {
  if (state.isPuzzleMode) return false;
  if (state.activeTab === 'analysis') return false;
  if (!state.matchActive || state.gameOver || state.promotionPending) return false;
  if (state.viewPly !== state.positions.length - 1) return false;
  return state.chess.turn() !== state.playerColor;
}

function boardMatrixToSquareMap(chessInstance) {
  const map = new Map();
  const board = chessInstance.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (p) {
        map.set(`${FILES[c]}${8 - r}`, {
          color: p.color,
          type: p.type,
          movedByPremove: false
        });
      }
    }
  }
  return map;
}

function squareMapToVirtualFen(squareMap, activeColor, baseFen) {
  const parts = (baseFen || '').split(' ');
  const castling = parts[2] || '-';
  const rows = [];

  for (let rank = 8; rank >= 1; rank--) {
    let rowStr = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = squareMap.get(`${FILES[f]}${rank}`);
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          rowStr += String(empty);
          empty = 0;
        }
        rowStr += p.color === 'w' ? p.type.toUpperCase() : p.type;
      }
    }
    if (empty > 0) rowStr += String(empty);
    rows.push(rowStr);
  }

  return `${rows.join('/')} ${activeColor} ${castling} - 0 1`;
}

/**
 * Rebuilds the simulated virtual board state (`state.virtualFen` and `state.virtualPremoveState`)
 * by sequentially applying all currently queued pre-moves in `state.premoveQueue` on top of
 * the live `state.chess` board (skipping opponent turns, Lichess / Chess.com style).
 */
function rebuildVirtualPremoveState() {
  const baseFen = state.chess.fen();
  const fenCastling = baseFen.split(' ')[2] || '-';
  const realMap = boardMatrixToSquareMap(state.chess);
  const virtualMap = new Map();

  for (const [sq, p] of realMap.entries()) {
    virtualMap.set(sq, { color: p.color, type: p.type, movedByPremove: false });
  }

  const highlightedSquares = new Set();
  const stepBadgesBySquare = new Map();
  let kingMovedInQueue = false;
  let rookHMoved = false;
  let rookAMoved = false;

  const homeRank = state.playerColor === 'w' ? 1 : 8;
  const kingHomeSq = `e${homeRank}`;
  const rookHSq = `h${homeRank}`;
  const rookASq = `a${homeRank}`;
  const promoRank = state.playerColor === 'w' ? 8 : 1;

  for (let idx = 0; idx < state.premoveQueue.length; idx++) {
    const pm = state.premoveQueue[idx];
    const stepNum = idx + 1;

    highlightedSquares.add(pm.from);
    highlightedSquares.add(pm.to);
    if (!stepBadgesBySquare.has(pm.to)) {
      stepBadgesBySquare.set(pm.to, []);
    }
    stepBadgesBySquare.get(pm.to).push(stepNum);

    const movingPiece = virtualMap.get(pm.from);
    if (!movingPiece || movingPiece.color !== state.playerColor) {
      continue;
    }

    virtualMap.delete(pm.from);

    // Apply virtual Rook hop if this pre-move is a castling gesture
    if (movingPiece.type === 'k' && pm.from === kingHomeSq) {
      if (pm.to === `g${homeRank}`) {
        const hRook = virtualMap.get(rookHSq);
        if (hRook && hRook.color === state.playerColor && hRook.type === 'r') {
          virtualMap.delete(rookHSq);
          highlightedSquares.add(rookHSq);
          highlightedSquares.add(`f${homeRank}`);
          virtualMap.set(`f${homeRank}`, {
            color: state.playerColor,
            type: 'r',
            movedByPremove: true
          });
        }
      } else if (pm.to === `c${homeRank}`) {
        const aRook = virtualMap.get(rookASq);
        if (aRook && aRook.color === state.playerColor && aRook.type === 'r') {
          virtualMap.delete(rookASq);
          highlightedSquares.add(rookASq);
          highlightedSquares.add(`d${homeRank}`);
          virtualMap.set(`d${homeRank}`, {
            color: state.playerColor,
            type: 'r',
            movedByPremove: true
          });
        }
      }
      kingMovedInQueue = true;
    }

    if (pm.from === rookHSq) rookHMoved = true;
    if (pm.from === rookASq) rookAMoved = true;

    const destRank = parseInt(pm.to[1], 10);
    const finalType =
      movingPiece.type === 'p' && destRank === promoRank
        ? pm.promotion || 'q'
        : movingPiece.type;

    virtualMap.set(pm.to, {
      color: state.playerColor,
      type: finalType,
      movedByPremove: true
    });
  }

  const kFlag = state.playerColor === 'w' ? 'K' : 'k';
  const qFlag = state.playerColor === 'w' ? 'Q' : 'q';
  const hPiece = virtualMap.get(rookHSq);
  const aPiece = virtualMap.get(rookASq);
  const kPiece = virtualMap.get(kingHomeSq);
  const kingStillHome =
    !kingMovedInQueue && kPiece && kPiece.color === state.playerColor && kPiece.type === 'k';

  const canCastleKingside = Boolean(
    kingStillHome &&
      !rookHMoved &&
      fenCastling.includes(kFlag) &&
      hPiece &&
      hPiece.color === state.playerColor &&
      hPiece.type === 'r'
  );
  const canCastleQueenside = Boolean(
    kingStillHome &&
      !rookAMoved &&
      fenCastling.includes(qFlag) &&
      aPiece &&
      aPiece.color === state.playerColor &&
      aPiece.type === 'r'
  );

  const virtualFen = squareMapToVirtualFen(virtualMap, state.playerColor, baseFen);
  let virtualChess = null;
  try {
    virtualChess = new Chess(virtualFen);
  } catch {
    // Speculative capture onto enemy King's current square leaves one King off virtualFen;
    // virtualMap continues tracking all pieces cleanly.
    virtualChess = null;
  }

  state.virtualFen = virtualFen;
  state.virtualPremoveState = {
    baseFen,
    realMap,
    virtualMap,
    virtualFen,
    virtualChess,
    highlightedSquares,
    stepBadgesBySquare,
    canCastleKingside,
    canCastleQueenside
  };
  return state.virtualPremoveState;
}

function ensureVirtualPremoveState() {
  const currentFen = state.chess.fen();
  if (!state.virtualPremoveState || state.virtualPremoveState.baseFen !== currentFen) {
    return rebuildVirtualPremoveState();
  }
  return state.virtualPremoveState;
}

function getVirtualPieceAt(sq) {
  const vState = ensureVirtualPremoveState();
  return vState.virtualMap.get(sq) || null;
}

function computeVirtualPremoveTargets(originSq) {
  const vState = ensureVirtualPremoveState();
  const piece = vState.virtualMap.get(originSq);
  if (!piece || piece.color !== state.playerColor) return [];
  return computePseudoLegalPremoveTargetsForPiece(piece, originSq, state.playerColor, {
    canCastleKingside: vState.canCastleKingside,
    canCastleQueenside: vState.canCastleQueenside
  });
}

function clearPremoveQueue({ render = true, playSound = false } = {}) {
  const hadQueuedMoves = state.premoveQueue.length > 0;
  const hadSelection = Boolean(state.premoveSelectedSq);
  if (!hadQueuedMoves && !hadSelection) return;

  state.premoveQueue = [];
  state.premoveSelectedSq = null;
  state.premoveTargets = [];
  rebuildVirtualPremoveState();

  if (playSound && hadQueuedMoves) {
    audio.playPremoveCancel();
  }
  if (render) {
    if (hadQueuedMoves) {
      renderBoard();
    } else {
      syncBoardInteractiveHighlights();
    }
    renderLiveHeader();
  }
}

function clearPremove(shouldRender = true, playSound = false) {
  clearPremoveQueue({ render: shouldRender, playSound });
}

function queuePremove(fromSq, toSq) {
  if (!canUserQueuePremoveNow()) return false;
  if (state.premoveQueue.length >= MAX_PREMOVE_QUEUE) return false;

  const vState = ensureVirtualPremoveState();
  const piece = vState.virtualMap.get(fromSq);
  if (!piece || piece.color !== state.playerColor) return false;

  const reachable = computeVirtualPremoveTargets(fromSq);
  if (!reachable.includes(toSq)) return false;

  // Normalize King-onto-Rook castling pre-moves (e.g. e1->h1 => e1->g1)
  let normalizedTo = toSq;
  if (piece.type === 'k') {
    if (fromSq === 'e1' && toSq === 'h1' && vState.canCastleKingside) normalizedTo = 'g1';
    else if (fromSq === 'e1' && toSq === 'a1' && vState.canCastleQueenside) normalizedTo = 'c1';
    else if (fromSq === 'e8' && toSq === 'h8' && vState.canCastleKingside) normalizedTo = 'g8';
    else if (fromSq === 'e8' && toSq === 'a8' && vState.canCastleQueenside) normalizedTo = 'c8';
  }
  if (normalizedTo === fromSq) return false;

  const promoRank = state.playerColor === 'w' ? 8 : 1;
  const destRank = parseInt(normalizedTo[1], 10);
  const needsPromo = piece.type === 'p' && destRank === promoRank;

  state.premoveQueue.push({
    from: fromSq,
    to: normalizedTo,
    promotion: needsPromo ? 'q' : undefined,
    pieceType: piece.type,
    pieceCode: `${piece.color}${piece.type.toUpperCase()}`
  });
  state.premoveSelectedSq = null;
  state.premoveTargets = [];

  rebuildVirtualPremoveState();
  audio.playPremoveQueue();
  renderBoard();
  renderLiveHeader();
  return true;
}

function commitMove({
  from,
  to,
  promotion,
  isPremove = false,
  isRemote = false,
  syncClocks = null
}) {
  const fenBefore = state.chess.fen();
  let moveObj;
  try {
    moveObj = state.chess.move({ from, to, promotion });
  } catch {
    return null;
  }
  if (!moveObj) return null;

  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }

  const ply = state.moveRecords.length + 1;
  const snapshot = createPositionSnapshot(state.chess, ply, {
    from: moveObj.from,
    to: moveObj.to
  });

  state.positions.push(snapshot);
  state.moveRecords.push({
    ply,
    moveNumber: Math.ceil(ply / 2),
    color: moveObj.color,
    san: moveObj.san,
    uci: `${moveObj.from}${moveObj.to}${moveObj.promotion || ''}`,
    from: moveObj.from,
    to: moveObj.to,
    piece: moveObj.piece,
    captured: moveObj.captured || (moveObj.flags.includes('e') ? 'p' : null),
    promotion: moveObj.promotion || null,
    flags: moveObj.flags || '',
    fenBefore,
    fenAfter: snapshot.fen
  });

  state.viewPly = ply;
  state.selectedSquare = null;
  state.legalTargetsFromSelected = [];
  state.premoveSelectedSq = null;
  state.premoveTargets = [];
  state.analysisResult = null; // Invalidate stale review if new moves occurred

  // Playing a move implicitly clears any pending draw offer on both clients
  if (state.drawOfferSent || state.drawOfferReceived) {
    state.drawOfferSent = false;
    state.drawOfferReceived = false;
    if (state.p2pAlert && state.p2pAlert.type === 'draw-offer') {
      state.p2pAlert = null;
    }
  }

  const over = state.chess.isGameOver();

  if (isRemote && syncClocks && !state.unlimitedTime) {
    if (typeof syncClocks.w === 'number' && Number.isFinite(syncClocks.w)) {
      state.clocksMs.w = Math.max(0, syncClocks.w);
    }
    if (typeof syncClocks.b === 'number' && Number.isFinite(syncClocks.b)) {
      state.clocksMs.b = Math.max(0, syncClocks.b);
    }
    lastClockTickPerf = performance.now();
  } else if (state.matchActive && !state.unlimitedTime) {
    const nowPerf = performance.now();
    if (!isPremove && lastClockTickPerf > 0) {
      const fractionalDt = Math.max(0, nowPerf - lastClockTickPerf);
      state.clocksMs[moveObj.color] = Math.max(0, state.clocksMs[moveObj.color] - fractionalDt);
    }
    lastClockTickPerf = nowPerf;
    if (!over && state.incrementMs > 0) {
      // Apply Fischer increment (e.g. +10s in 15+10 Rapid) on completed local move
      state.clocksMs[moveObj.color] += state.incrementMs;
    }
  }

  // Broadcast local move (including auto-executed premoves!) to 1v1 peer with synced clocks
  if (state.isMultiplayer && !isRemote && state.p2pConnected) {
    multiplayer.send({
      type: 'MOVE',
      from: moveObj.from,
      to: moveObj.to,
      promotion: moveObj.promotion || undefined,
      fen: snapshot.fen,
      san: moveObj.san,
      ply,
      whiteTimeMs: Math.max(0, Math.round(state.clocksMs.w)),
      blackTimeMs: Math.max(0, Math.round(state.clocksMs.b))
    });
  }

  // Publish local move (including auto-executed premoves!) to Supabase Realtime for Ranked matches
  if (state.isRanked && !isRemote && state.rankedMatchId && ranked) {
    ranked.publishMove({
      moveEntry: {
        ply,
        from: moveObj.from,
        to: moveObj.to,
        promotion: moveObj.promotion || null,
        san: moveObj.san,
        color: moveObj.color,
        whiteTimeMs: Math.max(0, Math.round(state.clocksMs.w)),
        blackTimeMs: Math.max(0, Math.round(state.clocksMs.b))
      },
      fen: snapshot.fen,
      turn: state.chess.turn(),
      whiteTimeMs: Math.max(0, Math.round(state.clocksMs.w)),
      blackTimeMs: Math.max(0, Math.round(state.clocksMs.b))
    });
  }

  audio.playForMove(moveObj, {
    inCheck: snapshot.inCheck,
    isGameOver: over,
    isPremove
  });

  if (over) {
    state.premoveQueue = [];
    rebuildVirtualPremoveState();
    concludeGameFromBoardRules();
  } else {
    // If the opponent (bot or 1v1 friend) just completed their move and the player has queued pre-move(s),
    // dequeue ONLY the first pre-move (shift) and validate against the real chess.js board!
    if (
      state.matchActive &&
      moveObj.color !== state.playerColor &&
      state.chess.turn() === state.playerColor &&
      state.premoveQueue.length > 0
    ) {
      const nextPremove = state.premoveQueue.shift();

      const legalNow = state.chess
        .moves({ square: nextPremove.from, verbose: true })
        .filter((m) => m.to === nextPremove.to);

      if (legalNow.length > 0) {
        // Reset clock tick timestamp so ~0ms is deducted for an executed pre-move,
        // while keeping any remaining items in state.premoveQueue intact for subsequent turns!
        lastClockTickPerf = performance.now();
        const needsPromo = legalNow.some((m) => Boolean(m.promotion));
        commitMove({
          from: nextPremove.from,
          to: nextPremove.to,
          promotion: needsPromo ? nextPremove.promotion || 'q' : undefined,
          isPremove: true,
          isRemote: false
        });
        return moveObj;
      }

      // Illegal (check, blocked path, or captured piece) -> flush entire remaining premoveQueue!
      state.premoveQueue = [];
      state.premoveSelectedSq = null;
      state.premoveTargets = [];
    }

    // Keep virtual board state synchronized with current state.chess + any remaining premoveQueue
    rebuildVirtualPremoveState();

    if (!isOnlineHumanMatch() && state.showLiveEval && state.chess.turn() === state.playerColor) {
      updateOptionalLiveEval();
    }
    if (state.matchActive && !isOnlineHumanMatch() && state.chess.turn() !== state.playerColor) {
      triggerAiTurn();
    }
  }

  renderAll();
  scrollMoveListToActive(dom.liveMovesContainer);
  return moveObj;
}

/**
 * Waits until targetTotalMs has elapsed since turnStartPerf while the bot's clock ticks down.
 * Checks every 50ms for match cancellation or <5s strict anti-flag threshold so the bot never flags.
 */
async function waitBotThinkingDelay(targetTotalMs, turnStartPerf, botColor, gen) {
  while (true) {
    if (gen !== matchGeneration || !state.matchActive || state.gameOver) {
      return false;
    }
    const elapsed = performance.now() - turnStartPerf;
    if (elapsed >= targetTotalMs) {
      return true;
    }
    // Strict <5s anti-flag protection: execute move immediately (<= 110ms) if clock drops below 5s
    if (!state.unlimitedTime && state.clocksMs[botColor] < 5000 && elapsed >= 50) {
      return true;
    }
    const stepMs = Math.min(50, Math.max(10, targetTotalMs - elapsed));
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

async function triggerAiTurn() {
  if (!state.matchActive || state.gameOver) return;
  const botColor = state.chess.turn();
  if (botColor === state.playerColor) return;

  const gen = matchGeneration;
  const turnStartPerf = performance.now();
  state.aiThinking = true;
  renderPlayerCards();
  renderLiveHeader();

  try {
    const fen = state.chess.fen();
    const legalVerbose = state.chess.moves({ verbose: true });
    const inCheck = checkIsInCheck(state.chess);
    const lastOpponentMove =
      state.moveRecords.length > 0
        ? state.moveRecords[state.moveRecords.length - 1]
        : null;

    // Pre-estimate thinking window so Stockfish can search deeper inside the bot's thinking window
    const preBudgetMs = computeRealisticBotDelayMs({
      initialTimeMs: state.initialTimeMs,
      incrementMs: state.incrementMs,
      unlimitedTime: state.unlimitedTime,
      botRemainingMs: state.clocksMs[botColor],
      ply: state.moveRecords.length,
      legalMoves: legalVerbose,
      inCheck,
      lastOpponentMove,
      chosenMove: null
    });

    const aiChoice = await engine.getAiMove(fen, state.difficultyLevel, legalVerbose, {
      botRemainingMs: state.clocksMs[botColor],
      unlimitedTime: state.unlimitedTime,
      searchBudgetMs: preBudgetMs
    });

    if (gen !== matchGeneration || !state.matchActive || state.gameOver) return;

    // If the chosen move is an obvious recapture or forced single move, use fast reflex window (~0.4s-1.5s)
    const isObviousRecapture = Boolean(
      lastOpponentMove &&
        lastOpponentMove.captured &&
        aiChoice &&
        aiChoice.to === lastOpponentMove.to
    );
    const targetTotalMs =
      isObviousRecapture || legalVerbose.length <= 1
        ? computeRealisticBotDelayMs({
            initialTimeMs: state.initialTimeMs,
            incrementMs: state.incrementMs,
            unlimitedTime: state.unlimitedTime,
            botRemainingMs: state.clocksMs[botColor],
            ply: state.moveRecords.length,
            legalMoves: legalVerbose,
            inCheck,
            lastOpponentMove,
            chosenMove: aiChoice
          })
        : preBudgetMs;

    const shouldCommit = await waitBotThinkingDelay(
      targetTotalMs,
      turnStartPerf,
      botColor,
      gen
    );
    if (!shouldCommit || gen !== matchGeneration || !state.matchActive || state.gameOver) {
      return;
    }

    state.aiThinking = false;
    if (aiChoice && aiChoice.from && aiChoice.to) {
      if (aiChoice.evalResult) {
        state.liveEvalCache = {
          whiteCp: aiChoice.evalResult.whiteCp,
          whiteMate: aiChoice.evalResult.whiteMate
        };
      }
      commitMove({
        from: aiChoice.from,
        to: aiChoice.to,
        promotion: aiChoice.promotion || 'q'
      });
    }
  } catch (err) {
    if (gen !== matchGeneration) return;
    console.error('AI move failed:', err);
    state.aiThinking = false;
    renderAll();
  }
}

async function updateOptionalLiveEval() {
  if (!state.showLiveEval || state.gameOver || state.activeTab !== 'play') return;
  const gen = matchGeneration;
  const fen = state.chess.fen();
  try {
    const res = await engine.evaluatePosition(fen, { skill: 20, depth: 10, movetime: 140 });
    if (gen !== matchGeneration || state.chess.fen() !== fen) return;
    state.liveEvalCache = { whiteCp: res.whiteCp, whiteMate: res.whiteMate };
    renderEvalBar();
  } catch {
    // Non-fatal
  }
}

/* ==========================================================================
   Game Over Conditions (Checkmate, Draws, Timeout, Resignation)
   ========================================================================== */

function concludeGameFromBoardRules() {
  state.matchActive = false;
  state.aiThinking = false;
  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  if (state.p2pAlert && state.p2pAlert.type === 'draw-offer') {
    state.p2pAlert = null;
  }
  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  const nick = getPlayerNickname();
  const oppName = getOpponentDisplayName();
  const c = state.chess;
  let winner = null;
  let reason = 'draw';
  let title = 'Game Drawn';
  let subtitle = 'Draw';
  let badge = 'DRAW';

  if (c.isCheckmate()) {
    winner = c.turn() === 'w' ? 'b' : 'w';
    reason = 'checkmate';
    const winnerLabel = winner === 'w' ? 'White' : 'Black';
    const playerWon = winner === state.playerColor;
    badge = playerWon ? 'VICTORY' : 'CHECKMATE';
    title = playerWon ? `${nick} Wins!` : isOnlineHumanMatch() ? `${oppName} Wins!` : 'Checkmate';
    subtitle = playerWon
      ? `${nick} (${winnerLabel}) wins by checkmate`
      : `${oppName} (${winnerLabel}) wins by checkmate`;
  } else if (c.isStalemate()) {
    reason = 'stalemate';
    title = 'Stalemate';
    subtitle = 'Game drawn by stalemate';
  } else if (c.isThreefoldRepetition()) {
    reason = 'repetition';
    title = 'Repetition Draw';
    subtitle = 'Game drawn by threefold repetition';
  } else if (c.isInsufficientMaterial()) {
    reason = 'insufficient';
    title = 'Insufficient Material';
    subtitle = 'Neither side has sufficient mating material';
  } else if (c.isDraw()) {
    const halfmoveClock = parseInt(c.fen().split(' ')[4] || '0', 10);
    if (halfmoveClock >= 100) {
      reason = 'fifty_move';
      title = '50-Move Rule';
      subtitle = 'Game drawn by the 50-move rule';
    } else {
      reason = 'draw';
      title = 'Game Drawn';
      subtitle = 'Draw by chess rules';
    }
  }

  const outcome =
    winner === null ? 'draw' : winner === state.playerColor ? 'win' : 'loss';

  state.gameOver = { outcome, winner, title, subtitle, badge };
  audio.playGameOver(outcome);
  showGameOverModal();

  if (state.isRanked) {
    applyRankedGameOverElo(winner || 'draw', reason);
  } else {
    recordUserDailyActivity();
  }
}

function handleFlagTimeout(flaggedColor, { isRemote = false } = {}) {
  if (!state.matchActive || state.gameOver) return;

  if (state.isMultiplayer && !isRemote && state.p2pConnected) {
    multiplayer.send({
      type: 'TIMEOUT',
      flaggedColor
    });
  }

  state.clocksMs[flaggedColor] = 0;
  state.matchActive = false;
  state.aiThinking = false;
  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  if (state.p2pAlert && state.p2pAlert.type === 'draw-offer') {
    state.p2pAlert = null;
  }
  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  const nick = getPlayerNickname();
  const oppName = getOpponentDisplayName();
  const otherColor = flaggedColor === 'w' ? 'b' : 'w';
  const otherLabel = otherColor === 'w' ? 'White' : 'Black';
  const flaggedLabel = flaggedColor === 'w' ? 'White' : 'Black';

  // If opponent only has a lone King, FIDE/Chess.com rules award a draw on timeout
  if (
    hasOnlyLoneKing(state.chess, otherColor) ||
    (!hasMatingMaterial(state.chess, otherColor) && hasOnlyLoneKing(state.chess, otherColor))
  ) {
    state.gameOver = {
      outcome: 'draw',
      winner: null,
      badge: 'TIMEOUT DRAW',
      title: 'Draw on Time',
      subtitle: `${flaggedLabel} ran out of time against insufficient material`
    };
    audio.playGameOver('draw');
  } else {
    const playerWon = otherColor === state.playerColor;
    state.gameOver = {
      outcome: playerWon ? 'win' : 'loss',
      winner: otherColor,
      badge: 'TIME OUT',
      title: playerWon
        ? `${nick} Won on Time!`
        : isOnlineHumanMatch()
          ? `${oppName} Won on Time!`
          : 'Time Out',
      subtitle: playerWon
        ? isOnlineHumanMatch()
          ? `${oppName} flagged — ${nick} (${otherLabel}) wins on time`
          : `${nick} (${otherLabel}) wins on time`
        : `${nick} flagged — ${oppName} wins on time`
    };
    audio.playGameOver(playerWon ? 'win' : 'loss');
  }

  renderAll();
  showGameOverModal();

  if (state.isRanked) {
    applyRankedGameOverElo(state.gameOver.winner || 'draw', 'timeout', {
      isRemoteTrigger: isRemote
    });
  } else {
    recordUserDailyActivity();
  }
}

function handleResign({ isRemote = false, resignedColor = null } = {}) {
  if (!state.matchActive || state.gameOver) return;

  const loserColor = isRemote
    ? resignedColor || (state.playerColor === 'w' ? 'b' : 'w')
    : state.playerColor;
  const winnerColor = loserColor === 'w' ? 'b' : 'w';
  const winnerLabel = winnerColor === 'w' ? 'White' : 'Black';
  const playerWon = winnerColor === state.playerColor;

  if (state.isMultiplayer && !isRemote && state.p2pConnected) {
    multiplayer.send({
      type: 'RESIGN',
      color: state.playerColor
    });
  }

  state.matchActive = false;
  state.aiThinking = false;
  state.drawOfferSent = false;
  state.drawOfferReceived = false;
  if (state.p2pAlert && state.p2pAlert.type === 'draw-offer') {
    state.p2pAlert = null;
  }
  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  const nick = getPlayerNickname();
  const oppName = getOpponentDisplayName();

  if (playerWon) {
    state.gameOver = {
      outcome: 'win',
      winner: winnerColor,
      badge: 'VICTORY',
      title: `${oppName} Resigned!`,
      subtitle: `${nick} (${winnerLabel}) wins by resignation`
    };
    audio.playGameOver('win');
  } else {
    state.gameOver = {
      outcome: 'loss',
      winner: winnerColor,
      badge: 'RESIGNATION',
      title: `${nick} Resigned`,
      subtitle: `${oppName} (${winnerLabel}) wins by resignation`
    };
    audio.playGameOver('loss');
  }

  renderAll();
  showGameOverModal();

  if (state.isRanked) {
    applyRankedGameOverElo(winnerColor, 'resignation', {
      isRemoteTrigger: isRemote
    });
  } else {
    recordUserDailyActivity();
  }
}

function syncGameOverModalButtons() {
  if (dom.gameoverEloPill) {
    if (state.isRanked && state.rankedEloSummary) {
      const s = state.rankedEloSummary;
      dom.gameoverEloPill.textContent = s.formatted;
      dom.gameoverEloPill.classList.remove('hidden', 'elo-gain', 'elo-loss', 'elo-neutral');
      if (s.delta > 0) {
        dom.gameoverEloPill.classList.add('elo-gain');
      } else if (s.delta < 0) {
        dom.gameoverEloPill.classList.add('elo-loss');
      } else {
        dom.gameoverEloPill.classList.add('elo-neutral');
      }
    } else {
      dom.gameoverEloPill.classList.add('hidden');
      dom.gameoverEloPill.classList.remove('elo-gain', 'elo-loss', 'elo-neutral');
    }
  }

  if (dom.btnGameoverNew) {
    dom.btnGameoverNew.textContent = state.isRanked ? 'Find Next Ranked Match' : 'New Match';
  }

  if (!dom.btnGameoverRematch) return;
  const canRematch = Boolean(
    state.gameOver &&
      ((state.isMultiplayer && state.p2pConnected) || (state.isRanked && state.rankedMatchId))
  );
  dom.btnGameoverRematch.classList.toggle('hidden', !canRematch);
  if (canRematch) {
    dom.btnGameoverRematch.disabled = state.rematchOfferSent;
    dom.btnGameoverRematch.textContent = state.rematchOfferReceived
      ? '✓ Accept Rematch (Swap Colors)'
      : state.rematchOfferSent
        ? 'Rematch Sent...'
        : '↻ Rematch (Swap Colors)';
  }
}

function showGameOverModal() {
  if (!state.gameOver) return;
  dom.gameoverBadge.textContent = state.gameOver.badge;
  dom.gameoverTitle.textContent = state.gameOver.title;
  dom.gameoverSubtitle.textContent = state.gameOver.subtitle;
  dom.btnGameoverAnalyze.disabled = state.moveRecords.length === 0;
  syncGameOverModalButtons();
  dom.gameoverOverlay.classList.remove('hidden');
}

/* ==========================================================================
   Post-Game Analysis (Chess.com Style Game Review)
   ========================================================================== */

async function launchGameReview() {
  // Fair-play guard: during an active online match (Ranked or 1v1 Friend), wait until match concludes
  if (isOnlineHumanMatch() && state.matchActive && !state.gameOver) {
    showTemporaryP2PInfoAlert(
      'Finish the live match first to unlock Coach Levy Game Review!'
    );
    return;
  }

  dom.gameoverOverlay.classList.add('hidden');

  // If Stockfish match is still actively running, end clocks/live play cleanly so review can inspect freely
  if (state.matchActive && !state.gameOver) {
    state.matchActive = false;
    state.aiThinking = false;
    clearPremoveQueue({ render: false, playSound: false });
    stopClockLoop();
    engine.abortActiveTasks();
    state.gameOver = {
      outcome: 'draw',
      winner: null,
      badge: 'ANALYSIS',
      title: 'Match Ended for Review',
      subtitle: 'Switched to post-game analysis'
    };
  }

  switchTab('analysis');

  if (state.moveRecords.length === 0) {
    renderAnalysisPanel();
    return;
  }

  // If already analyzed for this exact move list, just display it
  if (state.analysisResult && state.analysisResult.moves.length === state.moveRecords.length) {
    renderAll();
    return;
  }

  state.analysisRunning = true;
  state.analysisPartialEvals = [];
  state.analysisResult = null;
  const totalPositions = state.positions.length;
  dom.analysisProgressCard.classList.remove('hidden');
  dom.analysisProgressCard.classList.add('is-active');
  dom.analysisProgressFill.style.width = '3%';
  dom.analysisProgressPct.textContent = '0%';
  dom.analysisProgressText.textContent = `Analyzing position 1 / ${totalPositions} (Stockfish WASM)...`;
  dom.accWhiteVal.textContent = '...';
  dom.accBlackVal.textContent = '...';
  renderAll();

  try {
    const result = await engine.analyzeFullGame({
      positions: state.positions,
      moves: state.moveRecords,
      uciToSanHelper: convertUciToSan,
      pvToSanHelper: convertPvToSan,
      sacrificeEvaluator: evaluateMoveSacrifice,
      onProgress({
        current,
        total,
        percent,
        depth,
        partialPositionEvals
      }) {
        const engineLabel = depth > 0 ? `Stockfish d${depth}` : 'Stockfish WASM';
        dom.analysisProgressFill.style.width = `${Math.max(3, percent)}%`;
        dom.analysisProgressPct.textContent = `${percent}%`;
        dom.analysisProgressText.textContent = `Analyzing position ${Math.min(
          current,
          total
        )} / ${total} (${engineLabel})...`;

        if (Array.isArray(partialPositionEvals) && partialPositionEvals.length >= 2) {
          state.analysisPartialEvals = partialPositionEvals;
          renderAdvantageGraph(partialPositionEvals, total);
        }
      }
    });

    state.analysisRunning = false;
    state.analysisPartialEvals = [];
    dom.analysisProgressCard.classList.remove('is-active');
    dom.analysisProgressCard.classList.add('hidden');

    if (!result || result.aborted) return;

    state.analysisResult = result;
    // Persist Stockfish Post-Game Analysis accuracies to Supabase matches row when applicable
    const accMatchId =
      (state.isRanked && state.rankedMatchId) || state.historyReviewMatchMeta?.matchId || null;
    if (accMatchId && ranked && result.accuracy) {
      ranked
        .saveMatchAccuracy(accMatchId, {
          whiteAccuracy: result.accuracy.w,
          blackAccuracy: result.accuracy.b
        })
        .catch(() => {});
    }
    // Automatically unlock `first_brilliant` achievement when player scored a Brilliant (!!) move
    if (!state.isSampleGame && Array.isArray(result.moves)) {
      const playerHadBrilliant = result.moves.some(
        (m) => m.color === state.playerColor && m.classification?.key === 'brilliant'
      );
      if (playerHadBrilliant) {
        unlockAchievementBadges(['first_brilliant']);
      }
    }
    // Jump to move 1 (or keep user's current viewPly if they already clicked around)
    if (state.viewPly === 0 && state.moveRecords.length > 0) {
      state.viewPly = state.moveRecords.length;
    }
    renderAll();
    scrollMoveListToActive(dom.analysisMovesContainer);
  } catch (err) {
    console.error('Post-game analysis error:', err);
    state.analysisRunning = false;
    dom.analysisProgressCard.classList.remove('is-active');
    dom.analysisProgressText.textContent = 'Analysis failed — please reload and try again.';
  }
}

function loadSampleOperaGame() {
  audio.ensureContext();
  if (state.p2pConnected || state.p2pHostingWaiting || state.p2pCreatingRoom || state.p2pJoining) {
    teardownP2PSession({ notifyPeer: true });
  }
  if (ranked && state.rankedSearching) {
    handleCancelRankedQueue();
  }
  if (ranked && state.isRanked) {
    ranked.leaveActiveMatchChannel();
  }
  state.isRanked = false;
  state.rankedMatchId = null;
  state.rankedEloSummary = null;
  state.p2pAlert = null;
  resetBoardState({
    playerColor: 'w',
    level: 8,
    seconds: 0,
    startActive: false,
    isMultiplayer: false,
    isRanked: false
  });
  state.isSampleGame = true;

  for (const san of OPERA_GAME_MOVES) {
    const fenBefore = state.chess.fen();
    const moveObj = state.chess.move(san);
    if (!moveObj) break;
    const ply = state.moveRecords.length + 1;
    const snap = createPositionSnapshot(state.chess, ply, {
      from: moveObj.from,
      to: moveObj.to
    });
    state.positions.push(snap);
    state.moveRecords.push({
      ply,
      moveNumber: Math.ceil(ply / 2),
      color: moveObj.color,
      san: moveObj.san,
      uci: `${moveObj.from}${moveObj.to}${moveObj.promotion || ''}`,
      from: moveObj.from,
      to: moveObj.to,
      piece: moveObj.piece,
      captured: moveObj.captured || (moveObj.flags.includes('e') ? 'p' : null),
      promotion: moveObj.promotion || null,
      flags: moveObj.flags || '',
      fenBefore,
      fenAfter: snap.fen
    });
  }

  state.gameOver = {
    outcome: 'win',
    winner: 'w',
    badge: 'FAMOUS BRILLIANCY',
    title: 'Morphy vs. Duke & Count (1858)',
    subtitle: 'White wins by checkmate (17. Rd8#)'
  };
  state.viewPly = 1;
  launchGameReview();
}

/* ==========================================================================
   Navigation & Keyboard Shortcuts
   ========================================================================== */

function setViewPly(targetPly, playSound = false) {
  const maxPly = state.positions.length - 1;
  const clamped = Math.max(0, Math.min(maxPly, targetPly));
  if (clamped === state.viewPly) return;

  const movingForwardOne = clamped === state.viewPly + 1;
  if (state.drag && state.drag.active) {
    releaseActiveDragState();
  }
  state.viewPly = clamped;
  state.selectedSquare = null;
  state.legalTargetsFromSelected = [];
  state.customArrows = [];
  if (state.rightDrag) {
    state.rightDrag.active = false;
    state.rightDrag.fromSq = null;
    state.rightDrag.toSq = null;
  }

  if (playSound) {
    if (movingForwardOne && clamped >= 1) {
      const rec = state.moveRecords[clamped - 1];
      const snap = state.positions[clamped];
      audio.playForMove(rec, { inCheck: snap.inCheck, isGameOver: false });
    } else {
      audio.playMove();
    }
  }

  renderAll();
  if (state.activeTab === 'analysis') {
    scrollMoveListToActive(dom.analysisMovesContainer);
  } else if (state.activeTab === 'play') {
    scrollMoveListToActive(dom.liveMovesContainer);
  }
}

function jumpToNextKeyMove() {
  if (!state.analysisResult || state.analysisResult.moves.length === 0) return;
  const keyTypes = new Set(['brilliant', 'great', 'inaccuracy', 'mistake', 'blunder']);
  const moves = state.analysisResult.moves;

  for (let offset = 1; offset <= moves.length; offset++) {
    const idx = (state.viewPly - 1 + offset + moves.length) % moves.length;
    if (keyTypes.has(moves[idx].classification.key)) {
      setViewPly(moves[idx].ply, true);
      return;
    }
  }
}

function scrollMoveListToActive(containerEl) {
  if (!containerEl) return;
  // Never call scrollIntoView() — update ONLY containerEl.scrollTop internally
  // so mobile viewports never auto-scroll down to the move history table!
  if (state.viewPly >= state.moveRecords.length) {
    containerEl.scrollTop = containerEl.scrollHeight;
    return;
  }
  const activeCell = containerEl.querySelector('.move-cell.active-ply');
  if (!activeCell) return;

  const containerRect = containerEl.getBoundingClientRect();
  const cellRect = activeCell.getBoundingClientRect();
  if (containerRect.height <= 0) return;

  const cellTopInScroll = cellRect.top - containerRect.top + containerEl.scrollTop;
  const cellBottomInScroll = cellTopInScroll + cellRect.height;

  if (cellTopInScroll < containerEl.scrollTop) {
    containerEl.scrollTop = Math.max(0, cellTopInScroll - 6);
  } else if (cellBottomInScroll > containerEl.scrollTop + containerEl.clientHeight) {
    containerEl.scrollTop = cellBottomInScroll - containerEl.clientHeight + 6;
  }
}

/* ==========================================================================
   Board Rendering, SVG Arrows & Pointer Drag-and-Drop
   ========================================================================== */

function getViewedBoardMatrix() {
  const snap = state.positions[state.viewPly] || state.positions[0];
  const temp = new Chess(snap.fen);
  return { snap, board: temp.board() };
}

function squareFromRowCol(visualRow, visualCol) {
  const fileIdx = state.orientation === 'w' ? visualCol : 7 - visualCol;
  const rankNum = state.orientation === 'w' ? 8 - visualRow : visualRow + 1;
  return `${FILES[fileIdx]}${rankNum}`;
}

function squareCenterClientPoint(sq, rect) {
  const file = sq.charCodeAt(0) - 97;
  const rank = parseInt(sq[1], 10) - 1;
  const col = state.orientation === 'w' ? file : 7 - file;
  const row = state.orientation === 'w' ? 7 - rank : rank;
  const sqW = rect.width / 8;
  const sqH = rect.height / 8;
  return {
    x: rect.left + (col + 0.5) * sqW,
    y: rect.top + (row + 0.5) * sqH
  };
}

function squareFromClientPoint(clientX, clientY, cachedRect = null, edgeMarginPx = 0) {
  const rect =
    cachedRect && cachedRect.width > 0 ? cachedRect : dom.board.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  if (
    clientX < rect.left - edgeMarginPx ||
    clientX >= rect.right + edgeMarginPx ||
    clientY < rect.top - edgeMarginPx ||
    clientY >= rect.bottom + edgeMarginPx
  ) {
    return null;
  }

  const clampedX = Math.min(rect.right - 0.5, Math.max(rect.left, clientX));
  const clampedY = Math.min(rect.bottom - 0.5, Math.max(rect.top, clientY));
  const col = Math.min(7, Math.max(0, Math.floor(((clampedX - rect.left) / rect.width) * 8)));
  const row = Math.min(7, Math.max(0, Math.floor(((clampedY - rect.top) / rect.height) * 8)));
  return squareFromRowCol(row, col);
}

/**
 * Forgiving mobile touch target helper: finds the closest valid target square
 * within `maxRadiusPx` of the touch point so slightly off-edge taps still register cleanly.
 */
function findNearestTargetSquare(clientX, clientY, rect, candidateSquares, maxRadiusPx) {
  if (!candidateSquares || candidateSquares.length === 0 || rect.width <= 0) return null;
  let bestSq = null;
  let bestDistSq = maxRadiusPx * maxRadiusPx;

  for (const cand of candidateSquares) {
    const center = squareCenterClientPoint(cand, rect);
    const dx = clientX - center.x;
    const dy = clientY - center.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      bestSq = cand;
    }
  }
  return bestSq;
}

/**
 * Updates selection, legal-move dots/rings, pre-move highlights, and drag classes IN-PLACE
 * on the existing 64 `.square` DOM nodes without calling `innerHTML = ''` (preventing touch
 * pointer-target detachment and layout thrashing on mobile browsers).
 */
function syncBoardInteractiveHighlights() {
  if (dom.board.children.length !== 64) {
    renderBoard();
    return;
  }

  const interactive = canUserMoveNow();
  const canPremove = canUserQueuePremoveNow();
  const shouldShowVirtual = Boolean(canPremove && state.premoveQueue.length > 0);
  if (
    !shouldShowVirtual &&
    dom.board.querySelector(
      '.piece-premove-preview, .piece-premove-origin-ghost, .sq-premove-ring, .sq-premove-badge'
    )
  ) {
    renderBoard();
    return;
  }

  const legalMap = new Map();
  for (const m of state.legalTargetsFromSelected) {
    if (!legalMap.has(m.to)) {
      legalMap.set(m.to, m);
    }
  }

  const vState = canPremove ? ensureVirtualPremoveState() : null;
  const highlightedPremoveSquares =
    shouldShowVirtual && vState ? vState.highlightedSquares : null;
  const premoveTargetSet = new Set(state.premoveTargets);
  const activeTurn = state.chess.turn();

  for (let i = 0; i < 64; i++) {
    const sqEl = dom.board.children[i];
    const sq = sqEl.dataset.square;
    const pieceColor = sqEl.dataset.pieceColor || '';
    const hasPiece = pieceColor.length > 0;

    const isPremoveSq = Boolean(
      highlightedPremoveSquares && highlightedPremoveSquares.has(sq)
    );
    const isPremoveSelected = Boolean(canPremove && state.premoveSelectedSq === sq);
    const isSelected = state.selectedSquare === sq;

    const targetMove = legalMap.get(sq);
    const isLegalCapture = Boolean(
      targetMove && (targetMove.captured || (targetMove.flags && targetMove.flags.includes('e')))
    );
    const isLegalMove = Boolean(targetMove && !isLegalCapture);

    const isPremoveTarget = Boolean(!targetMove && canPremove && premoveTargetSet.has(sq));
    const isPremoveCapture = Boolean(isPremoveTarget && hasPiece);
    const isPremoveEmpty = Boolean(isPremoveTarget && !hasPiece);

    const isDraggingOrigin = Boolean(
      state.drag.active && state.drag.originSq === sq && state.drag.ghostVisible
    );
    const isHoverTarget = Boolean(
      state.drag.active &&
        state.drag.hoverSq === sq &&
        (targetMove || (state.drag.isPremoveDrag && premoveTargetSet.has(sq)))
    );

    const canInteract = Boolean(
      targetMove ||
        isPremoveTarget ||
        (hasPiece &&
          ((interactive && pieceColor === activeTurn) ||
            (canPremove && pieceColor === state.playerColor)))
    );

    sqEl.classList.toggle('sq-premove', isPremoveSq);
    sqEl.classList.toggle('sq-premove-selected', isPremoveSelected);
    sqEl.classList.toggle('sq-selected', isSelected);
    sqEl.classList.toggle('sq-legal-capture', isLegalCapture);
    sqEl.classList.toggle('sq-legal-move', isLegalMove);
    sqEl.classList.toggle('sq-premove-capture', isPremoveCapture);
    sqEl.classList.toggle('sq-premove-move', isPremoveEmpty);
    sqEl.classList.toggle('dragging-origin', isDraggingOrigin);
    sqEl.classList.toggle('sq-hover-target', isHoverTarget);
    sqEl.classList.toggle('sq-puzzle-hint', Boolean(state.isPuzzleMode && state.puzzle.hintSquare === sq));
    sqEl.classList.toggle('can-interact', canInteract);
  }
}

function renderBoard() {
  const { snap, board } = getViewedBoardMatrix();
  const legalMap = new Map();
  for (const m of state.legalTargetsFromSelected) {
    if (!legalMap.has(m.to)) {
      legalMap.set(m.to, m);
    }
  }

  // Determine on-board classification badge if in Analysis Mode at viewPly >= 1
  let reviewedMove = null;
  if (
    state.activeTab === 'analysis' &&
    state.analysisResult &&
    state.viewPly >= 1 &&
    state.analysisResult.moves[state.viewPly - 1]
  ) {
    reviewedMove = state.analysisResult.moves[state.viewPly - 1];
  }

  const interactive = canUserMoveNow();
  const canPremove = canUserQueuePremoveNow();
  const showVirtualPremoves = Boolean(canPremove && state.premoveQueue.length > 0);
  const vState = showVirtualPremoves ? ensureVirtualPremoveState() : null;
  const premoveTargetSet = new Set(state.premoveTargets);
  const frag = document.createDocumentFragment();

  for (let vRow = 0; vRow < 8; vRow++) {
    for (let vCol = 0; vCol < 8; vCol++) {
      const sq = squareFromRowCol(vRow, vCol);
      const fileIdx = sq.charCodeAt(0) - 97;
      const rankNum = parseInt(sq[1], 10);
      const boardRow = 8 - rankNum;
      const boardCol = fileIdx;
      const realPiece = board[boardRow][boardCol];
      const displayPiece = showVirtualPremoves
        ? vState.virtualMap.get(sq) || null
        : realPiece;

      const isLight = (fileIdx + rankNum) % 2 === 1;
      const sqEl = document.createElement('div');
      sqEl.className = `square ${isLight ? 'sq-light' : 'sq-dark'}`;
      sqEl.dataset.square = sq;
      sqEl.dataset.pieceColor = displayPiece ? displayPiece.color : '';
      sqEl.setAttribute('role', 'gridcell');

      if (snap.lastMove && (snap.lastMove.from === sq || snap.lastMove.to === sq)) {
        sqEl.classList.add('sq-last-move');
      }
      if (showVirtualPremoves && vState.highlightedSquares.has(sq)) {
        sqEl.classList.add('sq-premove');
      }
      if (canPremove && state.premoveSelectedSq === sq) {
        sqEl.classList.add('sq-premove-selected');
      }
      if (state.selectedSquare === sq) {
        sqEl.classList.add('sq-selected');
      }
      if (state.isPuzzleMode && state.puzzle.hintSquare === sq) {
        sqEl.classList.add('sq-puzzle-hint');
      }
      if (snap.kingInCheckSq === sq) {
        sqEl.classList.add('sq-check');
      }

      const targetMove = legalMap.get(sq);
      if (targetMove) {
        const isCapture = Boolean(
          targetMove.captured || (targetMove.flags && targetMove.flags.includes('e'))
        );
        sqEl.classList.add(isCapture ? 'sq-legal-capture' : 'sq-legal-move');
        sqEl.classList.add('can-interact');
      } else if (canPremove && premoveTargetSet.has(sq)) {
        sqEl.classList.add(displayPiece ? 'sq-premove-capture' : 'sq-premove-move');
        sqEl.classList.add('can-interact');
      }

      if (state.drag.active && state.drag.originSq === sq && state.drag.ghostVisible) {
        sqEl.classList.add('dragging-origin');
      }
      if (
        state.drag.active &&
        state.drag.hoverSq === sq &&
        (targetMove || (state.drag.isPremoveDrag && premoveTargetSet.has(sq)))
      ) {
        sqEl.classList.add('sq-hover-target');
      }

      // Rank label on left column
      if (vCol === 0) {
        const rSpan = document.createElement('span');
        rSpan.className = 'coord-label coord-rank';
        rSpan.textContent = String(rankNum);
        sqEl.appendChild(rSpan);
      }

      // File label on bottom row
      if (vRow === 7) {
        const fSpan = document.createElement('span');
        fSpan.className = 'coord-label coord-file';
        fSpan.textContent = FILES[fileIdx];
        sqEl.appendChild(fSpan);
      }

      if (displayPiece) {
        const code = `${displayPiece.color}${displayPiece.type.toUpperCase()}`;
        const isMovedPreview = Boolean(showVirtualPremoves && displayPiece.movedByPremove);
        if (
          (interactive && displayPiece.color === state.chess.turn()) ||
          (canPremove && displayPiece.color === state.playerColor)
        ) {
          sqEl.classList.add('can-interact');
        }
        if (isMovedPreview) {
          const ringEl = document.createElement('span');
          ringEl.className = 'sq-premove-ring';
          ringEl.setAttribute('aria-hidden', 'true');
          sqEl.appendChild(ringEl);
          sqEl.appendChild(createPieceSvgEl(code, 'piece-svg piece-premove-preview'));
        } else {
          sqEl.appendChild(createPieceSvgEl(code, 'piece-svg'));
        }
      } else if (
        showVirtualPremoves &&
        realPiece &&
        realPiece.color === state.playerColor
      ) {
        // Dim/ghost the piece on its vacated original square so the player sees both origin and target
        const originCode = `${realPiece.color}${realPiece.type.toUpperCase()}`;
        sqEl.appendChild(
          createPieceSvgEl(originCode, 'piece-svg piece-premove-origin-ghost')
        );
      }

      // Multi-premove sequential queue index badge (1, 2, 3...) when > 1 pre-moves are queued
      if (
        showVirtualPremoves &&
        state.premoveQueue.length > 1 &&
        vState.stepBadgesBySquare.has(sq)
      ) {
        const steps = vState.stepBadgesBySquare.get(sq);
        const stepBadge = document.createElement('span');
        stepBadge.className = 'sq-premove-badge';
        stepBadge.setAttribute('aria-hidden', 'true');
        stepBadge.textContent = steps.join(',');
        sqEl.appendChild(stepBadge);
      }

      // On-square Chess.com-style classification badge
      if (reviewedMove && reviewedMove.to === sq) {
        const badge = document.createElement('span');
        const cls = reviewedMove.classification;
        badge.className = `sq-cls-badge cls-${cls.key}`;
        badge.textContent = cls.symbol;
        sqEl.appendChild(badge);
      }

      frag.appendChild(sqEl);
    }
  }

  dom.board.innerHTML = '';
  dom.board.appendChild(frag);
  renderBoardArrows();
}

/**
 * Draws crisp SVG tactical arrows on the chessboard (viewBox="0 0 800 800"), properly
 * handling board flip (`state.orientation === 'b'`):
 * - In Analysis / Review mode:
 *   1) Green arrow (#22c55e) for Stockfish's bestMove (`pv[0]`)
 *   2) Red arrow (#ef4444) for the played move if it was a Mistake or Blunder
 *      (amber #eab308 for Inaccuracy when different from best)
 *   3) Purple/Cyan follow-up arrow (#a855f7) for the next move in Stockfish's PV (`pv[1]`)
 *      so multi-move tactics are immediately visible on the board
 * - In any mode: custom user right-click drag arrows (cleared on left-click)
 */
function renderBoardArrows() {
  if (!dom.arrowsSvg) return;
  dom.arrowsSvg.innerHTML = '';

  const arrows = [];

  if (state.activeTab === 'analysis' && state.analysisResult) {
    if (state.viewPly === 0) {
      const startEv = state.analysisResult.positionEvals[0];
      const startPv = Array.isArray(startEv?.pv) ? startEv.pv : [];
      const startBest = startEv?.bestMove || startPv[0] || null;
      const startFollowUp = startPv.length > 1 ? startPv[1] : null;

      if (startBest && startBest.length >= 4) {
        arrows.push({
          from: startBest.slice(0, 2),
          to: startBest.slice(2, 4),
          color: '#22c55e',
          opacity: 0.88,
          shaftHalf: 9
        });
      }
      if (
        startFollowUp &&
        startFollowUp.length >= 4 &&
        startFollowUp.slice(0, 4) !== (startBest ? startBest.slice(0, 4) : '')
      ) {
        arrows.push({
          from: startFollowUp.slice(0, 2),
          to: startFollowUp.slice(2, 4),
          color: '#a855f7',
          opacity: 0.78,
          shaftHalf: 7.5
        });
      }
    } else {
      const mv = state.analysisResult.moves[state.viewPly - 1];
      if (mv) {
        const clsKey = mv.classification.key;
        const bestUci = mv.bestMoveUci || (Array.isArray(mv.bestPvUci) ? mv.bestPvUci[0] : null);
        const followUpUci =
          mv.bestFollowUpUci ||
          (Array.isArray(mv.bestPvUci) && mv.bestPvUci.length > 1 ? mv.bestPvUci[1] : null) ||
          (Array.isArray(mv.afterPvUci) && mv.afterPvUci.length > 0 ? mv.afterPvUci[0] : null);

        const playedFromTo = `${mv.from}${mv.to}`;
        const bestFromTo = bestUci && bestUci.length >= 4 ? bestUci.slice(0, 4) : null;
        const followFromTo =
          followUpUci && followUpUci.length >= 4 ? followUpUci.slice(0, 4) : null;

        // Brilliant (!!): draw full multi-move tactical PV1 sequence on the board
        if (clsKey === 'brilliant' && Array.isArray(mv.bestPvUci) && mv.bestPvUci.length > 0) {
          const brilliantPalette = [
            { color: '#06b6d4', opacity: 0.94, shaftHalf: 9.5 }, // 1. Brilliant sacrifice
            { color: '#f43f5e', opacity: 0.84, shaftHalf: 7.5 }, // 2. Opponent best reply / acceptance
            { color: '#22d3ee', opacity: 0.9, shaftHalf: 8.5 },  // 3. Punishing tactical strike
            { color: '#a855f7', opacity: 0.76, shaftHalf: 6.5 }, // 4. Forced defense
            { color: '#22c55e', opacity: 0.86, shaftHalf: 7.5 }  // 5. Decisive / mate finisher
          ];
          const seenPairs = new Set();
          const maxSteps = Math.min(mv.bestPvUci.length, brilliantPalette.length);
          for (let stepIdx = 0; stepIdx < maxSteps; stepIdx++) {
            const uciStep = mv.bestPvUci[stepIdx];
            if (!uciStep || uciStep.length < 4) continue;
            const pairKey = uciStep.slice(0, 4);
            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);
            const style = brilliantPalette[stepIdx];
            arrows.push({
              from: pairKey.slice(0, 2),
              to: pairKey.slice(2, 4),
              color: style.color,
              opacity: style.opacity,
              shaftHalf: style.shaftHalf,
              stepBadge: stepIdx + 1
            });
          }
        } else {
          // 1) Red arrow (#ef4444) for played Mistake or Blunder (amber for Inaccuracy)
          if (clsKey === 'mistake' || clsKey === 'blunder') {
            arrows.push({
              from: mv.from,
              to: mv.to,
              color: '#ef4444',
              opacity: 0.82,
              shaftHalf: 7.5
            });
          } else if (clsKey === 'inaccuracy' && bestFromTo && bestFromTo !== playedFromTo) {
            arrows.push({
              from: mv.from,
              to: mv.to,
              color: '#eab308',
              opacity: 0.72,
              shaftHalf: 7
            });
          }

          // 2) Green arrow (#22c55e) for Stockfish's bestMove (pv[0])
          if (bestFromTo) {
            arrows.push({
              from: bestFromTo.slice(0, 2),
              to: bestFromTo.slice(2, 4),
              color: '#22c55e',
              opacity: 0.9,
              shaftHalf: 9
            });
          }

          // 3) Purple follow-up arrow (#a855f7) for the next move in Stockfish's PV (pv[1])
          if (
            followFromTo &&
            followFromTo !== bestFromTo &&
            followFromTo !== playedFromTo
          ) {
            arrows.push({
              from: followFromTo.slice(0, 2),
              to: followFromTo.slice(2, 4),
              color: '#a855f7',
              opacity: 0.78,
              shaftHalf: 7.5
            });
          }
        }
      }
    }
  }

  // 4) Custom user right-click drag arrows (available in Live & Analysis modes)
  if (Array.isArray(state.customArrows)) {
    for (const cArr of state.customArrows) {
      if (cArr && cArr.from && cArr.to && cArr.from !== cArr.to) {
        arrows.push({
          from: cArr.from,
          to: cArr.to,
          color: cArr.color || '#f59e0b',
          opacity: 0.86,
          shaftHalf: 8.5
        });
      }
    }
  }

  // 5) Live right-click drag preview arrow while holding right mouse button
  if (
    state.rightDrag &&
    state.rightDrag.active &&
    state.rightDrag.fromSq &&
    state.rightDrag.toSq &&
    state.rightDrag.fromSq !== state.rightDrag.toSq
  ) {
    arrows.push({
      from: state.rightDrag.fromSq,
      to: state.rightDrag.toSq,
      color: '#f59e0b',
      opacity: 0.6,
      shaftHalf: 8.5
    });
  }

  if (arrows.length === 0) return;

  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <filter id="arrow-shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="#000000" flood-opacity="0.45"/>
    </filter>
  `;
  dom.arrowsSvg.appendChild(defs);

  for (const arr of arrows) {
    const poly = buildArrowPolygonElement(arr);
    if (poly) dom.arrowsSvg.appendChild(poly);
    if (arr.stepBadge) {
      const badge = buildArrowStepBadgeElement(arr);
      if (badge) dom.arrowsSvg.appendChild(badge);
    }
  }
}

function buildArrowStepBadgeElement({ from, to, color, stepBadge }) {
  if (!from || !to || from === to || !stepBadge) return null;
  const p1 = sqToSvgCenter(from);
  const p2 = sqToSvgCenter(to);
  const mx = p1.x + (p2.x - p1.x) * 0.56;
  const my = p1.y + (p2.y - p1.y) * 0.56;

  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.setAttribute('filter', 'url(#arrow-shadow)');

  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  circle.setAttribute('cx', mx.toFixed(1));
  circle.setAttribute('cy', my.toFixed(1));
  circle.setAttribute('r', '14');
  circle.setAttribute('fill', '#0f172a');
  circle.setAttribute('stroke', color);
  circle.setAttribute('stroke-width', '3');
  g.appendChild(circle);

  const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  txt.setAttribute('x', mx.toFixed(1));
  txt.setAttribute('y', (my + 5).toFixed(1));
  txt.setAttribute('text-anchor', 'middle');
  txt.setAttribute('fill', '#ffffff');
  txt.setAttribute('font-size', '15');
  txt.setAttribute('font-weight', '800');
  txt.setAttribute('font-family', 'Inter, system-ui, sans-serif');
  txt.textContent = String(stepBadge);
  g.appendChild(txt);

  return g;
}

function sqToSvgCenter(sq) {
  const file = sq.charCodeAt(0) - 97;
  const rank = parseInt(sq[1], 10) - 1;
  const col = state.orientation === 'w' ? file : 7 - file;
  const row = state.orientation === 'w' ? 7 - rank : rank;
  return { x: col * 100 + 50, y: row * 100 + 50 };
}

function buildArrowPolygonElement({ from, to, color, opacity = 0.85, shaftHalf = 8.5 }) {
  if (!from || !to || from === to) return null;
  const p1 = sqToSvgCenter(from);
  const p2 = sqToSvgCenter(to);

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 10) return null;

  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const startOffset = 20;
  const endOffset = 5;
  const headLen = 34;
  const headHalf = 21;

  const sx = p1.x + ux * startOffset;
  const sy = p1.y + uy * startOffset;
  const tx = p2.x - ux * endOffset;
  const ty = p2.y - uy * endOffset;
  const bx = tx - ux * headLen;
  const by = ty - uy * headLen;

  const pts = [
    [sx + px * shaftHalf, sy + py * shaftHalf],
    [bx + px * shaftHalf, by + py * shaftHalf],
    [bx + px * headHalf, by + py * headHalf],
    [tx, ty],
    [bx - px * headHalf, by - py * headHalf],
    [bx - px * shaftHalf, by - py * shaftHalf],
    [sx - px * shaftHalf, sy - py * shaftHalf]
  ]
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');

  const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  polygon.setAttribute('points', pts);
  polygon.setAttribute('fill', color);
  polygon.setAttribute('fill-opacity', String(opacity));
  polygon.setAttribute('filter', 'url(#arrow-shadow)');
  return polygon;
}

/* ==========================================================================
   Pointer Drag-and-Drop & Click-to-Move Handlers (60fps Mobile + Desktop)
   ========================================================================== */

function setupBoardInteractions() {
  dom.board.addEventListener('pointerdown', onBoardPointerDown, { passive: false });
  window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
  window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
  window.addEventListener('pointercancel', onWindowPointerCancel, { passive: true });
  dom.board.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  // Prevent touch drag on the chessboard from scrolling the page or triggering iOS pull-to-refresh
  dom.board.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 1 && e.cancelable) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
  dom.board.addEventListener(
    'touchmove',
    (e) => {
      if (e.cancelable) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
}

function updateDragGhostTransform(clientX, clientY) {
  const sqSize = state.drag.sqSize || 60;
  // Subtle upward finger-clearance lift on touch while sliding so fingertip doesn't obscure the piece
  const touchLiftY =
    state.drag.pointerType === 'touch' && state.drag.moved ? sqSize * 0.22 : 0;
  dom.dragGhost.style.transform = `translate3d(${(clientX - sqSize / 2).toFixed(1)}px, ${(
    clientY -
    sqSize / 2 -
    touchLiftY
  ).toFixed(1)}px, 0)`;
}

function beginPiecePointerDrag({
  e,
  sq,
  piece,
  isPremoveDrag,
  wasAlreadySelected,
  boardRect
}) {
  const code = `${piece.color}${piece.type.toUpperCase()}`;
  const sqSize = boardRect.width > 0 ? boardRect.width / 8 : 60;

  state.drag = {
    active: true,
    moved: false,
    ghostVisible: true,
    isPremoveDrag,
    pointerId: e.pointerId ?? null,
    pointerType: e.pointerType || 'mouse',
    originSq: sq,
    pieceCode: code,
    wasAlreadySelected,
    startX: e.clientX,
    startY: e.clientY,
    hoverSq: sq,
    boardRect,
    sqSize
  };

  if (e.pointerId !== undefined && e.pointerId !== null) {
    try {
      dom.board.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }
  }

  dom.dragGhost.innerHTML = '';
  dom.dragGhost.appendChild(createPieceSvgEl(code, 'drag-piece-svg'));
  dom.dragGhost.style.width = `${sqSize}px`;
  dom.dragGhost.style.height = `${sqSize}px`;
  updateDragGhostTransform(e.clientX, e.clientY);
  dom.dragGhost.classList.remove('hidden');
}

function releaseActiveDragState() {
  if (state.drag.pointerId !== null && state.drag.pointerId !== undefined) {
    try {
      if (dom.board.hasPointerCapture(state.drag.pointerId)) {
        dom.board.releasePointerCapture(state.drag.pointerId);
      }
    } catch {
      // Non-fatal
    }
  }
  state.drag.active = false;
  state.drag.moved = false;
  state.drag.ghostVisible = false;
  state.drag.isPremoveDrag = false;
  state.drag.pointerId = null;
  state.drag.hoverSq = null;
  dom.dragGhost.classList.add('hidden');
}

function toggleCustomBoardArrow(fromSq, toSq) {
  if (!fromSq || !toSq || fromSq === toSq) return;
  const idx = state.customArrows.findIndex((a) => a.from === fromSq && a.to === toSq);
  if (idx !== -1) {
    state.customArrows.splice(idx, 1);
  } else {
    state.customArrows.push({ from: fromSq, to: toSq, color: '#f59e0b' });
  }
  renderBoardArrows();
}

function onBoardPointerDown(e) {
  if (!e.isPrimary) return;

  // Right-click on the board: start custom arrow drag (single right-click cancels premoves on pointerup)
  if (e.pointerType === 'mouse' && e.button === 2) {
    e.preventDefault();
    if (state.drag.active) {
      releaseActiveDragState();
    }
    if (state.selectedSquare) {
      state.selectedSquare = null;
      state.legalTargetsFromSelected = [];
      syncBoardInteractiveHighlights();
    }
    const rRect = dom.board.getBoundingClientRect();
    const startSq = squareFromClientPoint(e.clientX, e.clientY, rRect, 0);
    state.rightDrag = {
      active: true,
      fromSq: startSq,
      toSq: startSq,
      boardRect: rRect
    };
    return;
  }

  if (e.pointerType === 'mouse' && e.button !== 0) return;

  // Any left-click or tap on the board clears custom right-click arrows
  if (state.customArrows.length > 0) {
    state.customArrows = [];
    renderBoardArrows();
  }

  if (e.cancelable) {
    e.preventDefault();
  }
  audio.ensureContext();

  const boardRect = dom.board.getBoundingClientRect();
  const sqSize = boardRect.width > 0 ? boardRect.width / 8 : 60;
  const sq = squareFromClientPoint(e.clientX, e.clientY, boardRect, 0);
  if (!sq) return;

  const isTouchLike = e.pointerType === 'touch' || e.pointerType === 'pen';

  // --- MULTI-PREMOVE QUEUING MODE (while waiting on the bot's turn) ---
  if (!canUserMoveNow()) {
    if (!canUserQueuePremoveNow()) {
      return;
    }

    const virtualPieceOnSq = getVirtualPieceAt(sq);
    const isVirtualFriendlyPiece = Boolean(
      virtualPieceOnSq && virtualPieceOnSq.color === state.playerColor
    );

    // 1) Tap-to-premove: check exact target square first (allows speculative recaptures on friendly squares),
    // plus forgiving touch radius when not tapping directly on another friendly piece
    if (state.premoveSelectedSq) {
      let premoveTargetSq =
        sq !== state.premoveSelectedSq && state.premoveTargets.includes(sq) ? sq : null;
      if (!premoveTargetSq && isTouchLike && !isVirtualFriendlyPiece) {
        premoveTargetSq = findNearestTargetSquare(
          e.clientX,
          e.clientY,
          boardRect,
          state.premoveTargets,
          sqSize * 0.62
        );
      }
      if (premoveTargetSq && premoveTargetSq !== state.premoveSelectedSq) {
        queuePremove(state.premoveSelectedSq, premoveTargetSq);
        return;
      }
    }

    // 2) Touched/Clicked a friendly piece on the VIRTUAL board (including an already-moved preview piece!)
    // -> keep existing premoveQueue intact so the player can chain multiple pre-moves!
    if (isVirtualFriendlyPiece) {
      const wasAlreadyPremoveSelected = state.premoveSelectedSq === sq;
      state.premoveSelectedSq = sq;
      state.premoveTargets = computeVirtualPremoveTargets(sq);

      beginPiecePointerDrag({
        e,
        sq,
        piece: virtualPieceOnSq,
        isPremoveDrag: true,
        wasAlreadySelected: wasAlreadyPremoveSelected,
        boardRect
      });
      syncBoardInteractiveHighlights();
      return;
    }

    // 3) Touched/Clicked an empty non-target square (or enemy non-target square) -> clear entire premoveQueue!
    clearPremoveQueue({ render: true, playSound: true });
    return;
  }

  // --- NORMAL LIVE TURN MODE ---
  const movableTurn = state.chess.turn();
  const pieceOnSq = state.chess.get(sq);
  const isFriendlyMovable = Boolean(pieceOnSq && pieceOnSq.color === movableTurn);

  // 1) Tap-to-move: if a piece is already selected and user taps a legal target square,
  // fire IMMEDIATELY on pointerdown with forgiving mobile touch hit radius
  if (state.selectedSquare) {
    const legalDestList = state.legalTargetsFromSelected.map((m) => m.to);
    let matchedTarget = legalDestList.includes(sq) ? sq : null;
    if (!matchedTarget && isTouchLike && !isFriendlyMovable) {
      matchedTarget = findNearestTargetSquare(
        e.clientX,
        e.clientY,
        boardRect,
        legalDestList,
        sqSize * 0.62
      );
    }
    if (matchedTarget) {
      tryPlayerMove(state.selectedSquare, matchedTarget);
      return;
    }
  }

  // 2) Touched/Clicked one of the active side's pieces -> instant pickup & legal dots
  if (isFriendlyMovable) {
    const wasSelected = state.selectedSquare === sq;
    state.selectedSquare = sq;
    state.legalTargetsFromSelected = state.chess.moves({ square: sq, verbose: true });

    beginPiecePointerDrag({
      e,
      sq,
      piece: pieceOnSq,
      isPremoveDrag: false,
      wasAlreadySelected: wasSelected,
      boardRect
    });
    syncBoardInteractiveHighlights();
    return;
  }

  // 3) Touched/Clicked empty or enemy non-target square -> clear selection in-place
  if (state.selectedSquare) {
    state.selectedSquare = null;
    state.legalTargetsFromSelected = [];
    syncBoardInteractiveHighlights();
  }
}

function onWindowPointerMove(e) {
  if (state.rightDrag && state.rightDrag.active) {
    const rect =
      state.rightDrag.boardRect && state.rightDrag.boardRect.width > 0
        ? state.rightDrag.boardRect
        : dom.board.getBoundingClientRect();
    const overSq = squareFromClientPoint(e.clientX, e.clientY, rect, 0);
    if (overSq !== state.rightDrag.toSq) {
      state.rightDrag.toSq = overSq;
      renderBoardArrows();
    }
    return;
  }

  if (!state.drag.active) return;
  if (
    state.drag.pointerId !== null &&
    e.pointerId !== undefined &&
    e.pointerId !== state.drag.pointerId
  ) {
    return;
  }

  const dx = e.clientX - state.drag.startX;
  const dy = e.clientY - state.drag.startY;
  if (!state.drag.moved && dx * dx + dy * dy > 9) {
    state.drag.moved = true;
  }

  updateDragGhostTransform(e.clientX, e.clientY);

  const overSq = squareFromClientPoint(
    e.clientX,
    e.clientY,
    state.drag.boardRect,
    state.drag.sqSize * 0.42
  );
  if (overSq !== state.drag.hoverSq) {
    const prevEl = state.drag.hoverSq
      ? dom.board.querySelector(`[data-square="${state.drag.hoverSq}"]`)
      : null;
    if (prevEl) prevEl.classList.remove('sq-hover-target');

    state.drag.hoverSq = overSq;
    const isValidHover = state.drag.isPremoveDrag
      ? Boolean(overSq && state.premoveTargets.includes(overSq))
      : Boolean(overSq && state.legalTargetsFromSelected.some((m) => m.to === overSq));

    if (isValidHover) {
      const nextEl = dom.board.querySelector(`[data-square="${overSq}"]`);
      if (nextEl) nextEl.classList.add('sq-hover-target');
    }
  }
}

function onWindowPointerCancel(e) {
  if (state.rightDrag && state.rightDrag.active) {
    state.rightDrag.active = false;
    state.rightDrag.fromSq = null;
    state.rightDrag.toSq = null;
    state.rightDrag.boardRect = null;
    renderBoardArrows();
  }
  if (!state.drag.active) return;
  if (
    state.drag.pointerId !== null &&
    e.pointerId !== undefined &&
    e.pointerId !== state.drag.pointerId
  ) {
    return;
  }
  releaseActiveDragState();
  syncBoardInteractiveHighlights();
}

function onWindowPointerUp(e) {
  if (state.rightDrag && state.rightDrag.active && (e.button === 2 || e.pointerType === 'mouse')) {
    const rd = { ...state.rightDrag };
    state.rightDrag.active = false;
    state.rightDrag.fromSq = null;
    state.rightDrag.toSq = null;
    state.rightDrag.boardRect = null;

    const rect =
      rd.boardRect && rd.boardRect.width > 0
        ? rd.boardRect
        : dom.board.getBoundingClientRect();
    const endSq = squareFromClientPoint(e.clientX, e.clientY, rect, 0) || rd.toSq;

    if (rd.fromSq && endSq && rd.fromSq !== endSq) {
      toggleCustomBoardArrow(rd.fromSq, endSq);
    } else {
      // Single right-click without dragging -> cancel queued pre-moves cleanly
      clearPremoveQueue({ render: true, playSound: true });
      renderBoardArrows();
    }
    return;
  }

  if (!state.drag.active) return;
  if (
    state.drag.pointerId !== null &&
    e.pointerId !== undefined &&
    e.pointerId !== state.drag.pointerId
  ) {
    return;
  }

  const dragInfo = { ...state.drag };
  releaseActiveDragState();

  const rect =
    dragInfo.boardRect && dragInfo.boardRect.width > 0
      ? dragInfo.boardRect
      : dom.board.getBoundingClientRect();
  const sqSize = dragInfo.sqSize || rect.width / 8 || 60;
  const isTouchLike = dragInfo.pointerType === 'touch' || dragInfo.pointerType === 'pen';

  let dropSq = squareFromClientPoint(e.clientX, e.clientY, rect, sqSize * 0.42);

  // Handle completing a Pre-move drag/tap
  if (dragInfo.isPremoveDrag) {
    if (!canUserQueuePremoveNow()) {
      clearPremoveQueue({ render: true, playSound: false });
      return;
    }
    if (
      isTouchLike &&
      dragInfo.moved &&
      dropSq !== dragInfo.originSq &&
      (!dropSq || !state.premoveTargets.includes(dropSq))
    ) {
      dropSq =
        findNearestTargetSquare(
          e.clientX,
          e.clientY,
          rect,
          state.premoveTargets,
          sqSize * 0.58
        ) || dropSq;
    }

    if (
      dropSq &&
      dropSq !== dragInfo.originSq &&
      state.premoveTargets.includes(dropSq)
    ) {
      queuePremove(dragInfo.originSq, dropSq);
      return;
    }
    if (dropSq === dragInfo.originSq && dragInfo.wasAlreadySelected && !dragInfo.moved) {
      state.premoveSelectedSq = null;
      state.premoveTargets = [];
      syncBoardInteractiveHighlights();
      return;
    }
    syncBoardInteractiveHighlights();
    return;
  }

  // Handle completing a normal live-turn drag/tap
  const legalDestList = state.legalTargetsFromSelected.map((m) => m.to);
  if (
    isTouchLike &&
    dragInfo.moved &&
    dropSq !== dragInfo.originSq &&
    (!dropSq || !legalDestList.includes(dropSq))
  ) {
    dropSq =
      findNearestTargetSquare(e.clientX, e.clientY, rect, legalDestList, sqSize * 0.58) ||
      dropSq;
  }

  if (dropSq && dropSq !== dragInfo.originSq && legalDestList.includes(dropSq)) {
    tryPlayerMove(dragInfo.originSq, dropSq);
    return;
  }

  // If user simply tapped/clicked the already-selected piece without dragging, toggle selection off
  if (dropSq === dragInfo.originSq && dragInfo.wasAlreadySelected && !dragInfo.moved) {
    state.selectedSquare = null;
    state.legalTargetsFromSelected = [];
  }

  syncBoardInteractiveHighlights();
}

/* ==========================================================================
   UI Rendering Functions (Eval Bar, Player Cards, Clocks, Sidebar Panels)
   ========================================================================== */

function renderAccountControls() {
  const verified = Boolean(state.authVerified && state.authProfile);
  if (dom.btnOpenAuth) {
    dom.btnOpenAuth.classList.toggle('hidden', verified);
  }
  if (dom.btnOpenProfile) {
    dom.btnOpenProfile.classList.toggle('hidden', !verified);
  }
  if (verified && state.authProfile) {
    const prof = state.authProfile;
    const eloVal =
      typeof getProfileEloForCategory === 'function'
        ? getProfileEloForCategory(prof, state.rankedCategory)
        : prof.elo_rapid ?? 1000;
    if (dom.topbarProfileAvatar) {
      dom.topbarProfileAvatar.textContent = getAvatarInitialsForName(prof.username);
    }
    if (dom.topbarProfileName) {
      dom.topbarProfileName.textContent = prof.username;
    }
    if (dom.topbarProfileStreak) {
      const streak = getEffectiveCurrentStreak();
      dom.topbarProfileStreak.textContent = `🔥 ${streak}`;
      dom.topbarProfileStreak.classList.toggle('hidden', streak <= 0);
    }
    if (dom.topbarProfileElo) {
      dom.topbarProfileElo.textContent = String(eloVal);
    }
  }
  if (dom.guestNicknameGroup) {
    const hideGuestNickname =
      (state.setupMode === 'ranked' && verified) || state.setupMode === 'puzzles';
    dom.guestNicknameGroup.classList.toggle('hidden', hideGuestNickname);
  }
}

function renderRankedLobby() {
  if (!dom.setupRankedControls) return;

  const errMsg = state.rankedLobbyErrorMsg || '';
  if (dom.rankedLobbyError) {
    dom.rankedLobbyError.textContent = errMsg;
    dom.rankedLobbyError.classList.toggle('hidden', !errMsg);
  }
  if (dom.rankedSchemaHint) {
    dom.rankedSchemaHint.classList.toggle('hidden', !state.rankedMissingSchema);
  }

  const verified = Boolean(state.authVerified && state.authProfile);
  if (dom.rankedAuthGateCard) {
    dom.rankedAuthGateCard.classList.toggle('hidden', verified);
  }
  if (dom.rankedVerifiedLobby) {
    dom.rankedVerifiedLobby.classList.toggle('hidden', !verified);
  }

  if (verified && state.authProfile) {
    const prof = state.authProfile;
    const tc =
      typeof getRankedTimeControl === 'function'
        ? getRankedTimeControl(state.rankedTimeCode)
        : { code: '10+0', category: 'rapid', label: 'Rapid 10+0' };
    const eloVal =
      typeof getProfileEloForCategory === 'function'
        ? getProfileEloForCategory(prof, tc.category)
        : prof.elo_rapid ?? 1000;
    const catTitle = tc.category.charAt(0).toUpperCase() + tc.category.slice(1);

    if (dom.rankedSummaryCatLabel) {
      dom.rankedSummaryCatLabel.textContent = `${catTitle} Rating`;
    }
    if (dom.rankedCurrentElo) {
      dom.rankedCurrentElo.textContent = String(eloVal);
    }
    if (dom.rankedSummaryUsername) {
      dom.rankedSummaryUsername.textContent = prof.username;
    }
    if (dom.rankedSummaryWld) {
      dom.rankedSummaryWld.textContent = `${prof.wins}W • ${prof.losses}L • ${prof.draws}D`;
    }

    if (dom.rankedSearchingCard) {
      dom.rankedSearchingCard.classList.toggle('hidden', !state.rankedSearching);
    }
    if (dom.rankedConfigurationCard) {
      dom.rankedConfigurationCard.classList.toggle('hidden', state.rankedSearching);
    }

    if (state.rankedSearching && dom.rankedSearchMeta) {
      const bounds =
        typeof computeEloBounds === 'function'
          ? computeEloBounds(eloVal, state.rankedRange)
          : { minElo: 0, maxElo: 9999 };
      const rangeText =
        state.rankedRange === 'any'
          ? 'Any ELO'
          : `${bounds.minElo}–${bounds.maxElo} ELO (±${state.rankedRange})`;
      dom.rankedSearchMeta.textContent = `${tc.label} • Target: ${rangeText} • Your ELO: ${eloVal}`;
    }
  }
}

function renderTopbarModeTabs() {
  const isAi = state.setupMode === 'ai';
  const isRanked = state.setupMode === 'ranked';
  const isP2p = state.setupMode === 'p2p';
  const isPuzzles = state.setupMode === 'puzzles';

  dom.modeTabAi.classList.toggle('active', isAi);
  dom.modeTabAi.setAttribute('aria-selected', String(isAi));
  if (dom.modeTabRanked) {
    dom.modeTabRanked.classList.toggle('active', isRanked);
    dom.modeTabRanked.setAttribute('aria-selected', String(isRanked));
  }
  dom.modeTabP2p.classList.toggle('active', isP2p);
  dom.modeTabP2p.setAttribute('aria-selected', String(isP2p));
  if (dom.modeTabPuzzles) {
    dom.modeTabPuzzles.classList.toggle('active', isPuzzles);
    dom.modeTabPuzzles.setAttribute('aria-selected', String(isPuzzles));
  }

  const showRankedDot = Boolean(state.rankedSearching || (state.isRanked && state.matchActive));
  if (dom.rankedLiveDot) {
    dom.rankedLiveDot.classList.toggle('hidden', !showRankedDot);
  }

  const showLiveDot = Boolean(state.p2pConnected || state.p2pHostingWaiting);
  dom.p2pLiveDot.classList.toggle('hidden', !showLiveDot);

  if (dom.puzzlesLiveDot) {
    dom.puzzlesLiveDot.classList.toggle('hidden', !state.puzzle.rushActive);
  }

  dom.setupAiControls.classList.toggle('hidden', !isAi);
  dom.setupAiFooter.classList.toggle('hidden', !isAi);
  if (dom.setupRankedControls) {
    dom.setupRankedControls.classList.toggle('hidden', !isRanked);
  }
  dom.setupP2pControls.classList.toggle('hidden', !isP2p);
  if (dom.setupPuzzlesControls) {
    dom.setupPuzzlesControls.classList.toggle('hidden', !isPuzzles);
  }
}

function renderP2PLobby() {
  const errMsg = state.p2pLobbyErrorMsg || '';
  dom.p2pLobbyError.textContent = errMsg;
  dom.p2pLobbyError.classList.toggle('hidden', !errMsg);

  const hasActiveRoom = Boolean(state.p2pHostingWaiting || state.p2pConnected);
  dom.p2pActiveRoomCard.classList.toggle('hidden', !hasActiveRoom);
  dom.p2pCreateCard.classList.toggle('hidden', hasActiveRoom);
  if (dom.p2pOrDivider) {
    dom.p2pOrDivider.classList.toggle('hidden', hasActiveRoom);
  }
  dom.p2pJoinCard.classList.toggle('hidden', hasActiveRoom);

  if (hasActiveRoom) {
    dom.p2pRoomCodeDisplay.textContent = state.p2pRoomCode || '----';
    dom.p2pRoomStatusPill.classList.toggle('is-connected', state.p2pConnected);
    if (state.p2pConnected) {
      dom.p2pRoomStatusText.textContent = `Connected vs. ${getOpponentNickname()}`;
      dom.p2pRoomMeta.textContent = `${state.p2pMatchTimeLabel} • Live 1v1 connection active.`;
      dom.btnLeaveRoom.textContent = 'Leave Room';
    } else {
      dom.p2pRoomStatusText.textContent = 'Waiting for friend to enter code...';
      dom.p2pRoomMeta.textContent = `${state.p2pMatchTimeLabel} • Share this 4-character code with your friend to start immediately.`;
      dom.btnLeaveRoom.textContent = 'Cancel Room';
    }
  }

  const busy = Boolean(state.p2pCreatingRoom || state.p2pJoining);
  dom.btnCreateRoom.disabled = busy;
  dom.btnCreateRoom.textContent = state.p2pCreatingRoom ? 'Creating Room...' : 'Create Room';

  dom.btnJoinRoom.disabled = busy;
  dom.btnJoinRoom.textContent = state.p2pJoining ? 'Joining...' : 'Join';
  dom.p2pJoinCodeInput.disabled = busy;
}

function renderP2PAlertBar() {
  if (!state.p2pAlert) {
    dom.p2pAlertBar.classList.add('hidden');
    dom.p2pAlertBar.classList.remove('alert-disconnect');
    dom.p2pAlertActions.classList.add('hidden');
    return;
  }

  const { type, text } = state.p2pAlert;
  const isOffer = type === 'draw-offer' || type === 'rematch-offer';
  const isDisconnect = type === 'disconnect';

  dom.p2pAlertBar.classList.remove('hidden');
  dom.p2pAlertBar.classList.toggle('alert-disconnect', isDisconnect);
  dom.p2pAlertText.textContent = text;

  if (isOffer) {
    dom.p2pAlertActions.classList.remove('hidden');
    dom.btnP2pAlertAccept.classList.remove('hidden');
    dom.btnP2pAlertAccept.textContent = 'Accept';
    dom.btnP2pAlertDecline.textContent = 'Decline';
  } else if (isDisconnect) {
    dom.p2pAlertActions.classList.remove('hidden');
    dom.btnP2pAlertAccept.classList.add('hidden');
    dom.btnP2pAlertDecline.textContent = 'Dismiss';
  } else {
    dom.p2pAlertActions.classList.add('hidden');
  }
}

function renderEvalBar() {
  const isFlipped = state.orientation === 'b';
  dom.evalBar.classList.toggle('flipped', isFlipped);

  const fairPlayLockEval = isOnlineHumanMatch() && state.matchActive && !state.gameOver;
  let showActive = false;
  let whitePercent = 50;
  let label = '0.0';
  let whiteAdvantage = true;

  if (state.isPuzzleMode) {
    showActive = false;
  } else if (state.activeTab === 'analysis' && state.analysisResult) {
    showActive = true;
    const ev = state.analysisResult.positionEvals[state.viewPly];
    if (ev) {
      whitePercent = ev.barPercent;
      label = ev.evalLabel;
      whiteAdvantage = ev.whiteWinProb >= 0.5;
    }
  } else if (state.activeTab === 'play' && state.showLiveEval && !fairPlayLockEval) {
    showActive = true;
    const { whiteCp, whiteMate } = state.liveEvalCache;
    whitePercent = evalToWhiteBarPercent(whiteCp, whiteMate);
    label = formatEvalLabel(whiteCp, whiteMate);
    whiteAdvantage = whiteMate !== null ? whiteMate >= 0 : whiteCp >= 0;
  }

  dom.evalContainer.classList.toggle('eval-muted', !showActive);
  dom.evalFillWhite.style.height = showActive ? `${whitePercent}%` : '50%';

  dom.evalScoreTop.textContent = '';
  dom.evalScoreBottom.textContent = '';
  dom.evalScoreTop.className = 'eval-score eval-score-top';
  dom.evalScoreBottom.className = 'eval-score eval-score-bottom';

  if (!showActive) {
    dom.evalScoreBottom.textContent = '—';
    dom.evalScoreBottom.classList.add(isFlipped ? 'on-black' : 'on-white');
    return;
  }

  // Place score readout inside the winning side's end of the bar
  const whiteIsBottom = !isFlipped;
  const putAtBottom =
    (whiteAdvantage && whiteIsBottom) || (!whiteAdvantage && !whiteIsBottom);

  const targetSpan = putAtBottom ? dom.evalScoreBottom : dom.evalScoreTop;
  targetSpan.textContent = label;
  targetSpan.classList.add(whiteAdvantage ? 'on-white' : 'on-black');
}

function renderPlayerCards() {
  const topColor = state.orientation === 'w' ? 'b' : 'w';
  const bottomColor = state.orientation === 'w' ? 'w' : 'b';

  const lvlObj =
    DIFFICULTY_LEVELS.find((l) => l.level === state.difficultyLevel) || DIFFICULTY_LEVELS[3];
  const showFriendOpponent =
    state.isMultiplayer ||
    (!state.matchActive && state.moveRecords.length === 0 && state.setupMode === 'p2p');
  const showRankedOpponent =
    state.isRanked ||
    (!state.matchActive && state.moveRecords.length === 0 && state.setupMode === 'ranked');

  const describeSide = (color) => {
    if (state.isSampleGame) {
      return color === 'w'
        ? {
            avatar: 'PM',
            avatarClass: 'avatar-human',
            isAi: false,
            name: 'Paul Morphy',
            badge: 'White',
            subtle: false
          }
        : {
            avatar: 'DC',
            avatarClass: 'avatar-ai',
            isAi: true,
            name: 'Duke & Count',
            badge: 'Paris 1858',
            subtle: true
          };
    }

    if (state.historyReviewMatchMeta) {
      const sideName =
        color === 'w'
          ? state.historyReviewMatchMeta.whiteName || 'White'
          : state.historyReviewMatchMeta.blackName || 'Black';
      const isMe = color === state.playerColor;
      return {
        avatar: getAvatarInitialsForName(sideName),
        avatarClass: isMe ? 'avatar-human' : 'avatar-friend',
        isAi: false,
        name: sideName,
        badge: color === 'w' ? 'White • Match Review' : 'Black • Match Review',
        subtle: !isMe
      };
    }

    const isOpponent = color !== state.playerColor;
    const sideLabel = color === 'w' ? 'White' : 'Black';

    if (state.isPuzzleMode) {
      const puz = state.puzzle.activePuzzle;
      if (isOpponent) {
        return {
          avatar: state.puzzle.subMode === 'rush' ? '⚡' : 'PZ',
          avatarClass: 'avatar-ai',
          isAi: false,
          name: state.puzzle.subMode === 'rush' ? 'Puzzle Rush' : 'Daily Puzzle',
          badge: puz ? `${puz.rating} ELO` : 'Tactics',
          subtle: false
        };
      }
      return {
        avatar: getPlayerAvatarInitials(),
        avatarClass: 'avatar-human',
        isAi: false,
        name: getPlayerNickname(),
        badge: `${sideLabel} • ${getEffectivePuzzleRating()} ELO`,
        subtle: false
      };
    }

    if (isOpponent && showRankedOpponent) {
      if (state.isRanked && (state.matchActive || state.moveRecords.length > 0 || state.gameOver)) {
        const oppNick = getOpponentNickname();
        return {
          avatar: getAvatarInitialsForName(oppNick),
          avatarClass: 'avatar-friend',
          isAi: false,
          name: oppNick,
          badge: `${sideLabel} • ${state.rankedOpponentElo} ELO`,
          subtle: false
        };
      }
      if (state.rankedSearching) {
        return {
          avatar: 'RK',
          avatarClass: 'avatar-friend',
          isAi: false,
          name: 'Searching Opponent...',
          badge: state.rankedRange === 'any' ? 'Any ELO' : `±${state.rankedRange} ELO`,
          subtle: false
        };
      }
      return {
        avatar: 'RK',
        avatarClass: 'avatar-friend',
        isAi: false,
        name: 'Ranked Opponent',
        badge: state.rankedRange === 'any' ? 'Any ELO' : `±${state.rankedRange} ELO`,
        subtle: false
      };
    }

    if (isOpponent && showFriendOpponent) {
      if (state.p2pConnected || (state.isMultiplayer && (state.moveRecords.length > 0 || state.gameOver))) {
        const oppNick = getOpponentNickname();
        return {
          avatar: getAvatarInitialsForName(oppNick),
          avatarClass: 'avatar-friend',
          isAi: false,
          name: oppNick,
          badge: state.p2pRoomCode ? `${sideLabel} • ${state.p2pRoomCode}` : sideLabel,
          subtle: false
        };
      }
      if (state.p2pHostingWaiting && state.p2pRoomCode) {
        return {
          avatar: '1V1',
          avatarClass: 'avatar-friend',
          isAi: false,
          name: 'Waiting for Friend...',
          badge: `Code: ${state.p2pRoomCode}`,
          subtle: false
        };
      }
      return {
        avatar: '1V1',
        avatarClass: 'avatar-friend',
        isAi: false,
        name: 'Friend (1v1 Online)',
        badge: 'Online P2P',
        subtle: false
      };
    }

    if (isOpponent) {
      return {
        avatar: 'AI',
        avatarClass: 'avatar-ai',
        isAi: true,
        name: `Stockfish Lv. ${lvlObj.level}`,
        badge: `~${lvlObj.elo} ELO`,
        subtle: false
      };
    }

    let localBadge = sideLabel;
    let localSubtle = true;
    if (state.isRanked) {
      localBadge = `${sideLabel} • ${state.rankedMyElo} ELO`;
      localSubtle = false;
    } else if (state.setupMode === 'ranked' && state.authVerified && state.authProfile) {
      const catElo =
        typeof getProfileEloForCategory === 'function'
          ? getProfileEloForCategory(state.authProfile, state.rankedCategory)
          : state.authProfile.elo_rapid ?? 1000;
      localBadge = `${sideLabel} • ${catElo} ELO`;
      localSubtle = false;
    }

    return {
      avatar: getPlayerAvatarInitials(),
      avatarClass: 'avatar-human',
      isAi: false,
      name: getPlayerNickname(),
      badge: localBadge,
      subtle: localSubtle
    };
  };

  const topMeta = describeSide(topColor);
  const botMeta = describeSide(bottomColor);

  dom.avatarTop.textContent = topMeta.avatar;
  dom.avatarTop.className = `player-avatar ${topMeta.avatarClass}`;
  dom.nameTop.textContent = topMeta.name;
  dom.badgeTop.textContent = topMeta.badge;
  dom.badgeTop.className = `elo-badge ${topMeta.subtle ? 'badge-subtle' : ''}`;

  dom.avatarBottom.textContent = botMeta.avatar;
  dom.avatarBottom.className = `player-avatar ${botMeta.avatarClass}`;
  dom.nameBottom.textContent = botMeta.name;
  dom.badgeBottom.textContent = botMeta.badge;
  dom.badgeBottom.className = `elo-badge ${botMeta.subtle ? 'badge-subtle' : ''}`;

  dom.thinkingTop.classList.toggle('hidden', !(state.aiThinking && topMeta.isAi));
  dom.thinkingBottom.classList.toggle('hidden', !(state.aiThinking && botMeta.isAi));

  // Captured pieces & material balance at currently viewed position
  const snap = state.positions[state.viewPly] || state.positions[0];
  const mat = computeCapturedAndMaterial(snap.fen);

  renderCapturedRow(dom.capturedTop, mat[topColor]);
  renderCapturedRow(dom.capturedBottom, mat[bottomColor]);

  // Active turn glow
  const activeTurn = state.chess.turn();
  dom.cardTop.classList.toggle(
    'active-turn',
    state.matchActive && !state.gameOver && activeTurn === topColor
  );
  dom.cardBottom.classList.toggle(
    'active-turn',
    state.matchActive && !state.gameOver && activeTurn === bottomColor
  );

  renderClocks();
}

function renderCapturedRow(container, { capturedPieces, diff }) {
  container.innerHTML = '';
  for (const code of capturedPieces) {
    container.appendChild(createPieceSvgEl(code, 'captured-mini-piece'));
  }
  if (diff > 0) {
    const tag = document.createElement('span');
    tag.className = 'material-diff-tag';
    tag.textContent = `+${diff}`;
    container.appendChild(tag);
  }
}

function formatRushClockMs(ms) {
  const totalSec = Math.ceil(Math.max(0, Number(ms) || 0) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = String(totalSec % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function formatPuzzleThemeTag(th) {
  return String(th || '')
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

function renderClocks() {
  const topColor = state.orientation === 'w' ? 'b' : 'w';
  const bottomColor = state.orientation === 'w' ? 'w' : 'b';
  const activeTurn = state.chess.turn();

  if (state.isPuzzleMode) {
    const p = state.puzzle;
    const updatePuzzleClockEl = (el, color) => {
      const isPlayerSide = color === state.playerColor;
      if (p.subMode === 'rush') {
        if (isPlayerSide) {
          el.textContent = formatRushClockMs(p.rushRemainingMs);
          const isLow = p.rushActive && p.rushRemainingMs < 30000;
          el.classList.toggle('clock-active', Boolean(p.rushActive) && !isLow);
          el.classList.toggle('clock-low', isLow);
        } else {
          el.textContent = `⚡ ${p.rushScore}`;
          el.classList.remove('clock-active', 'clock-low');
        }
      } else {
        el.textContent = '∞';
        el.classList.remove('clock-active', 'clock-low');
      }
    };
    updatePuzzleClockEl(dom.clockTop, topColor);
    updatePuzzleClockEl(dom.clockBottom, bottomColor);
    return;
  }

  const updateClockEl = (el, color) => {
    const ms = state.clocksMs[color];
    el.textContent = formatClockMs(ms, state.unlimitedTime);
    const isActive = state.matchActive && !state.gameOver && !state.unlimitedTime && activeTurn === color;
    const isLow = !state.unlimitedTime && ms < 20000 && (isActive || ms === 0);
    el.classList.toggle('clock-active', isActive && !isLow);
    el.classList.toggle('clock-low', isLow);
  };

  updateClockEl(dom.clockTop, topColor);
  updateClockEl(dom.clockBottom, bottomColor);
}

function getOpeningForPly(ply) {
  const count = Math.max(0, Math.min(state.moveRecords.length, Number(ply) || 0));
  if (count === 0) return null;
  const sans = state.moveRecords.slice(0, count).map((m) => m.san);
  if (typeof detectOpeningWithEco === 'function') {
    return detectOpeningWithEco(sans);
  }
  const fallbackName = detectOpening(sans);
  return fallbackName ? { eco: '', name: fallbackName, matchedPlies: count } : null;
}

function getDeepestOpeningForFullGame() {
  return getOpeningForPly(state.moveRecords.length);
}

async function loadOfflineEcoOpenings() {
  if (typeof fetch !== 'function' || typeof setEcoOpeningsMap !== 'function') return;
  try {
    const resp = await fetch('./data/eco_openings.json', { cache: 'force-cache' });
    if (!resp.ok) return;
    const data = await resp.json();
    setEcoOpeningsMap(data);
    renderOpeningBanner();
    renderLiveHeader();
    if (state.activeTab === 'analysis') {
      renderAnalysisPanel();
    }
  } catch (err) {
    console.warn('Offline ECO dataset load skipped:', err);
  }
}

function renderOpeningBanner() {
  if (!dom.openingExplorerBanner || !dom.openingEcoCode || !dom.openingEcoName) return;
  if (state.isPuzzleMode) {
    const puz = state.puzzle.activePuzzle;
    dom.openingExplorerBanner.classList.toggle('has-opening', Boolean(puz));
    dom.openingEcoCode.textContent = state.puzzle.subMode === 'rush' ? 'RUSH' : 'PUZZLE';
    if (puz) {
      const themes = Array.isArray(puz.themes) && puz.themes.length
        ? puz.themes.slice(0, 3).map(formatPuzzleThemeTag).join(' • ')
        : 'Tactical Tactic';
      const label = `${themes} (${puz.rating} ELO)`;
      dom.openingEcoName.textContent = label;
      dom.openingEcoName.title = `Puzzle #${puz.id} — ${label}`;
    } else {
      dom.openingEcoName.textContent = 'Tactical Puzzle Trainer';
      dom.openingEcoName.title = 'Tactical Puzzle Trainer';
    }
    return;
  }
  const opening = getOpeningForPly(state.viewPly);
  if (opening && opening.name) {
    dom.openingExplorerBanner.classList.add('has-opening');
    dom.openingEcoCode.textContent = opening.eco || 'BOOK';
    dom.openingEcoName.textContent = opening.name;
    dom.openingEcoName.title = opening.eco ? `${opening.eco}: ${opening.name}` : opening.name;
  } else {
    dom.openingExplorerBanner.classList.remove('has-opening');
    dom.openingEcoCode.textContent = 'ECO';
    dom.openingEcoName.textContent =
      state.viewPly === 0 ? 'Starting Position' : 'Unclassified Opening';
    dom.openingEcoName.title = dom.openingEcoName.textContent;
  }
}

function renderLiveHeader() {
  const opening = getOpeningForPly(state.viewPly);
  dom.liveOpeningLabel.textContent = opening
    ? opening.eco
      ? `${opening.eco} • ${opening.name}`
      : opening.name
    : state.moveRecords.length === 0
      ? 'Starting Position'
      : 'Standard Match';

  if (state.gameOver) {
    dom.liveTurnBadge.textContent = state.gameOver.subtitle;
  } else if (state.aiThinking) {
    dom.liveTurnBadge.textContent = 'Stockfish is calculating...';
  } else if (isOnlineHumanMatch() && state.matchActive) {
    const isMyTurn = state.chess.turn() === state.playerColor;
    const turnColorLabel = state.chess.turn() === 'w' ? 'White' : 'Black';
    dom.liveTurnBadge.textContent = isMyTurn
      ? `Your turn (${turnColorLabel})`
      : `${getOpponentNickname()}'s turn (${turnColorLabel})`;
  } else {
    dom.liveTurnBadge.textContent =
      state.chess.turn() === 'w' ? 'White to move' : 'Black to move';
  }

  // Fair-play guard: disable live engine evaluation toggle during active online match
  const fairPlayLockEval = Boolean(isOnlineHumanMatch() && state.matchActive && !state.gameOver);
  dom.chkLiveEval.disabled = fairPlayLockEval;

  // Multi-premove queued banner
  if (canUserQueuePremoveNow() && state.premoveQueue.length > 0) {
    if (state.premoveQueue.length === 1) {
      const pm = state.premoveQueue[0];
      dom.premoveBannerText.textContent = `Pre-move queued: ${pm.from} → ${pm.to}`;
    } else {
      const chain = state.premoveQueue.map((pm) => `${pm.from}→${pm.to}`).join(' • ');
      dom.premoveBannerText.textContent = `Pre-moves (${state.premoveQueue.length}): ${chain}`;
    }
    dom.premoveBanner.classList.remove('hidden');
  } else {
    dom.premoveBanner.classList.add('hidden');
  }

  const maxPly = state.positions.length - 1;
  dom.rewindBanner.classList.toggle('hidden', state.viewPly === maxPly);

  dom.btnAnalyzeLive.disabled =
    state.moveRecords.length === 0 ||
    Boolean(isOnlineHumanMatch() && state.matchActive && !state.gameOver);

  // Online Match live controls (Ranked & 1v1 Friend): Offer Draw, Rematch (P2P), Resign
  const showOfferDraw = Boolean(isOnlineHumanMatch() && state.matchActive && !state.gameOver);
  dom.btnOfferDraw.classList.toggle('hidden', !showOfferDraw);
  if (showOfferDraw) {
    const channelReady = state.isRanked ? Boolean(state.rankedMatchId) : state.p2pConnected;
    dom.btnOfferDraw.disabled = !channelReady || state.drawOfferSent;
    dom.btnOfferDraw.textContent = state.drawOfferReceived
      ? 'Accept Draw'
      : state.drawOfferSent
        ? 'Draw Offered...'
        : 'Offer Draw';
  }

  const showLiveRematch = Boolean(
    state.gameOver &&
      ((state.isMultiplayer && state.p2pConnected) || (state.isRanked && state.rankedMatchId))
  );
  dom.btnLiveRematch.classList.toggle('hidden', !showLiveRematch);
  if (showLiveRematch) {
    dom.btnLiveRematch.disabled = state.rematchOfferSent;
    dom.btnLiveRematch.textContent = state.rematchOfferReceived
      ? 'Accept Rematch'
      : state.rematchOfferSent
        ? 'Rematch Sent...'
        : '↻ Rematch';
  }

  dom.btnResign.classList.toggle('hidden', showLiveRematch);
  dom.btnResign.disabled = !state.matchActive || Boolean(state.gameOver);

  dom.btnLiveFirst.disabled = state.viewPly === 0;
  dom.btnLivePrev.disabled = state.viewPly === 0;
  dom.btnLiveNext.disabled = state.viewPly >= maxPly;
  dom.btnLiveLast.disabled = state.viewPly >= maxPly;
}

function renderLiveMoveHistory() {
  const moves = state.moveRecords;
  dom.liveEmptyState.classList.toggle('hidden', moves.length > 0);
  dom.liveMovesList.innerHTML = '';
  if (moves.length === 0) return;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < moves.length; i += 2) {
    const wMove = moves[i];
    const bMove = moves[i + 1];

    const row = document.createElement('div');
    row.className = 'move-pair-row';

    const numCell = document.createElement('span');
    numCell.className = 'move-num-cell';
    numCell.textContent = `${wMove.moveNumber}.`;
    row.appendChild(numCell);

    row.appendChild(createLiveMoveCell(wMove));
    if (bMove) {
      row.appendChild(createLiveMoveCell(bMove));
    } else {
      row.appendChild(document.createElement('span'));
    }

    frag.appendChild(row);
  }
  dom.liveMovesList.appendChild(frag);
}

function createLiveMoveCell(moveRec) {
  const cell = document.createElement('div');
  cell.className = `move-cell ${state.viewPly === moveRec.ply ? 'active-ply' : ''}`;
  cell.textContent = moveRec.san;
  cell.addEventListener('click', () => setViewPly(moveRec.ply, true));
  return cell;
}

/* ==========================================================================
   Game Review / Analysis Panel Rendering
   ========================================================================== */

function renderAnalysisPanel() {
  const hasMoves = state.moveRecords.length > 0;
  dom.analysisEmptyState.classList.toggle('hidden', hasMoves);
  dom.analysisContent.classList.toggle('hidden', !hasMoves);
  if (!hasMoves) return;

  const maxPly = state.positions.length - 1;
  dom.btnRevFirst.disabled = state.viewPly === 0;
  dom.btnRevPrev.disabled = state.viewPly === 0;
  dom.btnRevNext.disabled = state.viewPly >= maxPly;
  dom.btnRevLast.disabled = state.viewPly >= maxPly;
  dom.btnNextKey.disabled = !state.analysisResult;

  // Personalize Accuracy labels & Review header with custom player/opponent nicknames
  const nick = getPlayerNickname();
  const oppName = getOpponentDisplayName();
  if (state.isSampleGame) {
    dom.accWhiteLabel.textContent = 'Morphy (W)';
    dom.accBlackLabel.textContent = 'Duke & Count (B)';
  } else if (state.historyReviewMatchMeta) {
    dom.accWhiteLabel.textContent = `${state.historyReviewMatchMeta.whiteName} (W)`;
    dom.accBlackLabel.textContent = `${state.historyReviewMatchMeta.blackName} (B)`;
  } else if (state.playerColor === 'w') {
    dom.accWhiteLabel.textContent = `${nick} (W)`;
    dom.accBlackLabel.textContent = `${oppName} (B)`;
  } else {
    dom.accWhiteLabel.textContent = `${oppName} (W)`;
    dom.accBlackLabel.textContent = `${nick} (B)`;
  }

  const matchHeaderPrefix = state.isSampleGame
    ? 'Morphy vs. Duke & Count'
    : state.historyReviewMatchMeta
      ? `${state.historyReviewMatchMeta.whiteName} vs. ${state.historyReviewMatchMeta.blackName}`
      : state.playerColor === 'w'
        ? `${nick} vs. ${oppName}`
        : `${oppName} vs. ${nick}`;

  if (!state.analysisResult) {
    // Still running local Stockfish WASM MultiPV-2 analysis
    dom.analysisProgressCard.classList.toggle('hidden', !state.analysisRunning);
    const op = getDeepestOpeningForFullGame();
    const opLabel = op ? (op.eco ? `${op.eco} ${op.name}` : op.name) : null;
    dom.reviewOpeningName.textContent = opLabel
      ? `${matchHeaderPrefix} • ${opLabel}`
      : `${matchHeaderPrefix} • Stockfish WASM Analysis...`;
    dom.coachTitle.textContent = 'Running Stockfish WASM Review...';
    dom.coachDetail.textContent =
      'Coach Levy is analyzing every ply locally with Stockfish MultiPV 2...';
    dom.coachEvalTag.textContent = '...';
    dom.coachSubhint.textContent = '';
    dom.coachSubhint.classList.add('hidden');
    dom.clsBreakdown.innerHTML = '';
    dom.analysisMovesList.innerHTML = '';
    if (state.analysisPartialEvals && state.analysisPartialEvals.length >= 2) {
      renderAdvantageGraph(state.analysisPartialEvals, state.positions.length);
    } else {
      dom.advantageSvg.innerHTML = '';
    }
    return;
  }

  dom.analysisProgressCard.classList.add('hidden');
  const res = state.analysisResult;
  dom.accWhiteVal.textContent = `${res.accuracy.w.toFixed(1)}%`;
  dom.accBlackVal.textContent = `${res.accuracy.b.toFixed(1)}%`;

  const stats = res.engineStats;
  const engineTag =
    stats && stats.avgDepth > 0
      ? `Stockfish WASM • avg d${stats.avgDepth}`
      : 'Stockfish WASM MultiPV 2';
  const liveOp = getDeepestOpeningForFullGame();
  const ecoCode = res.openingEco || liveOp?.eco || '';
  const opName = res.openingName || liveOp?.name || '';
  const opTag = opName ? (ecoCode ? `${ecoCode} ${opName}` : opName) : '';
  dom.reviewOpeningName.textContent = opTag
    ? `${matchHeaderPrefix} • ${opTag} • ${engineTag}`
    : `${matchHeaderPrefix} • ${engineTag}`;

  renderClassificationBreakdown(res.summary);
  renderAdvantageGraph(res.positionEvals, res.positionEvals.length);
  renderCoachInsight(res);
  renderAnnotatedMoveHistory(res.moves);
}

function renderClassificationBreakdown(summary) {
  const items = [
    { key: 'brilliant', sym: '!!', cls: 'text-brilliant', title: 'Brilliant' },
    { key: 'great', sym: '!', cls: 'text-great', title: 'Great' },
    { key: 'best', sym: '★', cls: 'text-best', title: 'Best' },
    { key: 'good', sym: '✓', cls: 'text-good', title: 'Good/Book' },
    { key: 'inaccuracy', sym: '?!', cls: 'text-inaccuracy', title: 'Inaccuracy' },
    { key: 'blunder', sym: '?/??', cls: 'text-blunder', title: 'Mistakes & Blunders', combineMistake: true }
  ];

  dom.clsBreakdown.innerHTML = '';
  for (const item of items) {
    const wCount = item.combineMistake
      ? summary.w.mistake + summary.w.blunder
      : summary.w[item.key];
    const bCount = item.combineMistake
      ? summary.b.mistake + summary.b.blunder
      : summary.b[item.key];

    const pill = document.createElement('div');
    const isBrilliantHighlight = item.key === 'brilliant' && (wCount > 0 || bCount > 0);
    pill.className = `cls-stat-pill${isBrilliantHighlight ? ' cls-stat-brilliant-active' : ''}`;
    pill.title = `${item.title} (White / Black)`;
    pill.innerHTML = `
      <span class="cls-stat-head ${item.cls}">${item.sym}</span>
      <span class="cls-stat-counts">${wCount} / ${bCount}</span>
    `;
    dom.clsBreakdown.appendChild(pill);
  }
}

function renderAdvantageGraph(posEvals, totalCount = null) {
  const W = 360;
  const H = 76;
  const midY = H / 2;
  const n = posEvals.length;
  if (n === 0) return;

  const spanCount = Math.max(n, Number(totalCount) || n);
  const xAt = (i) => (spanCount === 1 ? W / 2 : (i / (spanCount - 1)) * W);
  const yAt = (i) => {
    const wp = posEvals[i].whiteWinProb;
    return Math.max(4, Math.min(H - 4, H - 4 - wp * (H - 8)));
  };

  const endX = xAt(n - 1).toFixed(1);
  const linePts = posEvals.map((_, i) => `${xAt(i).toFixed(1)},${yAt(i).toFixed(1)}`).join(' ');
  const areaWhitePts = `0,${midY} ${linePts} ${endX},${midY}`;
  const areaBlackPts = `0,${midY} ${linePts} ${endX},${midY}`;

  const clampedPly = Math.max(0, Math.min(n - 1, state.viewPly));
  const curX = xAt(clampedPly).toFixed(1);
  const curY = yAt(clampedPly).toFixed(1);
  const curEval = posEvals[clampedPly];
  dom.graphEvalReadout.textContent = curEval ? curEval.evalLabel : '0.0';

  dom.advantageSvg.innerHTML = `
    <defs>
      <clipPath id="clip-white-adv">
        <rect x="0" y="0" width="${W}" height="${midY}" />
      </clipPath>
      <clipPath id="clip-black-adv">
        <rect x="0" y="${midY}" width="${W}" height="${midY}" />
      </clipPath>
    </defs>
    <polygon points="${areaWhitePts}" fill="rgba(248, 250, 252, 0.82)" clip-path="url(#clip-white-adv)" />
    <polygon points="${areaBlackPts}" fill="var(--purple-subtle)" clip-path="url(#clip-black-adv)" />
    <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="rgba(255,255,255,0.24)" stroke-width="1" stroke-dasharray="3,3" />
    <polyline points="${linePts}" fill="none" stroke="rgba(0,0,0,0.55)" stroke-width="3.2" />
    <polyline points="${linePts}" fill="none" stroke="var(--purple-500)" stroke-width="1.8" />
    <line x1="${curX}" y1="0" x2="${curX}" y2="${H}" stroke="rgba(0,0,0,0.62)" stroke-width="3.2" />
    <line x1="${curX}" y1="0" x2="${curX}" y2="${H}" stroke="var(--purple-400)" stroke-width="1.5" />
    <circle cx="${curX}" cy="${curY}" r="4" fill="var(--graph-dot-fill)" stroke="var(--graph-dot-stroke)" stroke-width="1.6" />
  `;
}

function renderCoachInsight(res) {
  dom.coachCard.classList.remove(
    'coach-hype-rook',
    'coach-hype-brilliant',
    'coach-hype-blunder',
    'coach-hype-checkmate'
  );

  if (state.viewPly === 0) {
    const startEv = res.positionEvals[0];
    const bestSan = startEv?.bestMove
      ? convertUciToSan(state.positions[0].fen, startEv.bestMove)
      : 'e4';
    dom.coachBadge.className = 'cls-badge coach-corner-badge cls-best';
    dom.coachBadge.textContent = '★';
    dom.coachTitle.textContent = 'Starting Position';
    dom.coachEvalTag.textContent = startEv ? startEv.evalLabel : '+0.2';
    dom.coachDetail.textContent = `Welcome to the review! Engine likes ${bestSan} to kick things off—let's see what happened!`;
    dom.coachSubhint.textContent = '';
    dom.coachSubhint.classList.add('hidden');
    return;
  }

  const mv = res.moves[state.viewPly - 1];
  if (!mv) return;

  const cls = mv.classification;
  const movePrefix =
    mv.color === 'w' ? `${mv.moveNumber}. ${mv.san}` : `${mv.moveNumber}... ${mv.san}`;

  // Apply vibrant hype accent classes for special moments
  if (mv.deliveredCheckmate) {
    dom.coachCard.classList.add('coach-hype-checkmate');
    dom.coachBadge.className = 'cls-badge coach-corner-badge cls-great';
    dom.coachBadge.textContent = '#';
    dom.coachTitle.textContent = `${movePrefix} • Checkmate`;
  } else if (mv.isRookSacrifice) {
    dom.coachCard.classList.add('coach-hype-rook');
    dom.coachBadge.className = `cls-badge coach-corner-badge cls-${cls.key}`;
    dom.coachBadge.textContent = cls.symbol;
    dom.coachTitle.textContent = `${movePrefix} • Rook Sacrifice (${cls.label})`;
  } else {
    if (cls.key === 'brilliant') dom.coachCard.classList.add('coach-hype-brilliant');
    if (cls.key === 'blunder') dom.coachCard.classList.add('coach-hype-blunder');
    dom.coachBadge.className = `cls-badge coach-corner-badge cls-${cls.key}`;
    dom.coachBadge.textContent = cls.symbol;
    dom.coachTitle.textContent = `${movePrefix} is ${cls.label}`;
  }

  dom.coachEvalTag.textContent = mv.evalAfter.evalLabel;
  dom.coachDetail.textContent = mv.coachLine || `${movePrefix} (${cls.label})`;

  // Helpful engine sub-context (MultiPV best/2nd-best move, full SAN PV line, eval swing & depth)
  const srcTag =
    mv.evalBefore?.depth > 0 ? `Stockfish d${mv.evalBefore.depth}` : 'Stockfish WASM';
  const bestLineHint = mv.bestPvLineText ? `Best line: ${mv.bestPvLineText}` : '';
  const refutationHint =
    (cls.key === 'mistake' || cls.key === 'blunder') && mv.afterPvLineText
      ? `Refutation: ${mv.afterPvLineText}`
      : '';

  let subhint = '';
  if (cls.key === 'inaccuracy' || cls.key === 'mistake' || cls.key === 'blunder') {
    const primaryLine = bestLineHint || (mv.bestMoveSan ? `Best move: ${mv.bestMoveSan}` : '');
    const parts = [
      primaryLine,
      refutationHint,
      `Eval: ${mv.evalBefore.evalLabel} → ${mv.evalAfter.evalLabel}`,
      srcTag
    ].filter(Boolean);
    subhint = parts.join(' • ');
  } else if (cls.key === 'great' && mv.secondBestMoveSan && mv.secondBestEvalLabel) {
    const parts = [
      `Only good move! Next best (${mv.secondBestMoveSan}) → ${mv.secondBestEvalLabel}`,
      bestLineHint,
      srcTag
    ].filter(Boolean);
    subhint = parts.join(' • ');
  } else if (cls.key === 'brilliant') {
    const bm = mv.brilliantMeta || {};
    const pieceLabel = bm.sacrificedPieceName || (mv.isRookSacrifice ? 'Rook' : 'piece');
    const netPts = bm.netSacrificed || 2;
    const payoffDesc = bm.leadsToForcedMate
      ? `accepting the ${pieceLabel} sacrifice walks straight into a forced mate in ${bm.mateIn}!`
      : `accepting the ${pieceLabel} sacrifice (-${netPts} material) gets crushed (${mv.evalAfter.evalLabel})!`;
    dom.coachDetail.textContent = `${mv.coachLine || 'BRILLIANT!!'} Sacrifices the ${pieceLabel} — ${payoffDesc}`;
    const punishLine = mv.bestPvLineText
      ? `Forced punishment line: ${mv.bestPvLineText}`
      : bestLineHint;
    subhint = [punishLine, srcTag].filter(Boolean).join(' • ');
  } else if (cls.key === 'book') {
    subhint = [`Opening Theory${res.openingName ? ` (${res.openingName})` : ''}`, srcTag]
      .filter(Boolean)
      .join(' • ');
  } else if (cls.key === 'good' && mv.bestMoveSan && mv.bestMoveSan !== mv.san) {
    subhint = [bestLineHint || `Best engine option: ${mv.bestMoveSan}`, srcTag]
      .filter(Boolean)
      .join(' • ');
  } else if (cls.key === 'best') {
    subhint = [bestLineHint ? `PV: ${mv.bestPvLineText}` : 'Engine #1 choice', srcTag]
      .filter(Boolean)
      .join(' • ');
  }

  dom.coachSubhint.textContent = subhint;
  dom.coachSubhint.classList.toggle('hidden', !subhint);
}

function renderAnnotatedMoveHistory(classifiedMoves) {
  dom.analysisMovesList.innerHTML = '';
  const frag = document.createDocumentFragment();

  for (let i = 0; i < classifiedMoves.length; i += 2) {
    const wMove = classifiedMoves[i];
    const bMove = classifiedMoves[i + 1];

    const row = document.createElement('div');
    row.className = 'move-pair-row';

    const numCell = document.createElement('span');
    numCell.className = 'move-num-cell';
    numCell.textContent = `${wMove.moveNumber}.`;
    row.appendChild(numCell);

    row.appendChild(createAnnotatedMoveCell(wMove));
    if (bMove) {
      row.appendChild(createAnnotatedMoveCell(bMove));
    } else {
      row.appendChild(document.createElement('span'));
    }

    frag.appendChild(row);
  }

  dom.analysisMovesList.appendChild(frag);
}

function createAnnotatedMoveCell(mv) {
  const cell = document.createElement('div');
  const cls = mv.classification;
  const brilliantClass = cls.key === 'brilliant' ? ' move-cell-brilliant' : '';
  cell.className = `move-cell${brilliantClass} ${state.viewPly === mv.ply ? 'active-ply' : ''}`;
  cell.innerHTML = `
    <span class="move-cell-left">
      <span class="cls-chip-mini cls-${cls.key}">${cls.symbol}</span>
      <span class="text-${cls.key}">${mv.san}</span>
    </span>
    <span class="move-eval-mini">${mv.evalAfter.evalLabel}</span>
  `;
  cell.addEventListener('click', () => setViewPly(mv.ply, true));
  return cell;
}

/* ==========================================================================
   Tabs & Setup Controls Wiring
   ========================================================================== */

function switchTab(tabName) {
  state.activeTab = tabName;

  const tabs = [
    { key: 'setup', btn: dom.tabBtnSetup, panel: dom.panelSetup },
    { key: 'play', btn: dom.tabBtnPlay, panel: dom.panelPlay },
    { key: 'analysis', btn: dom.tabBtnAnalysis, panel: dom.panelAnalysis }
  ];

  for (const t of tabs) {
    const isActive = t.key === tabName;
    t.btn.classList.toggle('active', isActive);
    t.btn.setAttribute('aria-selected', String(isActive));
    t.panel.classList.toggle('hidden', !isActive);
  }

  renderAll();
}

function populateDifficultySelector() {
  dom.levelGrid.innerHTML = '';
  for (const lvl of DIFFICULTY_LEVELS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `level-btn ${lvl.level === state.setupLevel ? 'active' : ''}`;
    btn.dataset.level = String(lvl.level);
    btn.innerHTML = `
      <span class="level-num">${lvl.level}</span>
      <span class="level-elo-mini">${lvl.elo}</span>
    `;
    btn.addEventListener('click', () => selectSetupDifficulty(lvl.level));
    dom.levelGrid.appendChild(btn);
  }
  updateLevelDetailCard();
}

function selectSetupDifficulty(levelNum) {
  state.setupLevel = levelNum;
  for (const btn of dom.levelGrid.querySelectorAll('.level-btn')) {
    btn.classList.toggle('active', Number(btn.dataset.level) === levelNum);
  }
  updateLevelDetailCard();

  // If no move has been played yet, reflect selected level on top AI card immediately
  if (!state.matchActive && state.moveRecords.length === 0) {
    state.difficultyLevel = levelNum;
    renderPlayerCards();
  }
}

function updateLevelDetailCard() {
  const cfg =
    DIFFICULTY_LEVELS.find((l) => l.level === state.setupLevel) || DIFFICULTY_LEVELS[3];
  const eloLabel = cfg.level === 10 ? `~${cfg.elo}+ ELO` : `~${cfg.elo} ELO`;
  dom.selectedEloPill.textContent = eloLabel;
  dom.levelDetailTitle.textContent = `Level ${cfg.level} • ${cfg.name}`;
  dom.levelDetailElo.textContent = eloLabel;
  dom.levelDetailDesc.textContent = cfg.tagline;
}

function buildMiniThemeSwatchHtml(theme) {
  return `
    <span class="theme-mini-board" aria-hidden="true">
      <span style="background:${theme.light}"></span>
      <span style="background:${theme.dark}"></span>
      <span style="background:${theme.dark}"></span>
      <span style="background:${theme.light}"></span>
    </span>
  `;
}

function populateThemeSelectors() {
  dom.setupThemeGrid.innerHTML = '';
  dom.themePopover.innerHTML = '';

  for (const theme of COLOR_THEMES) {
    // 1) Setup 5-swatch card
    const setupBtn = document.createElement('button');
    setupBtn.type = 'button';
    setupBtn.className = 'setup-theme-btn';
    setupBtn.dataset.themeId = theme.id;
    setupBtn.title = theme.name;
    setupBtn.innerHTML = `
      ${buildMiniThemeSwatchHtml(theme)}
      <span class="setup-theme-name">${theme.short}</span>
    `;
    setupBtn.addEventListener('click', () => applyTheme(theme.id));
    dom.setupThemeGrid.appendChild(setupBtn);

    // 2) Topbar quick-switcher menu item
    const popItem = document.createElement('button');
    popItem.type = 'button';
    popItem.className = 'theme-popover-item';
    popItem.dataset.themeId = theme.id;
    popItem.setAttribute('role', 'menuitem');
    popItem.innerHTML = `
      <span class="theme-popover-left">
        ${buildMiniThemeSwatchHtml(theme)}
        <span>${theme.name}</span>
      </span>
      <span class="theme-check-dot"></span>
    `;
    popItem.addEventListener('click', () => {
      applyTheme(theme.id);
      closeThemePopover();
    });
    dom.themePopover.appendChild(popItem);
  }
}

function applyTheme(themeId) {
  const found = COLOR_THEMES.find((t) => t.id === themeId) || COLOR_THEMES[0];
  state.themeId = found.id;
  document.body.dataset.theme = found.id;
  localStorage.setItem(STORAGE_KEY_THEME, found.id);

  dom.selectedThemePill.textContent = found.name;
  dom.topbarThemeLabel.textContent = found.short;

  for (const btn of dom.setupThemeGrid.querySelectorAll('.setup-theme-btn')) {
    btn.classList.toggle('active', btn.dataset.themeId === found.id);
  }
  for (const item of dom.themePopover.querySelectorAll('.theme-popover-item')) {
    item.classList.toggle('active', item.dataset.themeId === found.id);
  }
}

function closeThemePopover() {
  dom.themePopover.classList.add('hidden');
  dom.btnTheme.setAttribute('aria-expanded', 'false');
}

function initCoachAvatarFallback() {
  if (!dom.coachAvatarImg) return;
  let triedAlternateExt = false;
  const handleAvatarError = () => {
    if (!triedAlternateExt && !dom.coachAvatarImg.src.endsWith('coach-levy.jpeg')) {
      triedAlternateExt = true;
      dom.coachAvatarImg.src = './coach-levy.jpeg';
      return;
    }
    dom.coachAvatarImg.classList.add('hidden');
    if (dom.coachAvatarFallback) {
      dom.coachAvatarFallback.classList.remove('hidden');
    }
  };
  dom.coachAvatarImg.addEventListener('error', handleAvatarError);
  if (dom.coachAvatarImg.complete && dom.coachAvatarImg.naturalWidth === 0) {
    handleAvatarError();
  }
}

function updateMuteUi() {
  const muted = audio.isMuted();
  dom.btnMute.setAttribute('aria-pressed', String(muted));
  dom.iconSoundOn.classList.toggle('hidden', muted);
  dom.iconSoundOff.classList.toggle('hidden', !muted);
}

function bindUiControls() {
  // Top Navigation Bar Mode Tabs (Play vs Stockfish / Play Ranked / Play with Friend)
  dom.modeTabAi.addEventListener('click', () =>
    switchSetupMode('ai', { openSetupTab: true })
  );
  if (dom.modeTabRanked) {
    dom.modeTabRanked.addEventListener('click', () =>
      switchSetupMode('ranked', { openSetupTab: true })
    );
  }
  dom.modeTabP2p.addEventListener('click', () =>
    switchSetupMode('p2p', { openSetupTab: true })
  );
  if (dom.modeTabPuzzles) {
    dom.modeTabPuzzles.addEventListener('click', () =>
      switchSetupMode('puzzles', { openSetupTab: true })
    );
  }

  // Tactical Puzzles controls (Daily Puzzle & 3-Minute Puzzle Rush)
  if (dom.puzzleSubtabDaily) {
    dom.puzzleSubtabDaily.addEventListener('click', () => switchPuzzleSubMode('daily'));
  }
  if (dom.puzzleSubtabRush) {
    dom.puzzleSubtabRush.addEventListener('click', () => switchPuzzleSubMode('rush'));
  }
  if (dom.btnPuzzleHint) {
    dom.btnPuzzleHint.addEventListener('click', showPuzzleHint);
  }
  if (dom.btnPuzzleSolution) {
    dom.btnPuzzleSolution.addEventListener('click', playPuzzleSolution);
  }
  if (dom.btnPuzzleRetry) {
    dom.btnPuzzleRetry.addEventListener('click', retryCurrentDailyPuzzle);
  }
  if (dom.btnPuzzleNextRandom) {
    dom.btnPuzzleNextRandom.addEventListener('click', loadNextRandomPracticePuzzle);
  }
  if (dom.btnRushStart) {
    dom.btnRushStart.addEventListener('click', startPuzzleRush);
  }
  if (dom.btnRushStop) {
    dom.btnRushStop.addEventListener('click', () => finishPuzzleRush('ended'));
  }

  // Supabase Account & Auth / Profile Modal controls
  if (dom.btnOpenAuth) {
    dom.btnOpenAuth.addEventListener('click', () => openAuthModal('signin'));
  }
  if (dom.btnOpenProfile) {
    dom.btnOpenProfile.addEventListener('click', openProfileModal);
  }
  if (dom.btnRankedOpenAuth) {
    dom.btnRankedOpenAuth.addEventListener('click', () => openAuthModal('signup'));
  }
  if (dom.btnCloseAuthModal) {
    dom.btnCloseAuthModal.addEventListener('click', closeAuthModal);
  }
  if (dom.authModal) {
    dom.authModal.addEventListener('click', (e) => {
      if (e.target === dom.authModal) closeAuthModal();
    });
  }
  if (dom.authTabSignin) {
    dom.authTabSignin.addEventListener('click', () => {
      state.authModalMode = 'signin';
      clearAuthFeedback();
      syncAuthModalModeUi();
    });
  }
  if (dom.authTabSignup) {
    dom.authTabSignup.addEventListener('click', () => {
      state.authModalMode = 'signup';
      clearAuthFeedback();
      syncAuthModalModeUi();
    });
  }
  if (dom.authForm) {
    dom.authForm.addEventListener('submit', handleAuthFormSubmit);
  }
  if (dom.btnResendVerification) {
    dom.btnResendVerification.addEventListener('click', handleResendVerificationClick);
  }
  if (dom.btnBackToSignin) {
    dom.btnBackToSignin.addEventListener('click', () => openAuthModal('signin'));
  }

  if (dom.btnCloseProfileModal) {
    dom.btnCloseProfileModal.addEventListener('click', closeProfileModal);
  }
  if (dom.profileModal) {
    dom.profileModal.addEventListener('click', (e) => {
      if (e.target === dom.profileModal) closeProfileModal();
    });
  }
  if (dom.btnRefreshProfile) {
    dom.btnRefreshProfile.addEventListener('click', async () => {
      if (!ranked) return;
      dom.btnRefreshProfile.disabled = true;
      try {
        const viewId = state.profileView?.userId || state.authUser?.id;
        if (viewId) {
          await openPlayerProfileModal(viewId, state.profileView?.profile);
        } else {
          await ranked.refreshProfile();
          renderProfileModal();
        }
        renderAccountControls();
        renderRankedLobby();
      } finally {
        dom.btnRefreshProfile.disabled = false;
      }
    });
  }
  if (dom.btnSignOut) {
    dom.btnSignOut.addEventListener('click', handleSignOutClick);
  }

  // In-Game Quick Chat & Reactions controls
  if (dom.btnChatToggle) {
    dom.btnChatToggle.addEventListener('click', toggleQuickChatWidget);
  }
  if (dom.quickReactionsRow) {
    dom.quickReactionsRow.addEventListener('click', (e) => {
      const btn = e.target.closest('.quick-reaction-pill');
      if (!btn || !btn.dataset.reaction) return;
      sendQuickChatMessage(btn.dataset.reaction, true);
    });
  }
  if (dom.chatInputForm) {
    dom.chatInputForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!dom.chatTextInput) return;
      const text = dom.chatTextInput.value;
      if (text && text.trim()) {
        sendQuickChatMessage(text, false);
        dom.chatTextInput.value = '';
      }
    });
  }

  // Ranked ELO Matchmaking & Top-15 Leaderboard Controls
  if (dom.rankedTimeSelector) {
    dom.rankedTimeSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('.time-option');
      if (!btn || !btn.dataset.tc) return;
      selectRankedTimeControl(btn.dataset.tc);
    });
  }
  if (dom.rankedRangeSelector) {
    dom.rankedRangeSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('.range-option');
      if (!btn || !btn.dataset.range) return;
      selectRankedRange(btn.dataset.range);
    });
  }
  if (dom.btnFindRankedMatch) {
    dom.btnFindRankedMatch.addEventListener('click', handleFindRankedMatch);
  }
  if (dom.btnCancelRankedQueue) {
    dom.btnCancelRankedQueue.addEventListener('click', handleCancelRankedQueue);
  }
  if (dom.btnCopySqlSchema) {
    dom.btnCopySqlSchema.addEventListener('click', handleCopySqlSchema);
  }
  if (dom.leaderboardCatTabs) {
    dom.leaderboardCatTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.lb-cat-btn');
      if (!btn || !btn.dataset.lbCat) return;
      refreshLeaderboard(btn.dataset.lbCat);
    });
  }
  if (dom.btnRefreshLeaderboard) {
    dom.btnRefreshLeaderboard.addEventListener('click', () => refreshLeaderboard());
  }

  // Topbar Theme Popover switcher
  dom.btnTheme.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = dom.themePopover.classList.contains('hidden');
    dom.themePopover.classList.toggle('hidden', !willOpen);
    dom.btnTheme.setAttribute('aria-expanded', String(willOpen));
  });

  document.addEventListener('pointerdown', (e) => {
    if (
      !dom.themePopover.classList.contains('hidden') &&
      dom.themeMenuWrap &&
      !dom.themeMenuWrap.contains(e.target)
    ) {
      closeThemePopover();
    }
  });

  // Setup: Custom Player Nickname (persisted in localStorage & synced live to 1v1 peer)
  dom.nicknameInput.value = state.playerNickname;
  dom.nicknameInput.addEventListener('input', () => {
    state.playerNickname = dom.nicknameInput.value.slice(0, 18);
    localStorage.setItem(STORAGE_KEY_NICKNAME, getPlayerNickname());
    if (state.p2pConnected) {
      multiplayer.send({ type: 'HELLO', nickname: getPlayerNickname() });
    }
    renderPlayerCards();
    if (state.activeTab === 'analysis') {
      renderAnalysisPanel();
    }
  });
  dom.nicknameInput.addEventListener('blur', () => {
    const clean = getPlayerNickname();
    state.playerNickname = clean;
    dom.nicknameInput.value = clean;
    localStorage.setItem(STORAGE_KEY_NICKNAME, clean);
    if (state.p2pConnected) {
      multiplayer.send({ type: 'HELLO', nickname: clean });
    }
    renderPlayerCards();
  });

  // 1v1 Multiplayer Lobby Controls (Host & Join with 4-Character Room Codes)
  dom.p2pSideSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.side-option');
    if (!btn) return;
    state.p2pSetupSide = btn.dataset.side;
    for (const el of dom.p2pSideSelector.querySelectorAll('.side-option')) {
      el.classList.toggle('active', el === btn);
    }
    if (
      !state.matchActive &&
      state.moveRecords.length === 0 &&
      !state.p2pConnected &&
      state.p2pSetupSide !== 'random'
    ) {
      state.playerColor = state.p2pSetupSide;
      state.orientation = state.p2pSetupSide;
      renderAll();
    }
  });

  dom.p2pTimeSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.time-option');
    if (!btn) return;
    state.p2pSetupSeconds = Number(btn.dataset.seconds);
    state.p2pSetupIncrement = Number(btn.dataset.increment || 0);
    state.p2pSetupTimeLabel = btn.dataset.label;
    for (const el of dom.p2pTimeSelector.querySelectorAll('.time-option')) {
      el.classList.toggle('active', el === btn);
    }
    if (!state.matchActive && state.moveRecords.length === 0 && !state.p2pConnected) {
      state.unlimitedTime = state.p2pSetupSeconds <= 0;
      state.initialTimeMs = state.p2pSetupSeconds * 1000;
      state.incrementMs = state.p2pSetupSeconds > 0 ? state.p2pSetupIncrement * 1000 : 0;
      state.clocksMs = {
        w: state.p2pSetupSeconds * 1000,
        b: state.p2pSetupSeconds * 1000
      };
      renderClocks();
    }
  });

  dom.btnCreateRoom.addEventListener('click', handleCreateRoom);
  dom.btnCopyRoomCode.addEventListener('click', handleCopyRoomCode);
  dom.btnLeaveRoom.addEventListener('click', handleLeaveP2PRoom);

  dom.p2pJoinCodeInput.addEventListener('input', () => {
    const norm = normalizeRoomCode(dom.p2pJoinCodeInput.value);
    if (dom.p2pJoinCodeInput.value !== norm) {
      dom.p2pJoinCodeInput.value = norm;
    }
    if (state.p2pLobbyErrorMsg) {
      state.p2pLobbyErrorMsg = '';
      renderP2PLobby();
    }
  });
  dom.p2pJoinCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleJoinRoom();
    }
  });
  dom.btnJoinRoom.addEventListener('click', handleJoinRoom);

  dom.btnP2pAlertAccept.addEventListener('click', () => handleP2PAlertAction(true));
  dom.btnP2pAlertDecline.addEventListener('click', () => handleP2PAlertAction(false));

  dom.btnCancelPremove.addEventListener('click', () =>
    clearPremoveQueue({ render: true, playSound: true })
  );

  dom.btnFlip.addEventListener('click', () => {
    state.orientation = state.orientation === 'w' ? 'b' : 'w';
    renderAll();
  });

  dom.btnMute.addEventListener('click', () => {
    audio.toggleMute();
    updateMuteUi();
  });

  dom.btnTopNewGame.addEventListener('click', () => {
    dom.gameoverOverlay.classList.add('hidden');
    switchTab('setup');
  });

  // Panel tabs
  dom.tabBtnSetup.addEventListener('click', () => switchTab('setup'));
  dom.tabBtnPlay.addEventListener('click', () => switchTab('play'));
  dom.tabBtnAnalysis.addEventListener('click', () => {
    if (isOnlineHumanMatch() && state.matchActive && !state.gameOver) {
      launchGameReview();
      return;
    }
    if (state.moveRecords.length > 0 && !state.analysisResult && !state.analysisRunning) {
      launchGameReview();
    } else {
      switchTab('analysis');
    }
  });

  // Setup: Side selector
  dom.sideSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.side-option');
    if (!btn) return;
    state.setupSide = btn.dataset.side;
    for (const el of dom.sideSelector.querySelectorAll('.side-option')) {
      el.classList.toggle('active', el === btn);
    }
    if (!state.matchActive && state.moveRecords.length === 0 && state.setupSide !== 'random') {
      state.playerColor = state.setupSide;
      state.orientation = state.setupSide;
      renderAll();
    }
  });

  // Setup: Time control selector
  dom.timeSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.time-option');
    if (!btn) return;
    state.setupSeconds = Number(btn.dataset.seconds);
    state.setupIncrement = Number(btn.dataset.increment || 0);
    state.setupTimeLabel = btn.dataset.label;
    for (const el of dom.timeSelector.querySelectorAll('.time-option')) {
      el.classList.toggle('active', el === btn);
    }
    if (!state.matchActive && state.moveRecords.length === 0) {
      state.unlimitedTime = state.setupSeconds <= 0;
      state.initialTimeMs = state.setupSeconds * 1000;
      state.incrementMs = state.setupSeconds > 0 ? state.setupIncrement * 1000 : 0;
      state.clocksMs = {
        w: state.setupSeconds * 1000,
        b: state.setupSeconds * 1000
      };
      renderClocks();
    }
  });

  dom.btnStartGame.addEventListener('click', startNewMatchFromSetup);
  dom.btnLoadSample.addEventListener('click', loadSampleOperaGame);
  dom.btnEmptySample.addEventListener('click', loadSampleOperaGame);

  // Modals
  dom.btnCancelPromotion.addEventListener('click', closePromotionModal);
  dom.promotionModal.addEventListener('click', (e) => {
    if (e.target === dom.promotionModal) closePromotionModal();
  });

  dom.btnCloseGameover.addEventListener('click', () => {
    dom.gameoverOverlay.classList.add('hidden');
  });
  dom.btnGameoverAnalyze.addEventListener('click', launchGameReview);
  dom.btnGameoverRematch.addEventListener('click', handleRematchClick);
  dom.btnGameoverNew.addEventListener('click', () => {
    dom.gameoverOverlay.classList.add('hidden');
    if (state.isRanked) {
      switchSetupMode('ranked', { openSetupTab: true });
    } else {
      switchTab('setup');
    }
  });

  // Live Match actions
  dom.chkLiveEval.addEventListener('change', () => {
    state.showLiveEval = dom.chkLiveEval.checked;
    if (state.showLiveEval && !(isOnlineHumanMatch() && state.matchActive && !state.gameOver)) {
      updateOptionalLiveEval();
    }
    renderEvalBar();
  });
  dom.btnJumpLatest.addEventListener('click', () =>
    setViewPly(state.positions.length - 1, false)
  );
  dom.btnLiveFirst.addEventListener('click', () => setViewPly(0, true));
  dom.btnLivePrev.addEventListener('click', () => setViewPly(state.viewPly - 1, true));
  dom.btnLiveNext.addEventListener('click', () => setViewPly(state.viewPly + 1, true));
  dom.btnLiveLast.addEventListener('click', () =>
    setViewPly(state.positions.length - 1, true)
  );

  dom.btnAnalyzeLive.addEventListener('click', launchGameReview);
  dom.btnOfferDraw.addEventListener('click', handleOfferDrawClick);
  dom.btnLiveRematch.addEventListener('click', handleRematchClick);
  dom.btnResign.addEventListener('click', () => handleResign());

  window.addEventListener('beforeunload', () => {
    if (state.p2pConnected) {
      multiplayer.send({ type: 'LEAVE' });
    }
    multiplayer.disconnect({ silent: true });
    if (ranked && state.rankedSearching) {
      ranked.cancelMatchmaking({ silent: true });
    }
    if (ranked && state.isRanked) {
      ranked.leaveActiveMatchChannel();
    }
  });

  // Game Review navigation & Advantage Graph scrubbing
  dom.btnRevFirst.addEventListener('click', () => setViewPly(0, true));
  dom.btnRevPrev.addEventListener('click', () => setViewPly(state.viewPly - 1, true));
  dom.btnRevNext.addEventListener('click', () => setViewPly(state.viewPly + 1, true));
  dom.btnRevLast.addEventListener('click', () =>
    setViewPly(state.positions.length - 1, true)
  );
  dom.btnNextKey.addEventListener('click', jumpToNextKeyMove);

  const scrubGraph = (clientX) => {
    if (!state.analysisResult) return;
    const rect = dom.advantageGraphBox.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const maxPly = state.positions.length - 1;
    setViewPly(Math.round(ratio * maxPly), true);
  };

  let graphDragging = false;
  dom.advantageGraphBox.addEventListener('pointerdown', (e) => {
    graphDragging = true;
    scrubGraph(e.clientX);
  });
  window.addEventListener('pointermove', (e) => {
    if (graphDragging) scrubGraph(e.clientX);
  });
  window.addEventListener('pointerup', () => {
    graphDragging = false;
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (dom.authModal && !dom.authModal.classList.contains('hidden')) {
        closeAuthModal();
        return;
      }
      if (dom.profileModal && !dom.profileModal.classList.contains('hidden')) {
        closeProfileModal();
        return;
      }
    }

    const isEditableTarget = (el) => {
      const t = el?.tagName;
      return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || Boolean(el?.isContentEditable);
    };
    if (isEditableTarget(document.activeElement) || isEditableTarget(e.target)) {
      return;
    }

    if (e.key === 'Escape') {
      if (state.drag.active) {
        releaseActiveDragState();
      }
      if (!dom.themePopover.classList.contains('hidden')) {
        closeThemePopover();
      } else if (state.customArrows && state.customArrows.length > 0) {
        state.customArrows = [];
        renderBoardArrows();
      } else if (state.premoveQueue.length > 0 || state.premoveSelectedSq) {
        clearPremoveQueue({ render: true, playSound: true });
      } else if (state.selectedSquare) {
        state.selectedSquare = null;
        state.legalTargetsFromSelected = [];
        syncBoardInteractiveHighlights();
      } else if (state.promotionPending) {
        closePromotionModal();
      } else if (!dom.gameoverOverlay.classList.contains('hidden')) {
        dom.gameoverOverlay.classList.add('hidden');
      }
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setViewPly(state.viewPly - 1, true);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setViewPly(state.viewPly + 1, true);
    } else if (e.key === 'ArrowUp' || e.key === 'Home') {
      e.preventDefault();
      setViewPly(0, true);
    } else if (e.key === 'ArrowDown' || e.key === 'End') {
      e.preventDefault();
      setViewPly(state.positions.length - 1, true);
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      state.orientation = state.orientation === 'w' ? 'b' : 'w';
      renderAll();
    } else if (e.key === 'm' || e.key === 'M') {
      audio.toggleMute();
      updateMuteUi();
    }
  });
}

/* ==========================================================================
   Daily Puzzle, 3-Minute Puzzle Rush, Daily Streak & Profile Badges Engine
   ========================================================================== */

let puzzleAnimTimerId = null;
let puzzleRushTimerId = null;

function clearPuzzleTimers() {
  if (puzzleAnimTimerId !== null) {
    clearTimeout(puzzleAnimTimerId);
    puzzleAnimTimerId = null;
  }
}

function stopPuzzleRushTimer() {
  if (puzzleRushTimerId !== null) {
    clearInterval(puzzleRushTimerId);
    puzzleRushTimerId = null;
  }
}

function getDailyPuzzleForUtcDate(list, utcDateStr = getUtcDateString()) {
  if (!Array.isArray(list) || list.length === 0) return null;
  // Deterministic FNV-1a hash of YYYY-MM-DD so every player gets the exact same Daily Puzzle
  let h = 2166136261;
  for (let i = 0; i < utcDateStr.length; i++) {
    h ^= utcDateStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const idx = (h >>> 0) % list.length;
  return list[idx];
}

function pickPuzzleNearRating(list, targetRating, excludeIds = new Set()) {
  if (!Array.isArray(list) || list.length === 0) return null;
  let candidates = list.filter(
    (p) => !excludeIds.has(p.id) && Math.abs(p.rating - targetRating) <= 130
  );
  if (candidates.length === 0) {
    candidates = list.filter((p) => !excludeIds.has(p.id));
  }
  if (candidates.length === 0) {
    candidates = list;
  }
  candidates.sort((a, b) => Math.abs(a.rating - targetRating) - Math.abs(b.rating - targetRating));
  const poolSize = Math.min(candidates.length, 10);
  return candidates[Math.floor(Math.random() * poolSize)];
}

async function loadOfflinePuzzles() {
  if (state.puzzle.loaded && state.puzzle.list.length > 0) return state.puzzle.list;
  if (state.puzzle.loading || typeof fetch !== 'function') return state.puzzle.list;
  state.puzzle.loading = true;
  try {
    const resp = await fetch('./data/puzzles.json', { cache: 'force-cache' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (Array.isArray(data) && data.length > 0) {
      state.puzzle.list = data;
      state.puzzle.loaded = true;
    }
  } catch (err) {
    console.warn('Offline puzzles dataset load warning:', err);
  } finally {
    state.puzzle.loading = false;
    if (state.isPuzzleMode && !state.puzzle.activePuzzle && state.puzzle.list.length > 0) {
      loadDailyPuzzle();
    }
    renderPuzzlesPanel();
  }
  return state.puzzle.list;
}

async function recordUserDailyActivity() {
  const todayUtc = getUtcDateString();
  const nextLocal = computeNextDailyStreak(
    state.localStats.current_streak,
    state.localStats.last_active_date,
    todayUtc
  );
  state.localStats.current_streak = nextLocal.current_streak;
  state.localStats.last_active_date = nextLocal.last_active_date;
  saveLocalPuzzleAndStreakStats();

  if (ranked && state.authVerified) {
    try {
      await ranked.recordDailyActivity(todayUtc);
    } catch {
      // Non-fatal
    }
  }
  renderAccountControls();
  renderPuzzlesPanel();
  renderProfileModal();
}

async function unlockAchievementBadges(badgeIds = []) {
  if (!Array.isArray(badgeIds) || badgeIds.length === 0) return [];
  const existingLocal = new Set(state.localStats.badges || []);
  const newlyLocal = [];
  for (const id of badgeIds) {
    if (id && !existingLocal.has(id)) {
      existingLocal.add(id);
      newlyLocal.push(id);
    }
  }
  if (newlyLocal.length > 0) {
    state.localStats.badges = Array.from(existingLocal);
    saveLocalPuzzleAndStreakStats();
  }

  let newlyRemote = [];
  if (ranked && state.authVerified) {
    try {
      newlyRemote = await ranked.unlockBadges(badgeIds);
    } catch {
      // Non-fatal
    }
  }

  const newlyUnlocked = Array.from(new Set([...newlyLocal, ...newlyRemote]));
  if (newlyUnlocked.length > 0) {
    const names = newlyUnlocked
      .map((id) => {
        const def = BADGE_DEFINITIONS.find((b) => b.id === id);
        return def ? `${def.icon} ${def.label}` : id;
      })
      .join(', ');
    showTemporaryP2PInfoAlert(`Achievement Unlocked: ${names}!`);
    renderProfileModal();
  }
  return newlyUnlocked;
}

async function enterPuzzleMode(subMode = 'daily') {
  clearPuzzleTimers();
  stopPuzzleRushTimer();
  state.isPuzzleMode = true;
  state.puzzle.subMode = subMode === 'rush' ? 'rush' : 'daily';
  state.puzzle.rushActive = false;
  state.matchActive = false;
  state.gameOver = null;
  state.isSampleGame = false;
  state.aiThinking = false;
  clearPremoveQueue({ render: false, playSound: false });
  stopClockLoop();
  engine.abortActiveTasks();
  dom.gameoverOverlay.classList.add('hidden');

  await loadOfflinePuzzles();

  if (state.puzzle.subMode === 'daily') {
    loadDailyPuzzle();
  } else {
    state.puzzle.activePuzzle = null;
    state.puzzle.feedback = null;
    renderAll();
  }
}

function exitPuzzleMode({ restoreDefaultBoard = true } = {}) {
  clearPuzzleTimers();
  stopPuzzleRushTimer();
  state.isPuzzleMode = false;
  state.puzzle.rushActive = false;
  state.puzzle.awaitingSetupAnim = false;
  state.puzzle.awaitingReplyAnim = false;
  state.puzzle.hintSquare = null;
  if (restoreDefaultBoard) {
    resetBoardState({
      playerColor: 'w',
      level: state.setupLevel,
      seconds: state.setupSeconds,
      increment: state.setupIncrement,
      startActive: false
    });
  }
}

function switchPuzzleSubMode(subMode) {
  const next = subMode === 'rush' ? 'rush' : 'daily';
  if (state.puzzle.rushActive && next !== 'rush') {
    finishPuzzleRush('ended');
  }
  state.puzzle.subMode = next;
  state.puzzle.feedback = null;
  state.puzzle.hintSquare = null;
  if (next === 'daily') {
    loadDailyPuzzle();
  } else {
    renderAll();
  }
}

function loadPuzzleIntoBoard(puzzle, { isDailySlot = false, setupDelayMs = 340 } = {}) {
  clearPuzzleTimers();
  if (!puzzle || !puzzle.fen || !Array.isArray(puzzle.moves) || puzzle.moves.length < 2) {
    return;
  }

  let chessInit;
  try {
    chessInit = new Chess(puzzle.fen);
  } catch {
    return;
  }

  // moves[0] is the opponent's setup move -> player's color is the opposite of fen's initial turn
  const setupColor = chessInit.turn();
  const playerColor = setupColor === 'w' ? 'b' : 'w';

  state.chess = chessInit;
  state.playerColor = playerColor;
  state.orientation = playerColor;
  state.selectedSquare = null;
  state.legalTargetsFromSelected = [];
  state.customArrows = [];
  state.promotionPending = null;
  state.positions = [createPositionSnapshot(state.chess, 0, null)];
  state.moveRecords = [];
  state.viewPly = 0;

  state.puzzle.activePuzzle = puzzle;
  state.puzzle.isDailySlot = isDailySlot;
  state.puzzle.stepIndex = 0;
  state.puzzle.solved = false;
  state.puzzle.failed = false;
  state.puzzle.failedOnThisPuzzle = false;
  state.puzzle.hintSquare = null;
  state.puzzle.awaitingSetupAnim = true;
  state.puzzle.awaitingReplyAnim = false;
  if (!state.puzzle.rushActive) {
    state.puzzle.feedback = null;
  }

  renderAll();

  const applySetupMove = () => {
    puzzleAnimTimerId = null;
    if (!state.isPuzzleMode || state.puzzle.activePuzzle !== puzzle) return;
    const rawUci = puzzle.moves[0];
    const uci = normalizeStandardUciMove(state.chess.fen(), rawUci) || rawUci;
    const mv = state.chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined
    });
    if (mv) {
      const snap = createPositionSnapshot(state.chess, 1, { from: mv.from, to: mv.to });
      state.positions.push(snap);
      state.moveRecords.push({
        ply: 1,
        moveNumber: 1,
        color: mv.color,
        san: mv.san,
        uci: `${mv.from}${mv.to}${mv.promotion || ''}`,
        from: mv.from,
        to: mv.to,
        piece: mv.piece,
        captured: mv.captured || null,
        promotion: mv.promotion || null
      });
      state.viewPly = state.positions.length - 1;
      audio.playForMove(mv, { inCheck: snap.inCheck, isGameOver: false });
    }
    state.puzzle.stepIndex = 1;
    state.puzzle.awaitingSetupAnim = false;
    renderAll();
  };

  if (setupDelayMs <= 0) {
    applySetupMove();
  } else {
    puzzleAnimTimerId = setTimeout(applySetupMove, setupDelayMs);
  }
}

function loadDailyPuzzle() {
  if (!state.puzzle.list.length) return;
  const todayUtc = getUtcDateString();
  const daily = getDailyPuzzleForUtcDate(state.puzzle.list, todayUtc);
  if (daily) {
    loadPuzzleIntoBoard(daily, { isDailySlot: true });
  }
}

function retryCurrentDailyPuzzle() {
  if (!state.puzzle.activePuzzle) {
    loadDailyPuzzle();
    return;
  }
  loadPuzzleIntoBoard(state.puzzle.activePuzzle, {
    isDailySlot: state.puzzle.isDailySlot
  });
}

function loadNextRandomPracticePuzzle() {
  if (!state.puzzle.list.length) return;
  const myRating = getEffectivePuzzleRating();
  const exclude = new Set(state.puzzle.activePuzzle ? [state.puzzle.activePuzzle.id] : []);
  const next = pickPuzzleNearRating(state.puzzle.list, myRating, exclude);
  if (next) {
    loadPuzzleIntoBoard(next, { isDailySlot: false });
  }
}

function showPuzzleHint() {
  const p = state.puzzle;
  if (!p.activePuzzle || p.solved || p.awaitingSetupAnim || p.awaitingReplyAnim) return;
  const expectedRaw = p.activePuzzle.moves[p.stepIndex];
  if (!expectedRaw || expectedRaw.length < 4) return;
  const uci = normalizeStandardUciMove(state.chess.fen(), expectedRaw) || expectedRaw;
  p.hintSquare = uci.slice(0, 2);
  p.feedback = {
    type: 'hint',
    text: `Hint: Look closely at the piece on ${p.hintSquare.toUpperCase()}!`
  };
  renderAll();
}

function playPuzzleSolution() {
  const p = state.puzzle;
  if (!p.activePuzzle || p.solved || p.awaitingSetupAnim || p.awaitingReplyAnim) return;
  p.failedOnThisPuzzle = true;
  p.hintSquare = null;
  p.awaitingReplyAnim = true;
  p.feedback = { type: 'hint', text: 'Playing tactical solution...' };

  const playStep = () => {
    puzzleAnimTimerId = null;
    if (!state.isPuzzleMode || !p.activePuzzle) return;
    if (p.stepIndex >= p.activePuzzle.moves.length) {
      p.awaitingReplyAnim = false;
      p.failed = true;
      p.feedback = { type: 'hint', text: 'Solution revealed — click Retry or Next Tactic!' };
      renderAll();
      return;
    }
    const rawUci = p.activePuzzle.moves[p.stepIndex];
    const uci = normalizeStandardUciMove(state.chess.fen(), rawUci) || rawUci;
    const mv = state.chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined
    });
    if (mv) {
      const ply = state.positions.length;
      const snap = createPositionSnapshot(state.chess, ply, { from: mv.from, to: mv.to });
      state.positions.push(snap);
      state.moveRecords.push({
        ply,
        moveNumber: Math.ceil(ply / 2),
        color: mv.color,
        san: mv.san,
        uci: `${mv.from}${mv.to}${mv.promotion || ''}`,
        from: mv.from,
        to: mv.to,
        piece: mv.piece
      });
      state.viewPly = state.positions.length - 1;
      audio.playForMove(mv, { inCheck: snap.inCheck, isGameOver: false });
    }
    p.stepIndex++;
    renderAll();
    puzzleAnimTimerId = setTimeout(playStep, 420);
  };
  playStep();
}

async function handlePuzzlePlayerMove(fromSq, toSq, promotion) {
  const p = state.puzzle;
  const active = p.activePuzzle;
  if (!active || p.solved || p.failed || p.awaitingSetupAnim || p.awaitingReplyAnim) return;

  const expectedRaw = active.moves[p.stepIndex];
  if (!expectedRaw) return;
  const expectedUci = normalizeStandardUciMove(state.chess.fen(), expectedRaw) || expectedRaw;
  const playedUci = `${fromSq}${toSq}${promotion || ''}`;

  // Validate move legality via chess.js first
  const testChess = new Chess(state.chess.fen());
  const testMove = testChess.move({ from: fromSq, to: toSq, promotion: promotion || undefined });
  if (!testMove) return;

  const isInstantMateAccepted = testChess.isCheckmate();
  const isCorrect = playedUci === expectedUci || isInstantMateAccepted;

  state.selectedSquare = null;
  state.legalTargetsFromSelected = [];
  p.hintSquare = null;

  if (!isCorrect) {
    audio.playPremoveCancel();
    p.failedOnThisPuzzle = true;

    if (p.subMode === 'rush' && p.rushActive) {
      p.rushStrikes++;
      p.rushHistory.push({ id: active.id, rating: active.rating, ok: false });
      p.failed = true;
      p.feedback = {
        type: 'error',
        text: `✗ Strike ${p.rushStrikes} / 3!`
      };
      renderAll();

      if (p.rushStrikes >= 3) {
        finishPuzzleRush('strikes');
      } else {
        puzzleAnimTimerId = setTimeout(() => {
          puzzleAnimTimerId = null;
          if (state.isPuzzleMode && state.puzzle.rushActive) {
            loadNextRushPuzzle();
          }
        }, 520);
      }
      return;
    }

    // Daily / Practice Puzzle wrong move: keep position intact so player can retry
    p.feedback = {
      type: 'error',
      text: `Not quite (${testMove.san}) — try another tactical move!`
    };
    renderAll();
    return;
  }

  // CORRECT MOVE -> commit to puzzle board
  const mv = state.chess.move({ from: fromSq, to: toSq, promotion: promotion || undefined });
  const ply = state.positions.length;
  const snap = createPositionSnapshot(state.chess, ply, { from: mv.from, to: mv.to });
  state.positions.push(snap);
  state.moveRecords.push({
    ply,
    moveNumber: Math.ceil(ply / 2),
    color: mv.color,
    san: mv.san,
    uci: `${mv.from}${mv.to}${mv.promotion || ''}`,
    from: mv.from,
    to: mv.to,
    piece: mv.piece
  });
  state.viewPly = state.positions.length - 1;
  p.stepIndex++;

  const puzzleComplete = isInstantMateAccepted || p.stepIndex >= active.moves.length;

  if (puzzleComplete) {
    p.solved = true;
    audio.playGameOver('win');

    if (p.subMode === 'rush' && p.rushActive) {
      p.rushScore++;
      p.rushHistory.push({ id: active.id, rating: active.rating, ok: true });
      const bump = p.rushScore < 5 ? 65 : p.rushScore < 12 ? 90 : 115;
      p.rushCurrentTargetRating = Math.min(2400, p.rushCurrentTargetRating + bump);
      p.feedback = {
        type: 'success',
        text: `✓ Solved! Score: ${p.rushScore} (next ~${p.rushCurrentTargetRating} ELO)`
      };
      renderAll();
      puzzleAnimTimerId = setTimeout(() => {
        puzzleAnimTimerId = null;
        if (state.isPuzzleMode && state.puzzle.rushActive) {
          loadNextRushPuzzle();
        }
      }, 420);
      return;
    }

    // Daily / Rated Puzzle solved! Calculate ELO rating change & persist to Supabase profiles.puzzle_rating
    const todayUtc = getUtcDateString();
    const alreadyScoredDailyToday =
      p.isDailySlot && state.localStats.daily_completed_date === todayUtc;
    const myPrevRating = getEffectivePuzzleRating();
    const calc = calculatePuzzleRatingChange(myPrevRating, active.rating, !p.failedOnThisPuzzle);

    if (!alreadyScoredDailyToday) {
      if (p.isDailySlot) {
        state.localStats.daily_completed_date = todayUtc;
      }
      state.localStats.puzzle_rating = calc.ratingAfter;
      const nextStreak = computeNextDailyStreak(
        state.localStats.current_streak,
        state.localStats.last_active_date,
        todayUtc
      );
      state.localStats.current_streak = nextStreak.current_streak;
      state.localStats.last_active_date = nextStreak.last_active_date;
      saveLocalPuzzleAndStreakStats();

      const sign = calc.delta >= 0 ? '+' : '';
      p.feedback = {
        type: 'success',
        text: `✓ Puzzle Solved! Puzzle ELO: ${calc.ratingBefore} → ${calc.ratingAfter} (${sign}${calc.delta})`
      };

      if (ranked && state.authVerified) {
        ranked
          .updatePuzzleStats({
            newPuzzleRating: calc.ratingAfter,
            markDailyActive: true,
            todayUtcStr: todayUtc
          })
          .then(() => {
            renderAccountControls();
            renderPuzzlesPanel();
            renderProfileModal();
          })
          .catch(() => {});
      }
    } else {
      p.feedback = {
        type: 'success',
        text: '✓ Daily Puzzle Solved! (Already rated today — try Next Tactic!)'
      };
    }

    renderAll();
    return;
  }

  // More moves remain in this puzzle -> animate opponent's reply automatically!
  audio.playForMove(mv, { inCheck: snap.inCheck, isGameOver: false });
  p.awaitingReplyAnim = true;
  p.feedback = { type: 'success', text: `✓ ${mv.san}! Find the next move...` };
  renderAll();

  puzzleAnimTimerId = setTimeout(() => {
    puzzleAnimTimerId = null;
    if (!state.isPuzzleMode || state.puzzle.activePuzzle !== active) return;
    const replyRaw = active.moves[p.stepIndex];
    if (replyRaw) {
      const replyUci = normalizeStandardUciMove(state.chess.fen(), replyRaw) || replyRaw;
      const repMv = state.chess.move({
        from: replyUci.slice(0, 2),
        to: replyUci.slice(2, 4),
        promotion: replyUci.length > 4 ? replyUci[4] : undefined
      });
      if (repMv) {
        const rPly = state.positions.length;
        const rSnap = createPositionSnapshot(state.chess, rPly, {
          from: repMv.from,
          to: repMv.to
        });
        state.positions.push(rSnap);
        state.moveRecords.push({
          ply: rPly,
          moveNumber: Math.ceil(rPly / 2),
          color: repMv.color,
          san: repMv.san,
          uci: `${repMv.from}${repMv.to}${repMv.promotion || ''}`,
          from: repMv.from,
          to: repMv.to,
          piece: repMv.piece
        });
        state.viewPly = state.positions.length - 1;
        audio.playForMove(repMv, { inCheck: rSnap.inCheck, isGameOver: false });
      }
      p.stepIndex++;
    }
    p.awaitingReplyAnim = false;
    renderAll();
  }, 300);
}

function loadNextRushPuzzle() {
  const p = state.puzzle;
  if (!p.list.length) return;
  const next = pickPuzzleNearRating(p.list, p.rushCurrentTargetRating, p.rushUsedIds);
  if (!next) return;
  p.rushUsedIds.add(next.id);
  loadPuzzleIntoBoard(next, { isDailySlot: false, setupDelayMs: 220 });
}

async function startPuzzleRush() {
  audio.ensureContext();
  await loadOfflinePuzzles();
  if (!state.puzzle.list.length) return;

  clearPuzzleTimers();
  stopPuzzleRushTimer();

  const p = state.puzzle;
  state.isPuzzleMode = true;
  p.subMode = 'rush';
  p.rushActive = true;
  p.rushScore = 0;
  p.rushStrikes = 0;
  p.rushRemainingMs = 180000; // 3:00
  p.rushEndPerf = performance.now() + 180000;
  p.rushCurrentTargetRating = 820;
  p.rushUsedIds = new Set();
  p.rushHistory = [];
  p.feedback = { type: 'hint', text: '3-Minute Rush Started! Solve fast — 3 strikes ends the run.' };

  audio.playGameStart();
  loadNextRushPuzzle();

  puzzleRushTimerId = setInterval(() => {
    if (!state.isPuzzleMode || !state.puzzle.rushActive) {
      stopPuzzleRushTimer();
      return;
    }
    const rem = Math.max(0, state.puzzle.rushEndPerf - performance.now());
    state.puzzle.rushRemainingMs = rem;
    updateRushTimerDisplay();
    if (rem <= 0) {
      finishPuzzleRush('timeout');
    }
  }, 200);
}

async function finishPuzzleRush(reason = 'timeout') {
  clearPuzzleTimers();
  stopPuzzleRushTimer();
  const p = state.puzzle;
  if (!p.rushActive && reason !== 'strikes' && reason !== 'timeout') return;

  p.rushActive = false;
  const finalScore = p.rushScore;
  const prevBest = getEffectiveRushBest();
  const isNewRecord = finalScore > prevBest;
  const todayUtc = getUtcDateString();

  if (finalScore > state.localStats.puzzle_rush_best) {
    state.localStats.puzzle_rush_best = finalScore;
  }
  if (finalScore > 0) {
    const nextStreak = computeNextDailyStreak(
      state.localStats.current_streak,
      state.localStats.last_active_date,
      todayUtc
    );
    state.localStats.current_streak = nextStreak.current_streak;
    state.localStats.last_active_date = nextStreak.last_active_date;
  }
  if (finalScore >= 10) {
    const bSet = new Set(state.localStats.badges || []);
    bSet.add('puzzle_streak_10');
    state.localStats.badges = Array.from(bSet);
  }
  saveLocalPuzzleAndStreakStats();

  const reasonLabel =
    reason === 'strikes' ? '3 Strikes!' : reason === 'timeout' ? "Time's Up!" : 'Run Ended';
  p.feedback = {
    type: finalScore > 0 ? 'success' : 'error',
    text: `${reasonLabel} Final Score: ${finalScore}${isNewRecord ? ' 🏆 NEW HIGH SCORE!' : ''}`
  };
  audio.playGameOver(finalScore >= 5 ? 'win' : 'loss');

  if (ranked && state.authVerified) {
    try {
      const res = await ranked.updatePuzzleStats({
        puzzleRushScore: finalScore,
        markDailyActive: finalScore > 0,
        todayUtcStr: todayUtc
      });
      if (res && res.newlyUnlockedBadges && res.newlyUnlockedBadges.length > 0) {
        showTemporaryP2PInfoAlert('Achievement Unlocked: ⚡ Rush 10+!');
      }
    } catch {
      // Non-fatal
    }
  }

  renderAll();
}

function updateRushTimerDisplay() {
  if (!dom.rushTimerDisplay) return;
  const totalSec = Math.ceil(Math.max(0, state.puzzle.rushRemainingMs) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = String(totalSec % 60).padStart(2, '0');
  dom.rushTimerDisplay.textContent = `${mins}:${secs}`;
  dom.rushTimerDisplay.classList.toggle('is-low', state.puzzle.rushActive && totalSec <= 20);
  if (state.isPuzzleMode && state.puzzle.subMode === 'rush') {
    renderClocks();
  }
}

function renderPuzzlesPanel() {
  if (!dom.setupPuzzlesControls) return;
  const p = state.puzzle;
  const isDaily = p.subMode !== 'rush';

  if (dom.puzzleSubtabDaily) {
    dom.puzzleSubtabDaily.classList.toggle('active', isDaily);
    dom.puzzleSubtabDaily.setAttribute('aria-selected', String(isDaily));
  }
  if (dom.puzzleSubtabRush) {
    dom.puzzleSubtabRush.classList.toggle('active', !isDaily);
    dom.puzzleSubtabRush.setAttribute('aria-selected', String(!isDaily));
  }
  if (dom.puzzleDailyCard) dom.puzzleDailyCard.classList.toggle('hidden', !isDaily);
  if (dom.puzzleRushCard) dom.puzzleRushCard.classList.toggle('hidden', isDaily);

  if (dom.puzzleUserRating) dom.puzzleUserRating.textContent = String(getEffectivePuzzleRating());
  if (dom.puzzleRushBest) dom.puzzleRushBest.textContent = String(getEffectiveRushBest());
  if (dom.puzzleUserStreak) dom.puzzleUserStreak.textContent = `🔥 ${getEffectiveCurrentStreak()}`;

  const active = p.activePuzzle;
  const turnText = !active
    ? 'Loading puzzles...'
    : p.awaitingSetupAnim
      ? 'Watch opponent move...'
      : state.playerColor === 'w'
        ? 'White to move — find the best tactic!'
        : 'Black to move — find the best tactic!';

  if (isDaily) {
    if (dom.puzzleDailyTitle) {
      dom.puzzleDailyTitle.textContent = p.isDailySlot ? 'Daily Puzzle' : 'Rated Tactic';
    }
    if (dom.puzzleDailyRatingPill) {
      dom.puzzleDailyRatingPill.textContent = active ? `${active.rating} ELO` : '----';
    }
    if (dom.puzzleDailyTurnBadge) {
      dom.puzzleDailyTurnBadge.textContent = turnText;
    }
    if (dom.puzzleDailyDate) {
      dom.puzzleDailyDate.textContent = p.isDailySlot
        ? `UTC ${getUtcDateString()}`
        : active
          ? `ID #${active.id}`
          : '';
    }
    if (dom.puzzleDailyThemes) {
      dom.puzzleDailyThemes.innerHTML = '';
      const themes = active && Array.isArray(active.themes) ? active.themes.slice(0, 4) : [];
      for (const th of themes) {
        const chip = document.createElement('span');
        chip.className = 'puzzle-theme-chip';
        chip.textContent = th.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
        dom.puzzleDailyThemes.appendChild(chip);
      }
    }
    if (dom.puzzleDailyFeedback) {
      if (p.feedback && p.feedback.text) {
        dom.puzzleDailyFeedback.textContent = p.feedback.text;
        dom.puzzleDailyFeedback.className = `puzzle-feedback-banner is-${p.feedback.type || 'hint'}`;
      } else {
        dom.puzzleDailyFeedback.className = 'puzzle-feedback-banner hidden';
      }
    }
    if (dom.btnPuzzleHint) dom.btnPuzzleHint.disabled = !active || p.solved || p.failed;
    if (dom.btnPuzzleSolution) dom.btnPuzzleSolution.disabled = !active || p.solved || p.failed;
  } else {
    updateRushTimerDisplay();
    if (dom.rushScoreDisplay) dom.rushScoreDisplay.textContent = String(p.rushScore);
    if (dom.rushLivesDisplay) {
      const remLives = Math.max(0, 3 - p.rushStrikes);
      dom.rushLivesDisplay.textContent = '❤️'.repeat(remLives) + '🖤'.repeat(3 - remLives);
    }
    if (dom.rushTurnBadge) {
      dom.rushTurnBadge.textContent = p.rushActive ? turnText : 'Ready for 3-Minute Rush';
    }
    if (dom.rushCurrentRating) {
      dom.rushCurrentRating.textContent = active
        ? `${active.rating} ELO`
        : `~${p.rushCurrentTargetRating} ELO`;
    }
    if (dom.rushFeedback) {
      if (p.feedback && p.feedback.text) {
        dom.rushFeedback.textContent = p.feedback.text;
        dom.rushFeedback.className = `puzzle-feedback-banner is-${p.feedback.type || 'hint'}`;
      } else {
        dom.rushFeedback.className = 'puzzle-feedback-banner hidden';
      }
    }
    if (dom.rushHistoryStrip) {
      dom.rushHistoryStrip.innerHTML = '';
      for (const item of p.rushHistory.slice(-18)) {
        const pill = document.createElement('span');
        pill.className = `rush-pill ${item.ok ? 'is-ok' : 'is-miss'}`;
        pill.textContent = `${item.ok ? '✓' : '✗'} ${item.rating}`;
        dom.rushHistoryStrip.appendChild(pill);
      }
    }
    if (dom.btnRushStart) dom.btnRushStart.classList.toggle('hidden', p.rushActive);
    if (dom.btnRushStop) dom.btnRushStop.classList.toggle('hidden', !p.rushActive);
  }
}

function renderAll() {
  renderTopbarModeTabs();
  renderAccountControls();
  renderRankedLobby();
  renderLeaderboard();
  renderPuzzlesPanel();
  renderP2PLobby();
  renderP2PAlertBar();
  renderBoard();
  renderEvalBar();
  renderPlayerCards();
  renderOpeningBanner();
  renderQuickChatWidget();
  renderLiveHeader();
  renderLiveMoveHistory();
  if (state.activeTab === 'analysis') {
    renderAnalysisPanel();
  }
}

/* ==========================================================================
   Bootstrap
   ========================================================================== */

function initApp() {
  populateDifficultySelector();
  populateThemeSelectors();
  applyTheme(state.themeId);
  initCoachAvatarFallback();
  updateMuteUi();
  resetBoardState({
    playerColor: 'w',
    level: state.setupLevel,
    seconds: state.setupSeconds,
    increment: state.setupIncrement,
    startActive: false
  });
  setupBoardInteractions();
  bindUiControls();
  renderAll();

  // Load offline ECO Opening Explorer & Tactical Puzzles datasets (non-blocking)
  loadOfflineEcoOpenings();
  loadOfflinePuzzles();

  // Initialize Supabase Auth & Ranked session listener (non-blocking)
  if (ranked) {
    ranked.init().catch((err) => {
      console.warn('Supabase Ranked init warning:', err);
    });
  }

  // Warm up Stockfish Web Worker immediately in background
  engine.init().catch((err) => {
    console.warn('Initial Stockfish preload error:', err);
  });
}

initApp();
