/**
 * ranked.js
 * Supabase Authentication (with Email Verification), User Profiles (Bullet/Blitz/Rapid ELO + W/L/D),
 * Ranked ELO Matchmaking Queue, and Live Supabase Realtime Match & ELO (K=32) Synchronization.
 */

export const SUPABASE_REST_ENDPOINT = 'https://dmnuckejubtiwnjnmdpn.supabase.co/rest/v1/';
export const SUPABASE_URL = SUPABASE_REST_ENDPOINT.replace(/\/rest\/v1\/?$/i, '');
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_JcWDyrsVA6N8j0mSRNTH4Q_Xpr8z53a';

const SUPABASE_CDN_FALLBACK = 'https://unpkg.com/@supabase/supabase-js@2';
const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const ELO_K_FACTOR = 32;
export const DEFAULT_STARTING_ELO = 1000;

export const RANKED_TIME_CONTROLS = [
  {
    code: '1+0',
    label: 'Bullet 1+0',
    shortCat: 'Bullet',
    category: 'bullet',
    seconds: 60,
    increment: 0
  },
  {
    code: '3+0',
    label: 'Blitz 3+0',
    shortCat: 'Blitz',
    category: 'blitz',
    seconds: 180,
    increment: 0
  },
  {
    code: '3+2',
    label: 'Blitz 3+2',
    shortCat: 'Blitz',
    category: 'blitz',
    seconds: 180,
    increment: 2
  },
  {
    code: '10+0',
    label: 'Rapid 10+0',
    shortCat: 'Rapid',
    category: 'rapid',
    seconds: 600,
    increment: 0
  }
];

export const RANKED_ELO_RANGES = [
  { id: '100', label: '±100 ELO', delta: 100 },
  { id: '250', label: '±250 ELO', delta: 250 },
  { id: '500', label: '±500 ELO', delta: 500 },
  { id: 'any', label: 'Any ELO', delta: null }
];

export function getRankedTimeControl(code) {
  return (
    RANKED_TIME_CONTROLS.find((tc) => tc.code === code) || RANKED_TIME_CONTROLS[3]
  );
}

export function inferCategoryFromTimeControl(code) {
  const found = RANKED_TIME_CONTROLS.find((tc) => tc.code === code);
  if (found) return found.category;
  const mins = parseInt(String(code || '10+0').split('+')[0], 10) || 10;
  if (mins <= 2) return 'bullet';
  if (mins <= 5) return 'blitz';
  return 'rapid';
}

export function parseSecondsAndIncrement(code) {
  const found = RANKED_TIME_CONTROLS.find((tc) => tc.code === code);
  if (found) return { seconds: found.seconds, increment: found.increment, label: found.label };
  const parts = String(code || '10+0').split('+');
  const mins = Math.max(1, parseInt(parts[0], 10) || 10);
  const inc = Math.max(0, parseInt(parts[1], 10) || 0);
  const cat = inferCategoryFromTimeControl(code);
  const catTitle = cat.charAt(0).toUpperCase() + cat.slice(1);
  return {
    seconds: mins * 60,
    increment: inc,
    label: `${catTitle} ${mins}+${inc}`
  };
}

/**
 * Computes [minElo, maxElo] matchmaking bounds for a player's ELO and chosen range ('100'|'250'|'500'|'any').
 */
export function computeEloBounds(myElo, rangeSetting) {
  const base = Number.isFinite(Number(myElo)) ? Math.round(Number(myElo)) : DEFAULT_STARTING_ELO;
  if (!rangeSetting || rangeSetting === 'any') {
    return { minElo: 0, maxElo: 9999 };
  }
  const delta = Math.abs(parseInt(String(rangeSetting), 10));
  if (!Number.isFinite(delta) || delta <= 0) {
    return { minElo: 0, maxElo: 9999 };
  }
  return {
    minElo: Math.max(0, base - delta),
    maxElo: base + delta
  };
}

/**
 * Standard ELO Rating Change Calculator (K = 32):
 * winner: 'w' | 'b' | 'draw'
 */
export function calculateEloChange(whiteElo, blackElo, winner, kFactor = ELO_K_FACTOR) {
  const rW = Number.isFinite(Number(whiteElo)) ? Math.round(Number(whiteElo)) : DEFAULT_STARTING_ELO;
  const rB = Number.isFinite(Number(blackElo)) ? Math.round(Number(blackElo)) : DEFAULT_STARTING_ELO;

  const expectedWhite = 1 / (1 + Math.pow(10, (rB - rW) / 400));
  const actualWhite = winner === 'w' ? 1 : winner === 'b' ? 0 : 0.5;

  const whiteDelta = Math.round(kFactor * (actualWhite - expectedWhite));
  const blackDelta = -whiteDelta;

  return {
    whiteEloBefore: rW,
    blackEloBefore: rB,
    whiteDelta,
    blackDelta,
    whiteEloAfter: Math.max(100, rW + whiteDelta),
    blackEloAfter: Math.max(100, rB + blackDelta)
  };
}

/**
 * Formats an ELO transition string for the Game Over modal, e.g. "1000 → 1016 (+16)".
 */
export function formatEloTransitionText(eloBefore, eloAfter, delta) {
  const sign = delta > 0 ? '+' : '';
  return `${eloBefore} → ${eloAfter} (${sign}${delta})`;
}

export function isUserEmailVerified(user) {
  if (!user) return false;
  return Boolean(user.email_confirmed_at || user.confirmed_at);
}

export function getProfileEloForCategory(profile, category = 'rapid') {
  if (!profile) return DEFAULT_STARTING_ELO;
  if (category === 'bullet') {
    return profile.elo_bullet ?? profile.bullet_elo ?? DEFAULT_STARTING_ELO;
  }
  if (category === 'blitz') {
    return profile.elo_blitz ?? profile.blitz_elo ?? DEFAULT_STARTING_ELO;
  }
  return profile.elo_rapid ?? profile.rapid_elo ?? DEFAULT_STARTING_ELO;
}

export const BADGE_DEFINITIONS = [
  {
    id: 'first_brilliant',
    label: 'Brilliant Tactician',
    icon: '✨',
    desc: 'Played your first Brilliant (!!) move in Post-Game Analysis',
    tier: 'gold'
  },
  {
    id: 'elo_1000',
    label: '1000 ELO Club',
    icon: '♟️',
    desc: 'Reached 1000+ ELO in any ranked time control',
    tier: 'purple'
  },
  {
    id: 'elo_1500',
    label: '1500 Master',
    icon: '👑',
    desc: 'Reached 1500+ ELO in any ranked time control',
    tier: 'gold'
  },
  {
    id: 'giant_slayer',
    label: 'Giant Slayer',
    icon: '⚔️',
    desc: 'Defeated a ranked opponent rated ≥ 200 ELO higher',
    tier: 'gold'
  },
  {
    id: 'puzzle_streak_10',
    label: 'Rush 10+',
    icon: '⚡',
    desc: 'Scored 10+ tactics in a single Puzzle Rush run',
    tier: 'purple'
  }
];

export function getUtcDateString(dateObj = new Date()) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Computes the next daily streak when a user completes a match or solves a puzzle:
 * - Same UTC date as lastActiveDate -> retain current streak (at least 1)
 * - Exactly 1 UTC day after lastActiveDate (yesterday) -> increment streak by 1
 * - Missing or older than yesterday -> reset streak to 1
 */
