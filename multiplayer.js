/**
 * multiplayer.js
 * Serverless 1v1 WebRTC P2P Multiplayer Controller for Amethyst Chess using PeerJS.
 * - Generates unambiguous 4-character uppercase alphanumeric room codes (e.g. "K7M2")
 * - Prefixes codes internally with "amethyst-chess-" on the public PeerJS broker
 * - Handles Host & Guest signaling, full-room rejection, timeouts, and clean disconnects
 */

export const PEER_ID_PREFIX = 'amethyst-chess-';

// Unambiguous 32-character uppercase alphabet (excludes O/0 and I/1)
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const PEER_CDN_FALLBACK = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';

const PEER_ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:global.stun.twilio.com:3478' }
  ]
};

/**
 * Generates a random 4-character unambiguous uppercase room code (e.g. "K7M2").
 */
export function generateRoomCode(length = 4) {
  let code = '';
  const max = ROOM_CODE_ALPHABET.length;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(length);
    crypto.getRandomValues(buf);
    for (let i = 0; i < length; i++) {
      code += ROOM_CODE_ALPHABET[buf[i] % max];
    }
    return code;
  }
  for (let i = 0; i < length; i++) {
    code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * max)];
  }
  return code;
}

/**
 * Normalizes user-entered room code text into up to 4 uppercase alphanumeric characters.
 */
export function normalizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

/**
 * Builds the full namespaced PeerJS broker ID for a 4-character room code.
 */
export function roomCodeToPeerId(roomCode) {
  return `${PEER_ID_PREFIX}${normalizeRoomCode(roomCode)}`;
}

let peerScriptPromise = null;

async function ensurePeerConstructor() {
  if (typeof window !== 'undefined' && typeof window.Peer === 'function') {
    return window.Peer;
  }
  if (typeof document === 'undefined') {
    throw new Error('PeerJS requires a browser environment.');
  }
  if (!peerScriptPromise) {
    peerScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PEER_CDN_FALLBACK;
      script.async = true;
      script.onload = () => {
        if (typeof window.Peer === 'function') {
          resolve(window.Peer);
        } else {
          reject(new Error('PeerJS library loaded without exposing Peer constructor.'));
        }
      };
      script.onerror = () => {
        peerScriptPromise = null;
        reject(new Error('Unable to load PeerJS networking library. Check your internet connection.'));
      };
      document.head.appendChild(script);
    });
  }
  return peerScriptPromise;
}

export class P2PMultiplayerManager {
  constructor({
    onRoomCreated = null,
    onChannelOpen = null,
    onMessage = null,
    onPeerDisconnected = null,
    onError = null
  } = {}) {
    this.onRoomCreated = onRoomCreated;
    this.onChannelOpen = onChannelOpen;
    this.onMessage = onMessage;
    this.onPeerDisconnected = onPeerDisconnected;
    this.onError = onError;

    this.peer = null;
    this.conn = null;
    this.role = null; // 'host' | 'guest' | null
    this.roomCode = null;
    this.connected = false;

    this._sessionId = 0;
    this._joinTimerId = null;
    this._suppressDisconnectEvent = false;
  }

  _clearJoinTimer() {
    if (this._joinTimerId !== null) {
      clearTimeout(this._joinTimerId);
      this._joinTimerId = null;
    }
  }

