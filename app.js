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
  computeRealisticBotDelayMs
} from './engine.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

const STORAGE_KEY_NICKNAME = 'amethyst_chess_nickname';
const STORAGE_KEY_THEME = 'amethyst_chess_theme';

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
export function evaluateMoveSacrifice({ move, idx, positions, bestReplyUci }) {
  const noSac = { isTrueSacrifice: false, isRookSacrifice: false, netSacrificed: 0 };
  if (!move || move.promotion || !move.fenBefore || !move.fenAfter) {
    return noSac;
  }

  let chessAfter;
  try {
    chessAfter = new Chess(move.fenAfter);
  } catch {
    return noSac;
  }

  if (chessAfter.isCheckmate() || chessAfter.isDraw()) {
    return noSac;
  }

  const moverColor = move.color;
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

  let chessBefore = null;
  let chessPrevOppTurn = null;
  let bestNetSacrificed = 0;
  let sacrificedRook = false;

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
      }
      if (victimPiece.type === 'r') {
        sacrificedRook = true;
      }
    }
  }

  if (bestNetSacrificed >= 2) {
    return {
      isTrueSacrifice: true,
      isRookSacrifice: sacrificedRook,
      netSacrificed: bestNetSacrificed
    };
  }
  return noSac;
}

function convertUciToSan(fen, uci) {
  if (!fen || !uci || uci.length < 4) return uci || '';
  try {
    const temp = new Chess(fen);
    const move = temp.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined
    });
    return move ? move.san : uci;
  } catch {
    return uci;
  }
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
  setupSide: 'w', // 'w' | 'b' | 'random'
  setupSeconds: 600, // 0 = Unlimited
  setupIncrement: 0, // Fischer increment in seconds (e.g. 10 for 15+10)
  setupTimeLabel: 'Rapid 10+0',
  setupLevel: 4, // 1..10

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

  // UI tabs & Analysis state
  activeTab: 'setup', // 'setup' | 'play' | 'analysis'
  analysisRunning: false,
  analysisResult: null // Output of engine.analyzeFullGame()
};

function getPlayerNickname() {
  const clean = (state.playerNickname || '').trim();
  return clean.length > 0 ? clean.slice(0, 18) : 'Player';
}

function getPlayerAvatarInitials() {
  const name = getPlayerNickname();
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

/* ==========================================================================
   DOM References
   ========================================================================== */

const dom = {
  enginePill: document.getElementById('engine-status-pill'),
  engineText: document.getElementById('engine-status-text'),
  themeMenuWrap: document.getElementById('theme-menu-wrap'),
  btnTheme: document.getElementById('btn-board-theme'),
  topbarThemeLabel: document.getElementById('topbar-theme-label'),
  themePopover: document.getElementById('theme-popover'),
  btnFlip: document.getElementById('btn-flip'),
  btnMute: document.getElementById('btn-mute'),
  iconSoundOn: document.getElementById('icon-sound-on'),
  iconSoundOff: document.getElementById('icon-sound-off'),
  btnTopNewGame: document.getElementById('btn-top-new-game'),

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
  btnGameoverAnalyze: document.getElementById('btn-gameover-analyze'),
  btnGameoverNew: document.getElementById('btn-gameover-new'),

  // Tabs
  tabBtnSetup: document.getElementById('tab-btn-setup'),
  tabBtnPlay: document.getElementById('tab-btn-play'),
  tabBtnAnalysis: document.getElementById('tab-btn-analysis'),
  panelSetup: document.getElementById('panel-setup'),
  panelPlay: document.getElementById('panel-play'),
  panelAnalysis: document.getElementById('panel-analysis'),

  // Setup controls
  nicknameInput: document.getElementById('nickname-input'),
  sideSelector: document.getElementById('side-selector'),
  timeSelector: document.getElementById('time-selector'),
  levelGrid: document.getElementById('level-grid'),
  selectedEloPill: document.getElementById('selected-elo-pill'),
  levelDetailTitle: document.getElementById('level-detail-title'),
  levelDetailElo: document.getElementById('level-detail-elo'),
  levelDetailDesc: document.getElementById('level-detail-desc'),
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
  btnNextKey: document.getElementById('btn-next-key')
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
  startActive = true
} = {}) {
  matchGeneration++;
  engine.abortActiveTasks();
  stopClockLoop();

  state.chess = new Chess();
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

  state.analysisRunning = false;
  state.analysisResult = null;

  dom.promotionModal.classList.add('hidden');
  dom.gameoverOverlay.classList.add('hidden');

  engine.startNewGame().catch(() => {});
}