export function computeNextDailyStreak(currentStreak, lastActiveDateStr, todayUtcStr = getUtcDateString()) {
  const prev = Math.max(0, Math.round(Number(currentStreak) || 0));
  const lastClean = lastActiveDateStr ? String(lastActiveDateStr).slice(0, 10) : null;
  if (!lastClean) {
    return { current_streak: 1, last_active_date: todayUtcStr, changed: true };
  }
  if (lastClean === todayUtcStr) {
    const nextVal = Math.max(1, prev);
    return { current_streak: nextVal, last_active_date: todayUtcStr, changed: nextVal !== prev };
  }
  const todayMs = Date.parse(`${todayUtcStr}T00:00:00Z`);
  const lastMs = Date.parse(`${lastClean}T00:00:00Z`);
  const diffDays = Number.isFinite(todayMs) && Number.isFinite(lastMs)
    ? Math.round((todayMs - lastMs) / 86400000)
    : 999;

  if (diffDays === 1) {
    return {
      current_streak: Math.max(1, prev) + 1,
      last_active_date: todayUtcStr,
      changed: true
    };
  }
  if (diffDays < 0) {
    return { current_streak: Math.max(1, prev), last_active_date: lastClean, changed: false };
  }
  return { current_streak: 1, last_active_date: todayUtcStr, changed: true };
}

/**
 * Computes ELO change for solving/failing a rated Daily Puzzle (K = 32).
 */
export function calculatePuzzleRatingChange(myRating, puzzleRating, solved, kFactor = 32) {
  const rMe = Number.isFinite(Number(myRating)) ? Math.round(Number(myRating)) : DEFAULT_STARTING_ELO;
  const rPuz = Number.isFinite(Number(puzzleRating)) ? Math.round(Number(puzzleRating)) : 1200;
  const expected = 1 / (1 + Math.pow(10, (rPuz - rMe) / 400));
  const actual = solved ? 1 : 0;
  const delta = Math.round(kFactor * (actual - expected));
  const newRating = Math.max(400, rMe + delta);
  return { ratingBefore: rMe, ratingAfter: newRating, delta };
}

/**
 * Reconstructs a clean PGN string from a `matches` row's `moves` JSON array when `pgn` column is absent.
 */
export function buildPgnFromMatchRow(row) {
  if (row && typeof row.pgn === 'string' && row.pgn.trim().length > 0) {
    return row.pgn.trim();
  }
  const moves = Array.isArray(row?.moves) ? row.moves : [];
  if (moves.length === 0) return '';
  const headers = [];
  if (row?.white_username) headers.push(`[White "${String(row.white_username).replace(/"/g, '')}"]`);
  if (row?.black_username) headers.push(`[Black "${String(row.black_username).replace(/"/g, '')}"]`);
  if (row?.eco_code) headers.push(`[ECO "${String(row.eco_code).replace(/"/g, '')}"]`);
  if (row?.opening_name) headers.push(`[Opening "${String(row.opening_name).replace(/"/g, '')}"]`);
  const resultTag = row?.winner === 'w' ? '1-0' : row?.winner === 'b' ? '0-1' : '1/2-1/2';
  headers.push(`[Result "${resultTag}"]`);

  const tokens = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const san = typeof m === 'string' ? m : m?.san;
    if (!san) continue;
    if (i % 2 === 0) {
      tokens.push(`${Math.floor(i / 2) + 1}. ${san}`);
    } else {
      tokens.push(san);
    }
  }
  tokens.push(resultTag);
  return `${headers.join('\n')}\n\n${tokens.join(' ')}`;
}

export function normalizeProfileRow(row, fallbackUsername = 'Player') {
  if (!row || typeof row !== 'object') {
    return {
      id: null,
      username: fallbackUsername,
      elo_bullet: DEFAULT_STARTING_ELO,
      elo_blitz: DEFAULT_STARTING_ELO,
      elo_rapid: DEFAULT_STARTING_ELO,
      games_played: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      puzzle_rating: DEFAULT_STARTING_ELO,
      puzzle_rush_best: 0,
      current_streak: 0,
      last_active_date: null,
      badges: [],
      _rawKeys: []
    };
  }
  const singleElo =
    typeof row.elo === 'number' && Number.isFinite(row.elo)
      ? Math.round(row.elo)
      : DEFAULT_STARTING_ELO;
  const pickNum = (...vals) => {
    for (const v of vals) {
      if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
    }
    return singleElo;
  };
  const wins = typeof row.wins === 'number' ? Math.max(0, Math.round(row.wins)) : 0;
  const losses = typeof row.losses === 'number' ? Math.max(0, Math.round(row.losses)) : 0;
  const draws = typeof row.draws === 'number' ? Math.max(0, Math.round(row.draws)) : 0;
  const gamesPlayed =
    typeof row.games_played === 'number' && Number.isFinite(row.games_played)
      ? Math.max(0, Math.round(row.games_played))
      : wins + losses + draws;
  const puzzleRating =
    typeof row.puzzle_rating === 'number' && Number.isFinite(row.puzzle_rating)
      ? Math.max(400, Math.round(row.puzzle_rating))
      : DEFAULT_STARTING_ELO;
  const puzzleRushBest =
    typeof row.puzzle_rush_best === 'number' && Number.isFinite(row.puzzle_rush_best)
      ? Math.max(0, Math.round(row.puzzle_rush_best))
      : 0;
  const currentStreak =
    typeof row.current_streak === 'number' && Number.isFinite(row.current_streak)
      ? Math.max(0, Math.round(row.current_streak))
      : 0;
  const lastActiveDate = row.last_active_date ? String(row.last_active_date).slice(0, 10) : null;
  let badges = [];
  if (Array.isArray(row.badges)) {
    badges = Array.from(new Set(row.badges.map((b) => String(b || '').trim()).filter(Boolean)));
  } else if (typeof row.badges === 'string') {
    try {
      const parsed = JSON.parse(row.badges);
      if (Array.isArray(parsed)) {
        badges = Array.from(new Set(parsed.map((b) => String(b || '').trim()).filter(Boolean)));
      }
    } catch {
      badges = [];
    }
  }

  return {
    id: row.id || null,
    username: String(row.username || fallbackUsername).trim().slice(0, 18) || fallbackUsername,
    elo_bullet: pickNum(row.elo_bullet, row.bullet_elo),
    elo_blitz: pickNum(row.elo_blitz, row.blitz_elo),
    elo_rapid: pickNum(row.elo_rapid, row.rapid_elo),
    games_played: gamesPlayed,
    wins,
    losses,
    draws,
    puzzle_rating: puzzleRating,
    puzzle_rush_best: puzzleRushBest,
    current_streak: currentStreak,
    last_active_date: lastActiveDate,
    badges,
    _rawKeys: Object.keys(row)
  };
}

function isMissingSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('schema cache') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

function isMissingColumnError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '').toLowerCase();
  return code === 'PGRST204' || code === '42703' || (msg.includes('column') && msg.includes('not'));
}

let supabaseLoaderPromise = null;

async function ensureSupabaseFactory() {
  if (
    typeof window !== 'undefined' &&
    window.supabase &&
    typeof window.supabase.createClient === 'function'
  ) {
    return window.supabase.createClient;
  }
  if (typeof document === 'undefined') {
    throw new Error('Supabase client requires a browser environment.');
  }
  if (!supabaseLoaderPromise) {
    supabaseLoaderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SUPABASE_CDN_FALLBACK;
      script.async = true;
      script.onload = () => {
        if (window.supabase && typeof window.supabase.createClient === 'function') {
          resolve(window.supabase.createClient);
        } else {
          reject(new Error('Supabase SDK loaded without exposing createClient.'));
        }
      };
      script.onerror = () => {
        supabaseLoaderPromise = null;
        reject(new Error('Unable to load Supabase SDK. Check your internet connection.'));
      };
      document.head.appendChild(script);
    });
  }
  return supabaseLoaderPromise;
}

export class RankedMultiplayerManager {
  constructor({
    onAuthChange = null,
    onQueueStateChange = null,
    onMatchFound = null,
    onMatchUpdate = null,
    onError = null
  } = {}) {
    this.onAuthChange = onAuthChange;
    this.onQueueStateChange = onQueueStateChange;
    this.onMatchFound = onMatchFound;
    this.onMatchUpdate = onMatchUpdate;
    this.onError = onError;

    this.client = null;
    this.user = null;
    this.profile = null;
    this.isVerified = false;
    this.unverifiedEmail = null;
    this.missingSchema = false;

    this.searching = false;
    this.searchStartedAt = 0;
    this.activeQueueRowId = null;
    this.queueChannel = null;
    this.queuePollTimerId = null;

    this.activeMatch = null;
    this.matchChannel = null;
    this.matchChannelReady = false;
    this._finalizedMatchIds = new Set();
    this._localProfileUpdatedMatchIds = new Set();
    this._initPromise = null;
  }