  /**
   * Cleanly tears down any active WebRTC DataChannel and PeerJS broker session.
   */
  disconnect({ silent = true } = {}) {
    this._sessionId++;
    this._clearJoinTimer();
    this._suppressDisconnectEvent = silent;

    const prevConn = this.conn;
    const prevPeer = this.peer;

    this.conn = null;
    this.peer = null;
    this.role = null;
    this.roomCode = null;
    this.connected = false;

    if (prevConn) {
      try {
        prevConn.close();
      } catch {
        // Ignore teardown errors
      }
    }
    if (prevPeer) {
      try {
        prevPeer.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  /**
   * Sends a JSON packet over the active WebRTC DataChannel.
   */
  send(packet) {
    if (!this.conn || !this.conn.open) return false;
    try {
      this.conn.send(packet);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Creates a new 1v1 room as Host with a random 4-character room code,
   * automatically retrying if the short code happens to be in use.
   */
  async createRoom(attempt = 0) {
    this.disconnect({ silent: true });
    const mySession = ++this._sessionId;
    this._suppressDisconnectEvent = false;

    let PeerCtor;
    try {
      PeerCtor = await ensurePeerConstructor();
    } catch (err) {
      if (this.onError) {
        this.onError({ code: 'LOAD_ERROR', message: err.message });
      }
      return null;
    }

    if (mySession !== this._sessionId) return null;

    const code = generateRoomCode(4);
    const fullPeerId = roomCodeToPeerId(code);

    return new Promise((resolve) => {
      let settled = false;
      const peer = new PeerCtor(fullPeerId, {
        debug: 0,
        config: PEER_ICE_CONFIG
      });

      this.peer = peer;
      this.role = 'host';
      this.roomCode = code;
      this.connected = false;

      peer.on('open', () => {
        if (mySession !== this._sessionId) return;
        settled = true;
        if (this.onRoomCreated) {
          this.onRoomCreated({ roomCode: code, peerId: fullPeerId });
        }
        resolve(code);
      });

      peer.on('connection', (incomingConn) => {
        if (mySession !== this._sessionId) return;

        // Reject 3rd-party connections if room already has an active opponent
        if (this.conn && this.conn.open) {
          incomingConn.on('open', () => {
            try {
              incomingConn.send({ type: 'ROOM_FULL' });
            } catch {
              // Ignore
            }
            setTimeout(() => {
              try {
                incomingConn.close();
              } catch {
                // Ignore
              }
            }, 120);
          });
          return;
        }

        this._attachConnection(incomingConn, mySession);
      });

      peer.on('error', (err) => {
        if (mySession !== this._sessionId) return;
        const errType = err && err.type ? err.type : '';

        if (errType === 'unavailable-id' && attempt < 5) {
          settled = true;
          resolve(this.createRoom(attempt + 1));
          return;
        }

        if (!settled) {
          settled = true;
          resolve(null);
        }

        if (!this.connected) {
          this.disconnect({ silent: true });
          if (this.onError) {
            this.onError({
              code: errType || 'HOST_ERROR',
              message:
                errType === 'unavailable-id'
                  ? 'Could not allocate a free room code — please try again.'
                  : 'Connection to matchmaking server failed — please check your network.'
            });
          }
        }
      });
    });
  }

  /**
   * Joins an existing 1v1 room as Guest using a 4-character room code.
   */
  async joinRoom(rawCode) {
    const code = normalizeRoomCode(rawCode);
    if (code.length !== 4) {
      if (this.onError) {
        this.onError({
          code: 'INVALID_CODE',
          message: 'Please enter a valid 4-character room code.'
        });
      }
      return false;
    }

    this.disconnect({ silent: true });
    const mySession = ++this._sessionId;
    this._suppressDisconnectEvent = false;

    let PeerCtor;
    try {
      PeerCtor = await ensurePeerConstructor();
    } catch (err) {
      if (this.onError) {
        this.onError({ code: 'LOAD_ERROR', message: err.message });
      }
      return false;
    }

    if (mySession !== this._sessionId) return false;

    const targetPeerId = roomCodeToPeerId(code);
    const peer = new PeerCtor(undefined, {
      debug: 0,
      config: PEER_ICE_CONFIG
    });

    this.peer = peer;
    this.role = 'guest';
    this.roomCode = code;
    this.connected = false;

    // 10s connection watchdog in case ICE or broker cannot find target room
    this._joinTimerId = setTimeout(() => {
      if (mySession !== this._sessionId || this.connected) return;
      this.disconnect({ silent: true });
      if (this.onError) {
        this.onError({
          code: 'TIMEOUT',
          message: 'Room not found or full — check the 4-character code.'
        });
      }
    }, 10000);

    peer.on('open', () => {
      if (mySession !== this._sessionId) return;
      const conn = peer.connect(targetPeerId, {
        reliable: true
      });
      this._attachConnection(conn, mySession);
    });

    peer.on('error', (err) => {
      if (mySession !== this._sessionId) return;
      const errType = err && err.type ? err.type : '';
      this._clearJoinTimer();

      if (errType === 'peer-unavailable') {
        this.disconnect({ silent: true });
        if (this.onError) {
          this.onError({
            code: 'ROOM_NOT_FOUND',
            message: 'Room not found or full — check the 4-character code.'
          });
        }
        return;
      }

      if (!this.connected) {
        this.disconnect({ silent: true });
        if (this.onError) {
          this.onError({
            code: errType || 'JOIN_ERROR',
            message: 'Room not found or full — check the 4-character code.'
          });
        }
      }
    });

    return true;
  }

  _attachConnection(conn, sessionId) {
    this.conn = conn;

    conn.on('open', () => {
      if (sessionId !== this._sessionId) return;
      // Note: for Guest, we still keep _joinTimerId alive briefly until Host replies
      // (or sends ROOM_FULL), clearing it as soon as valid packet/handshake arrives!
      if (this.role === 'host') {
        this._clearJoinTimer();
        this.connected = true;
      }
      if (this.onChannelOpen) {
        this.onChannelOpen({ role: this.role, roomCode: this.roomCode });
      }
    });

    conn.on('data', (data) => {
      if (sessionId !== this._sessionId) return;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'ROOM_FULL') {
        this._clearJoinTimer();
        this.disconnect({ silent: true });
        if (this.onError) {
          this.onError({
            code: 'ROOM_FULL',
            message: 'Room not found or full — check the 4-character code.'
          });
        }
        return;
      }

      if (!this.connected) {
        this._clearJoinTimer();
        this.connected = true;
      }

      if (this.onMessage) {
        this.onMessage(data);
      }
    });

    const handleDrop = () => {
      if (sessionId !== this._sessionId) return;
      this._clearJoinTimer();

      const wasConnected = this.connected;
      const suppressed = this._suppressDisconnectEvent;

      this.connected = false;
      this.conn = null;

      if (!wasConnected && this.role === 'guest' && !suppressed) {
        this.disconnect({ silent: true });
        if (this.onError) {
          this.onError({
            code: 'CLOSED_EARLY',
            message: 'Room not found or full — check the 4-character code.'
          });
        }
        return;
      }

      // If Guest drops or Host drops after an active connection, notify UI
      if (wasConnected && !suppressed) {
        this.disconnect({ silent: true });
        if (this.onPeerDisconnected) {
          this.onPeerDisconnected();
        }
      }
    };

    conn.on('close', handleDrop);
    conn.on('error', handleDrop);
  }
}