function startNewMatchFromSetup() {
  audio.ensureContext();
  const chosenSide =
    state.setupSide === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : state.setupSide;

  resetBoardState({
    playerColor: chosenSide,
    level: state.setupLevel,
    seconds: state.setupSeconds,
    increment: state.setupIncrement,
    startActive: true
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
  if (state.activeTab === 'analysis') return false;
  if (state.gameOver || state.promotionPending || state.aiThinking) return false;
  if (state.viewPly !== state.positions.length - 1) return false;

  // Allow seamless instant move from initial setup board if White pieces are dragged directly
  if (!state.matchActive && state.moveRecords.length === 0) {
    return state.chess.turn() === 'w' && state.setupSide !== 'b';
  }
  return state.matchActive && state.chess.turn() === state.playerColor;
}

function tryPlayerMove(fromSq, toSq) {
  if (!canUserMoveNow()) return false;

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
        commitMove({ from: pending.from, to: pending.to, promotion: p.code });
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

function commitMove({ from, to, promotion, isPremove = false }) {
  const fenBefore = state.chess.fen();
  let moveObj;
  try {
    moveObj = state.chess.move({ from, to, promotion });
  } catch {
    return null;
  }
  if (!moveObj) return null;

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

  const over = state.chess.isGameOver();

  // Apply Fischer increment (e.g. +10s in 15+10 Rapid) on completed move
  if (state.matchActive && !state.unlimitedTime && !over && state.incrementMs > 0) {
    state.clocksMs[moveObj.color] += state.incrementMs;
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
    // If the bot just completed its move and the player has queued pre-move(s),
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
          isPremove: true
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

    if (state.showLiveEval && state.chess.turn() === state.playerColor) {
      updateOptionalLiveEval();
    }
    if (state.matchActive && state.chess.turn() !== state.playerColor) {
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
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  const nick = getPlayerNickname();
  const c = state.chess;
  let winner = null;
  let title = 'Game Drawn';
  let subtitle = 'Draw';
  let badge = 'DRAW';

  if (c.isCheckmate()) {
    winner = c.turn() === 'w' ? 'b' : 'w';
    const winnerLabel = winner === 'w' ? 'White' : 'Black';
    const playerWon = winner === state.playerColor;
    badge = playerWon ? 'VICTORY' : 'CHECKMATE';
    title = playerWon ? `${nick} Wins!` : 'Checkmate';
    subtitle = playerWon
      ? `${nick} (${winnerLabel}) wins by checkmate`
      : `Stockfish Lv. ${state.difficultyLevel} (${winnerLabel}) wins by checkmate`;
  } else if (c.isStalemate()) {
    title = 'Stalemate';
    subtitle = 'Game drawn by stalemate';
  } else if (c.isThreefoldRepetition()) {
    title = 'Repetition Draw';
    subtitle = 'Game drawn by threefold repetition';
  } else if (c.isInsufficientMaterial()) {
    title = 'Insufficient Material';
    subtitle = 'Neither side has sufficient mating material';
  } else if (c.isDraw()) {
    const halfmoveClock = parseInt(c.fen().split(' ')[4] || '0', 10);
    if (halfmoveClock >= 100) {
      title = '50-Move Rule';
      subtitle = 'Game drawn by the 50-move rule';
    } else {
      title = 'Game Drawn';
      subtitle = 'Draw by chess rules';
    }
  }

  const outcome =
    winner === null ? 'draw' : winner === state.playerColor ? 'win' : 'loss';

  state.gameOver = { outcome, winner, title, subtitle, badge };
  audio.playGameOver(outcome);
  showGameOverModal();
}

function handleFlagTimeout(flaggedColor) {
  state.matchActive = false;
  state.aiThinking = false;
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  const nick = getPlayerNickname();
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
      title: playerWon ? `${nick} Won on Time!` : 'Time Out',
      subtitle: playerWon
        ? `${nick} (${otherLabel}) wins on time`
        : `${nick} flagged — Stockfish Lv. ${state.difficultyLevel} wins on time`
    };
    audio.playGameOver(playerWon ? 'win' : 'loss');
  }

  renderAll();
  showGameOverModal();
}

function handleResign() {
  if (!state.matchActive || state.gameOver) return;
  state.matchActive = false;
  state.aiThinking = false;
  clearPremove(false);
  stopClockLoop();
  engine.abortActiveTasks();

  const nick = getPlayerNickname();
  const aiColor = state.playerColor === 'w' ? 'b' : 'w';
  const aiLabel = aiColor === 'w' ? 'White' : 'Black';

  state.gameOver = {
    outcome: 'loss',
    winner: aiColor,
    badge: 'RESIGNATION',
    title: `${nick} Resigned`,
    subtitle: `Stockfish Lv. ${state.difficultyLevel} (${aiLabel}) wins by resignation`
  };
  audio.playGameOver('loss');
  renderAll();
  showGameOverModal();
}

function showGameOverModal() {
  if (!state.gameOver) return;
  dom.gameoverBadge.textContent = state.gameOver.badge;
  dom.gameoverTitle.textContent = state.gameOver.title;
  dom.gameoverSubtitle.textContent = state.gameOver.subtitle;
  dom.btnGameoverAnalyze.disabled = state.moveRecords.length === 0;
  dom.gameoverOverlay.classList.remove('hidden');
}

/* ==========================================================================
   Post-Game Analysis (Chess.com Style Game Review)
   ========================================================================== */

async function launchGameReview() {
  dom.gameoverOverlay.classList.add('hidden');

  // If match is still actively running, end clocks/live play cleanly so review can inspect freely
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
  state.analysisResult = null;
  dom.analysisProgressCard.classList.remove('hidden');
  dom.analysisProgressFill.style.width = '2%';
  dom.analysisProgressPct.textContent = '0%';
  dom.analysisProgressText.textContent = `Evaluating position 1 of ${state.positions.length}...`;
  dom.accWhiteVal.textContent = '...';
  dom.accBlackVal.textContent = '...';
  renderAll();

  try {
    const result = await engine.analyzeFullGame({
      positions: state.positions,
      moves: state.moveRecords,
      uciToSanHelper: convertUciToSan,
      sacrificeEvaluator: evaluateMoveSacrifice,
      onProgress({ current, total, percent }) {
        dom.analysisProgressFill.style.width = `${percent}%`;
        dom.analysisProgressPct.textContent = `${percent}%`;
        dom.analysisProgressText.textContent = `Stockfish analyzing move ${Math.min(
          current,
          total
        )} / ${total}...`;
      }
    });

    state.analysisRunning = false;
    dom.analysisProgressCard.classList.add('hidden');

    if (!result || result.aborted) return;

    state.analysisResult = result;
    // Jump to move 1 (or keep user's current viewPly if they already clicked around)
    if (state.viewPly === 0 && state.moveRecords.length > 0) {
      state.viewPly = state.moveRecords.length;
    }
    renderAll();
    scrollMoveListToActive(dom.analysisMovesContainer);
  } catch (err) {
    console.error('Post-game analysis error:', err);
    state.analysisRunning = false;
    dom.analysisProgressText.textContent = 'Analysis failed — please check network/Stockfish.';
  }
}

function loadSampleOperaGame() {
  audio.ensureContext();
  resetBoardState({
    playerColor: 'w',
    level: 8,
    seconds: 0,
    startActive: false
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
  state.viewPly = clamped;
  state.selectedSquare = null;
  state.legalTargetsFromSelected = [];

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

  const legalMap = new Map();
  for (const m of state.legalTargetsFromSelected) {
    if (!legalMap.has(m.to)) {
      legalMap.set(m.to, m);
    }
  }

  const interactive = canUserMoveNow();
  const canPremove = canUserQueuePremoveNow();
  const vState = canPremove ? ensureVirtualPremoveState() : null;
  const highlightedPremoveSquares =
    canPremove && vState && state.premoveQueue.length > 0
      ? vState.highlightedSquares
      : null;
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
 * Draws crisp SVG polygon arrows in Game Review Mode:
 * - Best engine move in vibrant green (#22c55e) or purple/cyan (#a855f7) for Great/Brilliant
 * - If player made an Inaccuracy/Mistake/Blunder, shows Played Move (yellow/orange/red) vs. Best Move (green)
 */
function renderBoardArrows() {
  dom.arrowsSvg.innerHTML = '';

  if (state.activeTab !== 'analysis' || !state.analysisResult) return;

  const arrows = [];

  if (state.viewPly === 0) {
    const startBest = state.analysisResult.positionEvals[0]?.bestMove;
    if (startBest && startBest.length >= 4) {
      arrows.push({
        from: startBest.slice(0, 2),
        to: startBest.slice(2, 4),
        color: '#a855f7',
        opacity: 0.82,
        shaftHalf: 8.5
      });
    }
  } else {
    const mv = state.analysisResult.moves[state.viewPly - 1];
    if (!mv) return;

    const clsKey = mv.classification.key;
    const bestUci = mv.bestMoveUci;
    const playedFromTo = `${mv.from}${mv.to}`;
    const bestFromTo = bestUci ? bestUci.slice(0, 4) : null;

    const isSuboptimal =
      clsKey === 'inaccuracy' || clsKey === 'mistake' || clsKey === 'blunder';

    if (isSuboptimal && bestFromTo && bestFromTo !== playedFromTo) {
      const errColor =
        clsKey === 'blunder'
          ? '#ef4444'
          : clsKey === 'mistake'
            ? '#f97316'
            : '#eab308';

      // 1) Played mistake/blunder arrow
      arrows.push({
        from: mv.from,
        to: mv.to,
        color: errColor,
        opacity: 0.78,
        shaftHalf: 7
      });

      // 2) Best engine alternative arrow
      arrows.push({
        from: bestFromTo.slice(0, 2),
        to: bestFromTo.slice(2, 4),
        color: '#22c55e',
        opacity: 0.9,
        shaftHalf: 9
      });
    } else if (clsKey === 'brilliant' || clsKey === 'great') {
      arrows.push({
        from: mv.from,
        to: mv.to,
        color: clsKey === 'brilliant' ? '#06b6d4' : '#a855f7',
        opacity: 0.88,
        shaftHalf: 9
      });
    } else if (bestFromTo) {
      // Best / Good / Book -> show best engine move in green
      arrows.push({
        from: bestFromTo.slice(0, 2),
        to: bestFromTo.slice(2, 4),
        color: '#22c55e',
        opacity: 0.84,
        shaftHalf: 8.5
      });
    }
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
  }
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
    if (state.drag.active) {
      releaseActiveDragState();
    }
    clearPremoveQueue({ render: true, playSound: true });
    if (state.selectedSquare) {
      state.selectedSquare = null;
      state.legalTargetsFromSelected = [];
      syncBoardInteractiveHighlights();
    }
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

function onBoardPointerDown(e) {
  if (!e.isPrimary) return;

  // Right-click anywhere on the board immediately cancels the entire premoveQueue or selection
  if (e.pointerType === 'mouse' && e.button === 2) {
    e.preventDefault();
    clearPremoveQueue({ render: true, playSound: true });
    if (state.selectedSquare) {
      state.selectedSquare = null;
      state.legalTargetsFromSelected = [];
      syncBoardInteractiveHighlights();
    }
    return;
  }

  if (e.pointerType === 'mouse' && e.button !== 0) return;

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

function renderEvalBar() {
  const isFlipped = state.orientation === 'b';
  dom.evalBar.classList.toggle('flipped', isFlipped);

  let showActive = false;
  let whitePercent = 50;
  let label = '0.0';
  let whiteAdvantage = true;

  if (state.activeTab === 'analysis' && state.analysisResult) {
    showActive = true;
    const ev = state.analysisResult.positionEvals[state.viewPly];
    if (ev) {
      whitePercent = ev.barPercent;
      label = ev.evalLabel;
      whiteAdvantage = ev.whiteWinProb >= 0.5;
    }
  } else if (state.activeTab === 'play' && state.showLiveEval) {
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

  const describeSide = (color) => {
    if (state.isSampleGame) {
      return color === 'w'
        ? {
            avatar: 'PM',
            isAi: false,
            name: 'Paul Morphy',
            badge: 'White',
            subtle: false
          }
        : {
            avatar: 'DC',
            isAi: true,
            name: 'Duke & Count',
            badge: 'Paris 1858',
            subtle: true
          };
    }
    const isAi = color !== state.playerColor;
    if (isAi) {
      return {
        avatar: 'AI',
        isAi: true,
        name: `Stockfish Lv. ${lvlObj.level}`,
        badge: `~${lvlObj.elo} ELO`,
        subtle: false
      };
    }
    return {
      avatar: getPlayerAvatarInitials(),
      isAi: false,
      name: getPlayerNickname(),
      badge: color === 'w' ? 'White' : 'Black',
      subtle: true
    };
  };

  const topMeta = describeSide(topColor);
  const botMeta = describeSide(bottomColor);

  dom.avatarTop.textContent = topMeta.avatar;
  dom.avatarTop.className = `player-avatar ${topMeta.isAi ? 'avatar-ai' : 'avatar-human'}`;
  dom.nameTop.textContent = topMeta.name;
  dom.badgeTop.textContent = topMeta.badge;
  dom.badgeTop.className = `elo-badge ${topMeta.subtle ? 'badge-subtle' : ''}`;

  dom.avatarBottom.textContent = botMeta.avatar;
  dom.avatarBottom.className = `player-avatar ${botMeta.isAi ? 'avatar-ai' : 'avatar-human'}`;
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

function renderClocks() {
  const topColor = state.orientation === 'w' ? 'b' : 'w';
  const bottomColor = state.orientation === 'w' ? 'w' : 'b';
  const activeTurn = state.chess.turn();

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

function renderLiveHeader() {
  const sans = state.moveRecords.slice(0, state.viewPly).map((m) => m.san);
  const opening = detectOpening(sans);
  dom.liveOpeningLabel.textContent =
    opening || (state.moveRecords.length === 0 ? 'Starting Position' : 'Standard Match');

  if (state.gameOver) {
    dom.liveTurnBadge.textContent = state.gameOver.subtitle;
  } else if (state.aiThinking) {
    dom.liveTurnBadge.textContent = 'Stockfish is calculating...';
  } else {
    dom.liveTurnBadge.textContent =
      state.chess.turn() === 'w' ? 'White to move' : 'Black to move';
  }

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
  dom.btnAnalyzeLive.disabled = state.moveRecords.length === 0;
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

  // Personalize Accuracy labels & Review header with the player's custom nickname
  const nick = getPlayerNickname();
  const aiName = `Stockfish Lv. ${state.difficultyLevel}`;
  if (state.isSampleGame) {
    dom.accWhiteLabel.textContent = 'Morphy (W)';
    dom.accBlackLabel.textContent = 'Duke & Count (B)';
  } else if (state.playerColor === 'w') {
    dom.accWhiteLabel.textContent = `${nick} (W)`;
    dom.accBlackLabel.textContent = `${aiName} (B)`;
  } else {
    dom.accWhiteLabel.textContent = `${aiName} (W)`;
    dom.accBlackLabel.textContent = `${nick} (B)`;
  }

  const matchHeaderPrefix = state.isSampleGame
    ? 'Morphy vs. Duke & Count'
    : state.playerColor === 'w'
      ? `${nick} vs. ${aiName}`
      : `${aiName} vs. ${nick}`;

  if (!state.analysisResult) {
    // Still analyzing
    const op = detectOpening(state.moveRecords.map((m) => m.san));
    dom.reviewOpeningName.textContent = op
      ? `${matchHeaderPrefix} • ${op}`
      : `${matchHeaderPrefix} • Analyzing...`;
    dom.coachTitle.textContent = 'Running Stockfish Game Review...';
    dom.coachDetail.textContent =
      'Coach Levy is reviewing every move with Stockfish in the background...';
    dom.coachEvalTag.textContent = '...';
    dom.clsBreakdown.innerHTML = '';
    dom.analysisMovesList.innerHTML = '';
    dom.advantageSvg.innerHTML = '';
    return;
  }

  const res = state.analysisResult;
  dom.accWhiteVal.textContent = `${res.accuracy.w.toFixed(1)}%`;
  dom.accBlackVal.textContent = `${res.accuracy.b.toFixed(1)}%`;
  dom.reviewOpeningName.textContent = res.openingName
    ? `${matchHeaderPrefix} • ${res.openingName}`
    : `${matchHeaderPrefix} • Game Review`;

  renderClassificationBreakdown(res.summary);
  renderAdvantageGraph(res.positionEvals);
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
    pill.className = 'cls-stat-pill';
    pill.title = `${item.title} (White / Black)`;
    pill.innerHTML = `
      <span class="cls-stat-head ${item.cls}">${item.sym}</span>
      <span class="cls-stat-counts">${wCount} / ${bCount}</span>
    `;
    dom.clsBreakdown.appendChild(pill);
  }
}

function renderAdvantageGraph(posEvals) {
  const W = 360;
  const H = 76;
  const midY = H / 2;
  const n = posEvals.length;
  if (n === 0) return;

  const xAt = (i) => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const yAt = (i) => {
    const wp = posEvals[i].whiteWinProb;
    return Math.max(4, Math.min(H - 4, H - 4 - wp * (H - 8)));
  };

  const linePts = posEvals.map((_, i) => `${xAt(i).toFixed(1)},${yAt(i).toFixed(1)}`).join(' ');
  const areaWhitePts = `0,${midY} ${linePts} ${W},${midY}`;
  const areaBlackPts = `0,${midY} ${linePts} ${W},${midY}`;

  const curX = xAt(state.viewPly).toFixed(1);
  const curY = yAt(state.viewPly).toFixed(1);
  const curEval = posEvals[state.viewPly];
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
    <polygon points="${areaWhitePts}" fill="rgba(248, 250, 252, 0.85)" clip-path="url(#clip-white-adv)" />
    <polygon points="${areaBlackPts}" fill="var(--purple-subtle)" clip-path="url(#clip-black-adv)" />
    <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="rgba(255,255,255,0.22)" stroke-width="1" stroke-dasharray="3,3" />
    <polyline points="${linePts}" fill="none" stroke="var(--purple-500)" stroke-width="1.8" />
    <line x1="${curX}" y1="0" x2="${curX}" y2="${H}" stroke="var(--purple-400)" stroke-width="1.5" />
    <circle cx="${curX}" cy="${curY}" r="3.8" fill="var(--purple-600)" stroke="#ffffff" stroke-width="1.5" />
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

  // Helpful engine sub-context (best engine move & eval swing)
  let subhint = '';
  if (cls.key === 'inaccuracy' || cls.key === 'mistake' || cls.key === 'blunder') {
    const bestHint = mv.bestMoveSan ? `Best move: ${mv.bestMoveSan}` : '';
    subhint = `${bestHint}${bestHint ? ' • ' : ''}Eval: ${mv.evalBefore.evalLabel} → ${
      mv.evalAfter.evalLabel
    }`;
  } else if (cls.key === 'book' && res.openingName) {
    subhint = `Opening Theory • ${res.openingName}`;
  } else if (cls.key === 'good' && mv.bestMoveSan && mv.bestMoveSan !== mv.san) {
    subhint = `Stockfish's sharpest option: ${mv.bestMoveSan}`;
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
  cell.className = `move-cell ${state.viewPly === mv.ply ? 'active-ply' : ''}`;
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

  // Setup: Custom Player Nickname (persisted in localStorage)
  dom.nicknameInput.value = state.playerNickname;
  dom.nicknameInput.addEventListener('input', () => {
    state.playerNickname = dom.nicknameInput.value.slice(0, 18);
    localStorage.setItem(STORAGE_KEY_NICKNAME, getPlayerNickname());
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
    renderPlayerCards();
  });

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
  dom.btnGameoverNew.addEventListener('click', () => {
    dom.gameoverOverlay.classList.add('hidden');
    switchTab('setup');
  });

  // Live Match actions
  dom.chkLiveEval.addEventListener('change', () => {
    state.showLiveEval = dom.chkLiveEval.checked;
    if (state.showLiveEval) updateOptionalLiveEval();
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
  dom.btnResign.addEventListener('click', handleResign);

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
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape') {
      if (state.drag.active) {
        releaseActiveDragState();
      }
      if (!dom.themePopover.classList.contains('hidden')) {
        closeThemePopover();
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
      state.orientation = state.orientation === 'w' ? 'b' : 'w';
      renderAll();
    } else if (e.key === 'm' || e.key === 'M') {
      audio.toggleMute();
      updateMuteUi();
    }
  });
}

function renderAll() {
  renderBoard();
  renderEvalBar();
  renderPlayerCards();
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

  // Warm up Stockfish Web Worker immediately in background
  engine.init().catch((err) => {
    console.warn('Initial Stockfish preload error:', err);
  });
}

initApp();