  async init() {
    if (this.client) return this.client;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      const createClient = await ensureSupabaseFactory();
      const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        }
      });
      this.client = sb;

      sb.auth.onAuthStateChange((event, session) => {
        // Defer async profile queries outside Supabase's synchronous auth lock
        setTimeout(() => {
          this._handleSessionUpdate(event, session).catch((err) => {
            console.warn('Auth state update error:', err);
          });
        }, 0);
      });

      const { data } = await sb.auth.getSession();
      await this._handleSessionUpdate('INITIAL_SESSION', data ? data.session : null);
      return sb;
    })();

    try {
      return await this._initPromise;
    } catch (err) {
      this._initPromise = null;
      throw err;
    }
  }

  async _handleSessionUpdate(_event, session) {
    const rawUser = session ? session.user : null;
    if (!rawUser) {
      this.user = null;
      this.profile = null;
      this.isVerified = false;
      this._emitAuth();
      return;
    }

    if (!isUserEmailVerified(rawUser)) {
      this.user = rawUser;
      this.profile = null;
      this.isVerified = false;
      this.unverifiedEmail = rawUser.email || this.unverifiedEmail;
      this._emitAuth();
      return;
    }

    // Clean any OAuth / email-verification token hash from the browser URL bar
    if (
      typeof window !== 'undefined' &&
      window.location &&
      window.history &&
      typeof window.history.replaceState === 'function' &&
      window.location.hash &&
      (window.location.hash.includes('access_token=') || window.location.hash.includes('type=signup'))
    ) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search
      );
    }

    this.user = rawUser;
    this.isVerified = true;
    this.unverifiedEmail = null;
    await this.ensureAndFetchProfile(rawUser);
    this._emitAuth();
  }

  _emitAuth() {
    if (typeof this.onAuthChange === 'function') {
      this.onAuthChange({
        user: this.user,
        profile: this.profile,
        isVerified: this.isVerified,
        unverifiedEmail: this.unverifiedEmail,
        missingSchema: this.missingSchema
      });
    }
  }

  _deriveFallbackUsername(user) {
    const metaName = user?.user_metadata?.username;
    if (typeof metaName === 'string' && metaName.trim().length >= 2) {
      return metaName.trim().slice(0, 18);
    }
    const emailPrefix = String(user?.email || 'Player').split('@')[0];
    const cleaned = emailPrefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18);
    return cleaned.length >= 3 ? cleaned : 'Player';
  }

  async ensureAndFetchProfile(user = this.user) {
    if (!this.client || !user) return null;
    const fallbackName = this._deriveFallbackUsername(user);

    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();

    if (error) {
      if (isMissingSchemaError(error)) {
        this.missingSchema = true;
      }
      this.profile = normalizeProfileRow({ id: user.id, username: fallbackName }, fallbackName);
      return this.profile;
    }

    this.missingSchema = false;
    if (data) {
      this.profile = normalizeProfileRow(data, fallbackName);
      return this.profile;
    }

    // Profile row does not exist yet -> create default 1000 ELO profile
    const fullRow = {
      id: user.id,
      username: fallbackName,
      elo_bullet: DEFAULT_STARTING_ELO,
      elo_blitz: DEFAULT_STARTING_ELO,
      elo_rapid: DEFAULT_STARTING_ELO,
      games_played: 0,
      wins: 0,
      losses: 0,
      draws: 0
    };

    let insertRes = await this.client
      .from('profiles')
      .upsert(fullRow, { onConflict: 'id' })
      .select('*')
      .single();

    if (insertRes.error && isMissingColumnError(insertRes.error)) {
      insertRes = await this.client
        .from('profiles')
        .upsert(
          {
            id: user.id,
            username: fallbackName,
            bullet_elo: DEFAULT_STARTING_ELO,
            blitz_elo: DEFAULT_STARTING_ELO,
            rapid_elo: DEFAULT_STARTING_ELO,
            wins: 0,
            losses: 0,
            draws: 0
          },
          { onConflict: 'id' }
        )
        .select('*')
        .single();
    }

    if (insertRes.error && isMissingColumnError(insertRes.error)) {
      insertRes = await this.client
        .from('profiles')
        .upsert(
          {
            id: user.id,
            username: fallbackName,
            elo: DEFAULT_STARTING_ELO,
            wins: 0,
            losses: 0,
            draws: 0
          },
          { onConflict: 'id' }
        )
        .select('*')
        .single();
    }

    this.profile = normalizeProfileRow(insertRes.data || fullRow, fallbackName);
    return this.profile;
  }

  async refreshProfile() {
    if (!this.user || !this.isVerified) return null;
    const p = await this.ensureAndFetchProfile(this.user);
    this._emitAuth();
    return p;
  }

  async fetchProfileById(userId) {
    if (!userId) return null;
    await this.init();
    if (!this.client) return null;
    const { data } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    return data ? normalizeProfileRow(data, 'Opponent') : null;
  }

  /**
   * Fetches the top `limit` (default 15) players from `public.profiles` ordered by
   * the selected time-control ELO column (`elo_bullet`, `elo_blitz`, or `elo_rapid` descending).
   */
  async fetchLeaderboard(category = 'rapid', limit = 15) {
    await this.init();
    const cleanCat = category === 'bullet' || category === 'blitz' ? category : 'rapid';
    const primaryCol = `elo_${cleanCat}`;
    const altCol = `${cleanCat}_elo`;

    let res = await this.client
      .from('profiles')
      .select('*')
      .order(primaryCol, { ascending: false })
      .limit(limit);

    if (res.error && isMissingColumnError(res.error)) {
      res = await this.client
        .from('profiles')
        .select('*')
        .order(altCol, { ascending: false })
        .limit(limit);
    }

    if (res.error && isMissingColumnError(res.error)) {
      res = await this.client
        .from('profiles')
        .select('*')
        .order('elo', { ascending: false })
        .limit(limit);
    }

    if (res.error) {
      if (isMissingSchemaError(res.error)) {
        this.missingSchema = true;
      }
      throw new Error(res.error.message || 'Could not load leaderboard.');
    }

    this.missingSchema = false;
    const rows = Array.isArray(res.data) ? res.data : [];
    return rows.map((row, index) => {
      const norm = normalizeProfileRow(row, 'Player');
      return {
        rank: index + 1,
        id: norm.id,
        username: norm.username,
        elo: getProfileEloForCategory(norm, cleanCat),
        elo_bullet: norm.elo_bullet,
        elo_blitz: norm.elo_blitz,
        elo_rapid: norm.elo_rapid,
        games_played: norm.games_played,
        wins: norm.wins,
        losses: norm.losses,
        draws: norm.draws
      };
    });
  }

  /**
   * Registers a new account with Username (3–18 chars), Email, and Password (>= 6 chars)
   * and triggers Supabase Email Verification.
   */
  async signUp({ username, email, password }) {
    await this.init();
    const cleanUser = String(username || '').trim();
    const cleanEmail = String(email || '').trim();

    if (cleanUser.length < 3 || cleanUser.length > 18) {
      throw new Error('Username must be between 3 and 18 characters.');
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(cleanUser)) {
      throw new Error('Username may only contain letters, numbers, underscores, dots, or hyphens.');
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('Please enter a valid email address.');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }

    const redirectOrigin =
      typeof window !== 'undefined' && window.location ? window.location.origin : undefined;

    const { data, error } = await this.client.auth.signUp({
      email: cleanEmail,
      password: String(password),
      options: {
        data: { username: cleanUser },
        emailRedirectTo: redirectOrigin
      }
    });

    if (error) {
      throw new Error(error.message || 'Could not create account.');
    }

    // Supabase returns empty identities array when email is already registered
    if (
      data &&
      data.user &&
      Array.isArray(data.user.identities) &&
      data.user.identities.length === 0
    ) {
      throw new Error('An account with this email already exists — please Sign In.');
    }

    if (!data.session || !isUserEmailVerified(data.user)) {
      this.unverifiedEmail = cleanEmail;
      return {
        requiresVerification: true,
        email: cleanEmail
      };
    }

    this.user = data.user;
    this.isVerified = true;
    this.unverifiedEmail = null;
    await this.ensureAndFetchProfile(data.user);
    this._emitAuth();
    return {
      requiresVerification: false,
      user: this.user,
      profile: this.profile
    };
  }

  /**
   * Signs in an existing user; routes unconfirmed accounts to the Verify Email screen.
   */
  async signIn({ email, password }) {
    await this.init();
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !password) {
      throw new Error('Please enter both your email and password.');
    }

    const { data, error } = await this.client.auth.signInWithPassword({
      email: cleanEmail,
      password: String(password)
    });

    if (error) {
      const msg = String(error.message || '');
      if (
        error.code === 'email_not_confirmed' ||
        msg.toLowerCase().includes('email not confirmed')
      ) {
        this.unverifiedEmail = cleanEmail;
        return {
          requiresVerification: true,
          email: cleanEmail
        };
      }
      throw new Error(msg || 'Invalid email or password.');
    }

    if (data.user && !isUserEmailVerified(data.user)) {
      this.unverifiedEmail = cleanEmail;
      await this.client.auth.signOut().catch(() => {});
      return {
        requiresVerification: true,
        email: cleanEmail
      };
    }

    this.user = data.user;
    this.isVerified = true;
    this.unverifiedEmail = null;
    await this.ensureAndFetchProfile(data.user);
    this._emitAuth();
    return {
      requiresVerification: false,
      user: this.user,
      profile: this.profile
    };
  }

  async resendVerificationEmail(email = this.unverifiedEmail) {
    await this.init();
    const targetEmail = String(email || '').trim();
    if (!targetEmail) {
      throw new Error('Missing email address to resend confirmation.');
    }
    const redirectOrigin =
      typeof window !== 'undefined' && window.location ? window.location.origin : undefined;

    const { error } = await this.client.auth.resend({
      type: 'signup',
      email: targetEmail,
      options: {
        emailRedirectTo: redirectOrigin
      }
    });
    if (error) {
      throw new Error(error.message || 'Unable to resend confirmation email.');
    }
    return true;
  }

  async signOut() {
    await this.cancelMatchmaking({ silent: true });
    await this.leaveActiveMatchChannel();
    if (this.client) {
      await this.client.auth.signOut().catch(() => {});
    }
    this.user = null;
    this.profile = null;
    this.isVerified = false;
    this.unverifiedEmail = null;
    this._emitAuth();
  }

  /* ==========================================================================
     Ranked ELO Matchmaking Queue & Realtime Pairing
     ========================================================================== */

  _clearQueueWatchers() {
    if (this.queuePollTimerId !== null) {
      clearInterval(this.queuePollTimerId);
      this.queuePollTimerId = null;
    }
    if (this.queueChannel && this.client) {
      try {
        this.client.removeChannel(this.queueChannel);
      } catch {
        // Ignore cleanup errors
      }
      this.queueChannel = null;
    }
  }

  async cancelMatchmaking({ silent = false } = {}) {
    this._clearQueueWatchers();
    this.searching = false;
    this.searchStartedAt = 0;
    this.activeQueueRowId = null;

    if (this.client && this.user) {
      try {
        await this.client
          .from('matchmaking_queue')
          .delete()
          .eq('user_id', this.user.id);
      } catch (_) {
        // Ignore network/RLS cleanup errors
      }
    }

    if (!silent && typeof this.onQueueStateChange === 'function') {
      this.onQueueStateChange({ searching: false });
    }
  }

  async findRankedMatch({ timeControlCode = '10+0', rangeSetting = '250' } = {}) {
    await this.init();
    if (!this.user || !this.isVerified) {
      throw new Error('Please sign in with a verified email account to play Ranked.');
    }

    await this.cancelMatchmaking({ silent: true });
    await this.leaveActiveMatchChannel();

    const profile = await this.ensureAndFetchProfile(this.user);
    if (this.missingSchema) {
      const err = new Error(
        'Ranked tables are not initialized yet in Supabase — run supabase_schema.sql in your Supabase SQL Editor.'
      );
      if (this.onError) {
        this.onError({ code: 'MISSING_SCHEMA', message: err.message, missingSchema: true });
      }
      throw err;
    }

    const tc = getRankedTimeControl(timeControlCode);
    const myElo = getProfileEloForCategory(profile, tc.category);
    const { minElo, maxElo } = computeEloBounds(myElo, rangeSetting);
    const searchJoinedIso = new Date(Date.now() - 1500).toISOString();

    // 1. Query matchmaking_queue for a mutually compatible waiting opponent
    const { data: candidates, error: queryErr } = await this.client
      .from('matchmaking_queue')
      .select('*')
      .eq('time_control', tc.code)
      .neq('user_id', this.user.id)
      .gte('elo', minElo)
      .lte('elo', maxElo)
      .lte('min_elo', myElo)
      .gte('max_elo', myElo)
      .order('created_at', { ascending: true })
      .limit(5);

    if (queryErr) {
      if (isMissingSchemaError(queryErr)) {
        this.missingSchema = true;
        if (this.onError) {
          this.onError({
            code: 'MISSING_SCHEMA',
            message:
              'Ranked tables are not initialized yet in Supabase — run supabase_schema.sql in your Supabase SQL Editor.',
            missingSchema: true
          });
        }
      }
      throw new Error(queryErr.message || 'Could not query matchmaking queue.');
    }

    // 2. If candidate(s) exist, atomically claim the oldest waiting opponent
    if (Array.isArray(candidates) && candidates.length > 0) {
      for (const cand of candidates) {
        const { data: claimedRows, error: delErr } = await this.client
          .from('matchmaking_queue')
          .delete()
          .eq('id', cand.id)
          .select('*');

        if (delErr) continue;
        // If DELETE RETURNING succeeded (or returned empty due to strict RLS but deleted row),
        // verify we claimed this opponent
        const claimed = Array.isArray(claimedRows) && claimedRows.length > 0 ? claimedRows[0] : null;
        if (!claimed) continue;

        let oppUsername = claimed.username;
        if (!oppUsername) {
          const oppProf = await this.fetchProfileById(claimed.user_id);
          oppUsername = oppProf ? oppProf.username : 'Opponent';
        }

        const iPlayWhite = Math.random() < 0.5;
        const whiteId = iPlayWhite ? this.user.id : claimed.user_id;
        const blackId = iPlayWhite ? claimed.user_id : this.user.id;
        const whiteUsername = iPlayWhite ? profile.username : oppUsername;
        const blackUsername = iPlayWhite ? oppUsername : profile.username;
        const whiteElo = iPlayWhite ? myElo : Number(claimed.elo) || DEFAULT_STARTING_ELO;
        const blackElo = iPlayWhite ? Number(claimed.elo) || DEFAULT_STARTING_ELO : myElo;
        const clockMs = tc.seconds * 1000;

        const fullMatchPayload = {
          white_id: whiteId,
          black_id: blackId,
          white_username: whiteUsername,
          black_username: blackUsername,
          white_elo: whiteElo,
          black_elo: blackElo,
          time_control: tc.code,
          category: tc.category,
          initial_seconds: tc.seconds,
          increment_seconds: tc.increment,
          fen: INITIAL_FEN,
          moves: [],
          last_move: null,
          turn: 'w',
          white_time_ms: clockMs,
          black_time_ms: clockMs,
          draw_offer_by: null,
          status: 'active',
          winner: null,
          result_reason: null,
          elo_delta: null
        };

        let insertMatch = await this.client
          .from('matches')
          .insert(fullMatchPayload)
          .select('*')
          .single();

        if (insertMatch.error && isMissingColumnError(insertMatch.error)) {
          insertMatch = await this.client
            .from('matches')
            .insert({
              white_id: whiteId,
              black_id: blackId,
              white_elo: whiteElo,
              black_elo: blackElo,
              time_control: tc.code,
              fen: INITIAL_FEN,
              moves: [],
              white_time_ms: clockMs,
              black_time_ms: clockMs,
              status: 'active'
            })
            .select('*')
            .single();
        }

        if (insertMatch.error || !insertMatch.data) {
          throw new Error(insertMatch.error?.message || 'Failed to create ranked match.');
        }

        await this._activateMatchedGame(insertMatch.data);
        return { matchedImmediately: true, match: insertMatch.data };
      }
    }

    // 3. No opponent waiting -> subscribe to Supabase Realtime matches BEFORE inserting queue row
    this.searching = true;
    this.searchStartedAt = Date.now();

    const myId = this.user.id;
    const handleIncomingMatchRow = async (row) => {
      if (!this.searching || !row || row.status !== 'active') return;
      if (row.white_id !== myId && row.black_id !== myId) return;
      this._clearQueueWatchers();
      this.searching = false;
      // Ensure our queue row is cleaned up
      this.client.from('matchmaking_queue').delete().eq('user_id', myId).then(() => {}, () => {});
      if (typeof this.onQueueStateChange === 'function') {
        this.onQueueStateChange({ searching: false });
      }
      await this._activateMatchedGame(row);
    };

    const qChan = this.client
      .channel(`ranked-queue:${myId}:${Date.now()}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'matches',
          filter: `white_id=eq.${myId}`
        },
        (payload) => {
          if (payload && payload.new) handleIncomingMatchRow(payload.new);
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'matches',
          filter: `black_id=eq.${myId}`
        },
        (payload) => {
          if (payload && payload.new) handleIncomingMatchRow(payload.new);
        }
      )
      .subscribe();

    this.queueChannel = qChan;

    // Lightweight 2.5s fallback poll in case Realtime WebSocket is delayed by network/firewall
    this.queuePollTimerId = setInterval(async () => {
      if (!this.searching || !this.client || !this.user) return;
      try {
        const { data: rows } = await this.client
          .from('matches')
          .select('*')
          .eq('status', 'active')
          .gte('created_at', searchJoinedIso)
          .or(`white_id.eq.${myId},black_id.eq.${myId}`)
          .order('created_at', { ascending: false })
          .limit(1);
        if (Array.isArray(rows) && rows.length > 0) {
          handleIncomingMatchRow(rows[0]);
        }
      } catch (_) {
        // Ignore transient offline poll errors
      }
    }, 2500);

    // Insert player into matchmaking_queue
    const fullQueueRow = {
      user_id: myId,
      username: profile.username,
      time_control: tc.code,
      category: tc.category,
      initial_seconds: tc.seconds,
      increment_seconds: tc.increment,
      elo: myElo,
      min_elo: minElo,
      max_elo: maxElo
    };

    let qInsert = await this.client
      .from('matchmaking_queue')
      .upsert(fullQueueRow, { onConflict: 'user_id' })
      .select('*')
      .single();

    if (qInsert.error && isMissingColumnError(qInsert.error)) {
      qInsert = await this.client
        .from('matchmaking_queue')
        .insert({
          user_id: myId,
          time_control: tc.code,
          elo: myElo,
          min_elo: minElo,
          max_elo: maxElo
        })
        .select('*')
        .single();
    }

    if (qInsert.error) {
      await this.cancelMatchmaking({ silent: true });
      throw new Error(qInsert.error.message || 'Could not join matchmaking queue.');
    }

    this.activeQueueRowId = qInsert.data?.id || null;

    if (typeof this.onQueueStateChange === 'function') {
      this.onQueueStateChange({
        searching: true,
        timeControl: tc,
        myElo,
        minElo,
        maxElo
      });
    }

    return { matchedImmediately: false };
  }

  async _activateMatchedGame(matchRow) {
    await this.leaveActiveMatchChannel();
    if (!this.user || !matchRow) return;

    const myColor = matchRow.white_id === this.user.id ? 'w' : 'b';
    const oppId = myColor === 'w' ? matchRow.black_id : matchRow.white_id;
    let whiteUsername = matchRow.white_username;
    let blackUsername = matchRow.black_username;

    if (!whiteUsername || !blackUsername) {
      const oppProf = await this.fetchProfileById(oppId);
      const myName = this.profile?.username || 'Player';
      const oppName = oppProf?.username || 'Opponent';
      whiteUsername = myColor === 'w' ? myName : oppName;
      blackUsername = myColor === 'b' ? myName : oppName;
    }

    const tcParsed = parseSecondsAndIncrement(matchRow.time_control);
    const category = matchRow.category || inferCategoryFromTimeControl(matchRow.time_control);
    const seconds =
      typeof matchRow.initial_seconds === 'number' ? matchRow.initial_seconds : tcParsed.seconds;
    const increment =
      typeof matchRow.increment_seconds === 'number'
        ? matchRow.increment_seconds
        : tcParsed.increment;

    this.activeMatch = {
      ...matchRow,
      white_username: whiteUsername,
      black_username: blackUsername,
      category,
      initial_seconds: seconds,
      increment_seconds: increment,
      moves: Array.isArray(matchRow.moves) ? [...matchRow.moves] : []
    };

    // Subscribe to live Postgres changes + low-latency broadcast on this match
    const matchId = matchRow.id;
    this.matchChannelReady = false;
    const mChan = this.client
      .channel(`ranked-match:${matchId}`, {
        config: { broadcast: { self: false } }
      })
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'matches',
          filter: `id=eq.${matchId}`
        },
        (payload) => {
          if (!payload || !payload.new || !this.activeMatch) return;
          if (payload.new.id !== this.activeMatch.id) return;
          this.activeMatch = {
            ...this.activeMatch,
            ...payload.new,
            moves: Array.isArray(payload.new.moves)
              ? payload.new.moves
              : this.activeMatch.moves
          };
          if (typeof this.onMatchUpdate === 'function') {
            this.onMatchUpdate(this.activeMatch, null);
          }
        }
      )
      .on('broadcast', { event: 'ranked_event' }, ({ payload }) => {
        if (!payload || !this.activeMatch || payload.matchId !== this.activeMatch.id) return;
        if (payload.type === 'REMATCH_CREATED' && payload.matchRow) {
          this._activateMatchedGame(payload.matchRow).catch((err) => {
            console.warn('Rematch activation warning:', err);
          });
          return;
        }
        if (typeof this.onMatchUpdate === 'function') {
          this.onMatchUpdate(this.activeMatch, payload);
        }
      })
      .on('broadcast', { event: 'rematch_offer' }, ({ payload }) => {
        if (!payload || !this.activeMatch || payload.matchId !== this.activeMatch.id) return;
        if (typeof this.onMatchUpdate === 'function') {
          this.onMatchUpdate(this.activeMatch, { ...payload, type: 'REMATCH_OFFER' });
        }
      })
      .on('broadcast', { event: 'match_chat' }, ({ payload }) => {
        if (!payload || !this.activeMatch || payload.matchId !== this.activeMatch.id) return;
        if (typeof this.onMatchUpdate === 'function') {
          this.onMatchUpdate(this.activeMatch, { ...payload, type: 'MATCH_CHAT' });
        }
      })
      .subscribe((status) => {
        this.matchChannelReady = status === 'SUBSCRIBED';
      });

    this.matchChannel = mChan;

    if (typeof this.onMatchFound === 'function') {
      this.onMatchFound({
        matchId,
        myColor,
        myElo: myColor === 'w' ? matchRow.white_elo : matchRow.black_elo,
        opponentId: oppId,
        opponentUsername: myColor === 'w' ? blackUsername : whiteUsername,
        opponentElo: myColor === 'w' ? matchRow.black_elo : matchRow.white_elo,
        whiteElo: matchRow.white_elo,
        blackElo: matchRow.black_elo,
        whiteUsername,
        blackUsername,
        timeControlCode: matchRow.time_control,
        timeLabel: tcParsed.label,
        category,
        seconds,
        increment
      });
    }
  }

  async leaveActiveMatchChannel() {
    this.matchChannelReady = false;
    if (this.matchChannel && this.client) {
      try {
        await this.client.removeChannel(this.matchChannel);
      } catch {
        // Ignore teardown errors
      }
    }
    this.matchChannel = null;
    this.activeMatch = null;
  }

  _sendBroadcast(eventPayload, eventName = 'ranked_event') {
    if (!this.matchChannel || !this.matchChannelReady || !this.activeMatch) return;
    try {
      this.matchChannel.send({
        type: 'broadcast',
        event: eventName,
        payload: {
          ...eventPayload,
          matchId: this.activeMatch.id
        }
      });
    } catch {
      // Non-fatal; Postgres UPDATE Realtime still delivers
    }
  }

  /**
   * Sends an ephemeral in-game quick reaction or short chat message (max 120 chars)
   * over Supabase Realtime Broadcast — zero database writes!
   */
  sendChatMessage({ text, isQuick = false }) {
    if (!this.activeMatch || !this.user) return null;
    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) return null;
    const payload = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      senderId: this.user.id,
      senderName: this.profile?.username || 'Player',
      text: clean,
      isQuick: Boolean(isQuick),
      ts: Date.now()
    };
    this._sendBroadcast(payload, 'match_chat');
    return payload;
  }

  /**
   * Sends a rematch offer over Supabase Realtime Broadcast on the current match channel.
   */
  sendRematchOffer() {
    if (!this.activeMatch || !this.user) return false;
    this._sendBroadcast(
      {
        type: 'REMATCH_OFFER',
        fromUserId: this.user.id,
        fromUsername: this.profile?.username || 'Opponent'
      },
      'rematch_offer'
    );
    return true;
  }

  /**
   * Declines an incoming rematch offer over Supabase Realtime Broadcast.
   */
  declineRematchOffer() {
    if (!this.activeMatch || !this.user) return false;
    this._sendBroadcast({
      type: 'REMATCH_DECLINE',
      fromUserId: this.user.id
    });
    return true;
  }

  /**
   * Accepts an incoming rematch offer: creates a new `public.matches` row with swapped colors
   * (`white_id` <-> `black_id`), broadcasts `REMATCH_CREATED` to the opponent on the old channel,
   * then cleanly transitions both players onto the new match channel.
   */
  async acceptRematchAndCreateMatch() {
    if (!this.client || !this.activeMatch || !this.user) return null;
    const prev = this.activeMatch;
    const category = prev.category || inferCategoryFromTimeControl(prev.time_control);
    const tcParsed = parseSecondsAndIncrement(prev.time_control);
    const seconds = typeof prev.initial_seconds === 'number' ? prev.initial_seconds : tcParsed.seconds;
    const increment =
      typeof prev.increment_seconds === 'number' ? prev.increment_seconds : tcParsed.increment;

    // Swap colors!
    const newWhiteId = prev.black_id;
    const newBlackId = prev.white_id;
    const newWhiteUsername = prev.black_username || 'White';
    const newBlackUsername = prev.white_username || 'Black';

    // Pull latest ratings from profiles when available
    let newWhiteElo = prev.black_elo || DEFAULT_STARTING_ELO;
    let newBlackElo = prev.white_elo || DEFAULT_STARTING_ELO;
    try {
      const [wp, bp] = await Promise.all([
        this.fetchProfileById(newWhiteId),
        this.fetchProfileById(newBlackId)
      ]);
      if (wp) newWhiteElo = getProfileEloForCategory(wp, category);
      if (bp) newBlackElo = getProfileEloForCategory(bp, category);
    } catch {
      // Keep previous ELOs if profile lookup fails
    }

    const clockMs = seconds * 1000;
    const newMatchPayload = {
      white_id: newWhiteId,
      black_id: newBlackId,
      white_username: newWhiteUsername,
      black_username: newBlackUsername,
      white_elo: newWhiteElo,
      black_elo: newBlackElo,
      time_control: prev.time_control,
      category,
      initial_seconds: seconds,
      increment_seconds: increment,
      fen: INITIAL_FEN,
      moves: [],
      last_move: null,
      turn: 'w',
      white_time_ms: clockMs,
      black_time_ms: clockMs,
      draw_offer_by: null,
      status: 'active',
      winner: null,
      result_reason: null,
      elo_delta: null
    };

    let ins = await this.client.from('matches').insert(newMatchPayload).select('*').single();
    if (ins.error && isMissingColumnError(ins.error)) {
      ins = await this.client
        .from('matches')
        .insert({
          white_id: newWhiteId,
          black_id: newBlackId,
          white_elo: newWhiteElo,
          black_elo: newBlackElo,
          time_control: prev.time_control,
          fen: INITIAL_FEN,
          moves: [],
          white_time_ms: clockMs,
          black_time_ms: clockMs,
          status: 'active'
        })
        .select('*')
        .single();
    }

    if (ins.error || !ins.data) {
      throw new Error(ins.error?.message || 'Could not create rematch.');
    }

    // Notify opponent on the old match channel BEFORE leaving it!
    this._sendBroadcast({
      type: 'REMATCH_CREATED',
      matchRow: ins.data
    });

    // Brief tick so broadcast flushes before channel teardown
    await new Promise((r) => setTimeout(r, 80));
    await this._activateMatchedGame(ins.data);
    return ins.data;
  }

  /**
   * Fetches the last N completed ranked matches for any player (for Profile Match History + ELO Chart).
   */
  async fetchPlayerMatchHistory(userId, limit = 15) {
    if (!userId) return [];
    await this.init();
    if (!this.client) return [];

    const { data, error } = await this.client
      .from('matches')
      .select('*')
      .eq('status', 'completed')
      .or(`white_id.eq.${userId},black_id.eq.${userId}`)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error || !Array.isArray(data)) {
      return [];
    }

    return data.map((row) => {
      const isWhite = row.white_id === userId;
      const myColor = isWhite ? 'w' : 'b';
      const myEloBefore = Number(isWhite ? row.white_elo : row.black_elo) || DEFAULT_STARTING_ELO;
      const opponentElo = Number(isWhite ? row.black_elo : row.white_elo) || DEFAULT_STARTING_ELO;
      const opponentId = isWhite ? row.black_id : row.white_id;
      const opponentUsername = isWhite
        ? row.black_username || 'Opponent'
        : row.white_username || 'Opponent';

      let outcome = 'draw';
      if (row.winner === myColor) outcome = 'win';
      else if (row.winner === 'w' || row.winner === 'b') outcome = 'loss';

      let eloDelta = 0;
      if (isWhite && typeof row.white_elo_delta === 'number') {
        eloDelta = Math.round(row.white_elo_delta);
      } else if (!isWhite && typeof row.black_elo_delta === 'number') {
        eloDelta = Math.round(row.black_elo_delta);
      } else if (typeof row.elo_delta === 'number') {
        // Fallback: elo_delta stores White's signed delta or magnitude
        const calc = calculateEloChange(
          Number(row.white_elo) || 1000,
          Number(row.black_elo) || 1000,
          row.winner || 'draw'
        );
        eloDelta = isWhite ? calc.whiteDelta : calc.blackDelta;
      } else {
        const calc = calculateEloChange(
          Number(row.white_elo) || 1000,
          Number(row.black_elo) || 1000,
          row.winner || 'draw'
        );
        eloDelta = isWhite ? calc.whiteDelta : calc.blackDelta;
      }

      const rawAcc = isWhite ? row.white_accuracy : row.black_accuracy;
      const myAccuracy =
        rawAcc !== null && rawAcc !== undefined && Number.isFinite(Number(rawAcc))
          ? Number(Number(rawAcc).toFixed(1))
          : null;

      return {
        id: row.id,
        createdAt: row.created_at || null,
        timeControl: row.time_control || '10+0',
        category: row.category || inferCategoryFromTimeControl(row.time_control),
        myColor,
        whiteUsername: row.white_username || 'White',
        blackUsername: row.black_username || 'Black',
        opponentId,
        opponentUsername,
        opponentElo,
        myEloBefore,
        eloDelta,
        myEloAfter: Math.max(100, myEloBefore + eloDelta),
        outcome,
        reason: row.result_reason || '',
        openingEco: row.eco_code || '',
        openingName: row.opening_name || '',
        myAccuracy,
        pgn: buildPgnFromMatchRow(row),
        moves: Array.isArray(row.moves) ? row.moves : []
      };
    });
  }

  /**
   * Saves Stockfish Post-Game Analysis accuracies onto a completed `matches` row (non-fatal).
   */
  async saveMatchAccuracy(matchId, { whiteAccuracy = null, blackAccuracy = null } = {}) {
    if (!this.client || !matchId) return;
    if (whiteAccuracy === null && blackAccuracy === null) return;
    try {
      await this.client
        .from('matches')
        .update({
          white_accuracy: whiteAccuracy !== null ? Number(Number(whiteAccuracy).toFixed(1)) : null,
          black_accuracy: blackAccuracy !== null ? Number(Number(blackAccuracy).toFixed(1)) : null
        })
        .eq('id', matchId);
    } catch {
      // Ignore if accuracy columns are not yet migrated
    }
  }

  /**
   * Publishes a newly committed move & clock snapshot to `public.matches` + Realtime channel.
   */
  async publishMove({ moveEntry, fen, turn, whiteTimeMs, blackTimeMs }) {
    if (!this.client || !this.activeMatch) return;
    const matchId = this.activeMatch.id;
    const updatedMoves = [...(this.activeMatch.moves || []), moveEntry];
    this.activeMatch.moves = updatedMoves;
    this.activeMatch.fen = fen;
    this.activeMatch.last_move = moveEntry;
    this.activeMatch.turn = turn;
    this.activeMatch.white_time_ms = whiteTimeMs;
    this.activeMatch.black_time_ms = blackTimeMs;
    this.activeMatch.draw_offer_by = null;

    this._sendBroadcast({
      type: 'MOVE',
      moveEntry,
      fen,
      turn,
      whiteTimeMs,
      blackTimeMs
    });

    let upd = await this.client
      .from('matches')
      .update({
        fen,
        moves: updatedMoves,
        last_move: moveEntry,
        turn,
        white_time_ms: whiteTimeMs,
        black_time_ms: blackTimeMs,
        draw_offer_by: null,
        updated_at: new Date().toISOString()
      })
      .eq('id', matchId);

    if (upd.error && isMissingColumnError(upd.error)) {
      await this.client
        .from('matches')
        .update({
          fen,
          moves: updatedMoves,
          white_time_ms: whiteTimeMs,
          black_time_ms: blackTimeMs
        })
        .eq('id', matchId);
    }
  }

  /**
   * Publishes a draw offer or decline ('w' | 'b' | 'declined_w' | 'declined_b' | null).
   */
  async publishDrawState(drawOfferBy) {
    if (!this.client || !this.activeMatch) return;
    this.activeMatch.draw_offer_by = drawOfferBy;
    this._sendBroadcast({
      type: 'DRAW_STATE',
      drawOfferBy
    });

    await this.client
      .from('matches')
      .update({
        draw_offer_by: drawOfferBy,
        updated_at: new Date().toISOString()
      })
      .eq('id', this.activeMatch.id)
      .then(() => {}, () => {});
  }

  /**
   * Computes standard ELO changes (K=32), finalizes `public.matches` (`elo_delta`, `status='completed'`),
   * updates `public.profiles` W/L/D + new ELO (idempotently via RPC or safe per-user fallback),
   * and returns the local player's ELO transition summary for the Game Over modal.
   */
  async finalizeMatch({
    winner, // 'w' | 'b' | 'draw'
    reason = 'checkmate',
    finalFen = null,
    whiteTimeMs = null,
    blackTimeMs = null,
    ecoCode = null,
    openingName = null,
    pgn = null,
    isRemoteTrigger = false
  }) {
    if (!this.activeMatch || !this.user) return null;

    const match = this.activeMatch;
    const matchId = match.id;
    const myColor = match.white_id === this.user.id ? 'w' : 'b';
    const normalizedWinner = winner === 'w' || winner === 'b' ? winner : 'draw';
    const category = match.category || inferCategoryFromTimeControl(match.time_control);

    const calc = calculateEloChange(
      match.white_elo,
      match.black_elo,
      normalizedWinner,
      ELO_K_FACTOR
    );

    const myEloBefore = myColor === 'w' ? calc.whiteEloBefore : calc.blackEloBefore;
    const myEloAfter = myColor === 'w' ? calc.whiteEloAfter : calc.blackEloAfter;
    const myDelta = myColor === 'w' ? calc.whiteDelta : calc.blackDelta;
    const mySummary = {
      matchId,
      category,
      eloBefore: myEloBefore,
      eloAfter: myEloAfter,
      delta: myDelta,
      formatted: formatEloTransitionText(myEloBefore, myEloAfter, myDelta)
    };

    if (!isRemoteTrigger) {
      this._sendBroadcast({
        type: 'GAME_OVER',
        winner: normalizedWinner,
        reason,
        whiteDelta: calc.whiteDelta
      });
    }

    if (this._finalizedMatchIds.has(matchId)) {
      return mySummary;
    }
    this._finalizedMatchIds.add(matchId);

    if (this.client) {
      // Strategy 1: Atomic SECURITY DEFINER RPC (updates matches + both profiles in 1 transaction)
      const rpcRes = await this.client.rpc('finalize_ranked_match', {
        p_match_id: matchId,
        p_winner: normalizedWinner,
        p_result_reason: reason,
        p_final_fen: finalFen,
        p_white_time_ms: whiteTimeMs,
        p_black_time_ms: blackTimeMs
      });

      if (!rpcRes.error && !isRemoteTrigger) {
        // Persist matched ECO opening, PGN & signed deltas on the completed match row (non-fatal)
        const extraPatch = {
          white_elo_delta: calc.whiteDelta,
          black_elo_delta: calc.blackDelta
        };
        if (ecoCode) extraPatch.eco_code = ecoCode;
        if (openingName) extraPatch.opening_name = openingName;
        if (pgn) extraPatch.pgn = pgn;
        try {
          const exRes = await this.client.from('matches').update(extraPatch).eq('id', matchId);
          if (exRes.error && isMissingColumnError(exRes.error)) {
            for (const [k, v] of Object.entries(extraPatch)) {
              await this.client
                .from('matches')
                .update({ [k]: v })
                .eq('id', matchId)
                .then(() => {}, () => {});
            }
          }
        } catch {
          // Ignore optional column update errors
        }
      }

      if (rpcRes.error) {
        // Strategy 2: Pure client-side fallback if RPC was not created in SQL Editor
        if (!isRemoteTrigger) {
          let mUpd = await this.client
            .from('matches')
            .update({
              status: 'completed',
              winner: normalizedWinner,
              result_reason: reason,
              elo_delta: calc.whiteDelta,
              white_elo_delta: calc.whiteDelta,
              black_elo_delta: calc.blackDelta,
              eco_code: ecoCode || null,
              opening_name: openingName || null,
              pgn: pgn || null,
              fen: finalFen || match.fen,
              white_time_ms: whiteTimeMs ?? match.white_time_ms,
              black_time_ms: blackTimeMs ?? match.black_time_ms,
              draw_offer_by: null,
              updated_at: new Date().toISOString()
            })
            .eq('id', matchId)
            .eq('status', 'active');

          if (mUpd.error && isMissingColumnError(mUpd.error)) {
            await this.client
              .from('matches')
              .update({
                status: 'completed',
                winner: normalizedWinner,
                elo_delta: calc.whiteDelta,
                fen: finalFen || match.fen
              })
              .eq('id', matchId);
          }
        }

        // Update local user's own profile row once under standard `auth.uid() = id` RLS
        if (!this._localProfileUpdatedMatchIds.has(matchId)) {
          this._localProfileUpdatedMatchIds.add(matchId);
          const freshProf = await this.ensureAndFetchProfile(this.user);
          if (freshProf) {
            const didWin = normalizedWinner === myColor;
            const didDraw = normalizedWinner === 'draw';
            const rawKeys = freshProf._rawKeys || [];
            const patch = {
              wins: freshProf.wins + (didWin ? 1 : 0),
              losses: freshProf.losses + (!didWin && !didDraw ? 1 : 0),
              draws: freshProf.draws + (didDraw ? 1 : 0)
            };
            const primaryEloCol = `elo_${category}`;
            const altEloCol = `${category}_elo`;
            if (rawKeys.length === 0 || rawKeys.includes(primaryEloCol)) {
              patch[primaryEloCol] = myEloAfter;
            } else if (rawKeys.includes(altEloCol)) {
              patch[altEloCol] = myEloAfter;
            }
            if (rawKeys.includes('games_played') || rawKeys.length === 0) {
              patch.games_played = freshProf.games_played + 1;
            }
            if (rawKeys.includes('elo')) {
              patch.elo = myEloAfter;
            }
            await this.client.from('profiles').update(patch).eq('id', this.user.id);
          }
        }
      }

      await this.refreshProfile();

      // Update daily streak and evaluate ELO / Giant Slayer badges after every ranked match
      const oppEloBefore = myColor === 'w' ? calc.blackEloBefore : calc.whiteEloBefore;
      const didWinMatch = normalizedWinner === myColor;
      const earnedBadges = [];
      const prof = this.profile;
      const maxElo = prof
        ? Math.max(prof.elo_bullet || 0, prof.elo_blitz || 0, prof.elo_rapid || 0, myEloAfter)
        : myEloAfter;
      if (maxElo >= 1000) earnedBadges.push('elo_1000');
      if (maxElo >= 1500) earnedBadges.push('elo_1500');
      if (didWinMatch && oppEloBefore - myEloBefore >= 200) {
        earnedBadges.push('giant_slayer');
      }

      await this.recordDailyActivity();
      if (earnedBadges.length > 0) {
        const newlyUnlocked = await this.unlockBadges(earnedBadges);
        mySummary.newlyUnlockedBadges = newlyUnlocked;
      }
    }

    return mySummary;
  }

  /**
   * Safely patches `public.profiles` for the logged-in user, falling back per-key if
   * some newer optional columns (e.g. puzzle_rating / badges) haven't been migrated yet.
   */
  async _safePatchProfile(patch) {
    if (!this.client || !this.user || !patch || Object.keys(patch).length === 0) return false;
    const res = await this.client.from('profiles').update(patch).eq('id', this.user.id);
    if (!res.error) return true;
    if (!isMissingColumnError(res.error)) return false;

    let anySaved = false;
    for (const [key, value] of Object.entries(patch)) {
      const single = await this.client
        .from('profiles')
        .update({ [key]: value })
        .eq('id', this.user.id);
      if (!single.error) anySaved = true;
    }
    return anySaved;
  }

  /**
   * Updates `current_streak` and `last_active_date` in Supabase `public.profiles`
   * whenever a logged-in user completes a match or solves a puzzle.
   */
  async recordDailyActivity(todayUtcStr = getUtcDateString()) {
    if (!this.user || !this.isVerified) return null;
    if (!this.profile) {
      await this.ensureAndFetchProfile(this.user);
    }
    if (!this.profile) return null;

    const next = computeNextDailyStreak(
      this.profile.current_streak,
      this.profile.last_active_date,
      todayUtcStr
    );
    this.profile.current_streak = next.current_streak;
    this.profile.last_active_date = next.last_active_date;

    if (next.changed) {
      await this._safePatchProfile({
        current_streak: next.current_streak,
        last_active_date: next.last_active_date
      });
      this._emitAuth();
    }
    return next;
  }

  /**
   * Unlocks one or more achievement badges in `profiles.badges` (idempotent) and
   * returns the array of newly unlocked badge IDs.
   */
  async unlockBadges(badgeIds = []) {
    if (!Array.isArray(badgeIds) || badgeIds.length === 0) return [];
    if (!this.user || !this.isVerified) return [];
    if (!this.profile) {
      await this.ensureAndFetchProfile(this.user);
    }
    if (!this.profile) return [];

    const existing = new Set(Array.isArray(this.profile.badges) ? this.profile.badges : []);
    const newlyUnlocked = [];
    for (const id of badgeIds) {
      const clean = String(id || '').trim();
      if (clean && !existing.has(clean)) {
        existing.add(clean);
        newlyUnlocked.push(clean);
      }
    }
    if (newlyUnlocked.length === 0) return [];

    const merged = Array.from(existing);
    this.profile.badges = merged;
    await this._safePatchProfile({ badges: merged });
    this._emitAuth();
    return newlyUnlocked;
  }

  /**
   * Persists Daily Puzzle rating changes and/or Puzzle Rush high scores to `public.profiles`,
   * updates daily streak, and automatically unlocks `puzzle_streak_10` when score >= 10.
   */
  async updatePuzzleStats({
    newPuzzleRating = null,
    puzzleRushScore = null,
    markDailyActive = true,
    todayUtcStr = getUtcDateString()
  } = {}) {
    if (!this.user || !this.isVerified) {
      return { saved: false, newlyUnlockedBadges: [] };
    }
    if (!this.profile) {
      await this.ensureAndFetchProfile(this.user);
    }
    if (!this.profile) {
      return { saved: false, newlyUnlockedBadges: [] };
    }

    const patch = {};
    if (typeof newPuzzleRating === 'number' && Number.isFinite(newPuzzleRating)) {
      const clamped = Math.max(400, Math.round(newPuzzleRating));
      this.profile.puzzle_rating = clamped;
      patch.puzzle_rating = clamped;
    }

    if (typeof puzzleRushScore === 'number' && Number.isFinite(puzzleRushScore)) {
      const score = Math.max(0, Math.round(puzzleRushScore));
      const best = Math.max(this.profile.puzzle_rush_best || 0, score);
      if (best !== this.profile.puzzle_rush_best) {
        this.profile.puzzle_rush_best = best;
        patch.puzzle_rush_best = best;
      }
    }

    if (markDailyActive) {
      const nextStreak = computeNextDailyStreak(
        this.profile.current_streak,
        this.profile.last_active_date,
        todayUtcStr
      );
      this.profile.current_streak = nextStreak.current_streak;
      this.profile.last_active_date = nextStreak.last_active_date;
      if (nextStreak.changed) {
        patch.current_streak = nextStreak.current_streak;
        patch.last_active_date = nextStreak.last_active_date;
      }
    }

    const newlyUnlockedBadges = [];
    if (typeof puzzleRushScore === 'number' && puzzleRushScore >= 10) {
      const existing = new Set(Array.isArray(this.profile.badges) ? this.profile.badges : []);
      if (!existing.has('puzzle_streak_10')) {
        existing.add('puzzle_streak_10');
        newlyUnlockedBadges.push('puzzle_streak_10');
        this.profile.badges = Array.from(existing);
        patch.badges = this.profile.badges;
      }
    }

    if (Object.keys(patch).length > 0) {
      await this._safePatchProfile(patch);
      this._emitAuth();
    }

    return {
      saved: true,
      puzzleRating: this.profile.puzzle_rating,
      puzzleRushBest: this.profile.puzzle_rush_best,
      currentStreak: this.profile.current_streak,
      newlyUnlockedBadges
    };
  }
}
