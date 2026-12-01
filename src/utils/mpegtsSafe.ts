import mpegts from 'mpegts.js';

interface EmitterLike {
  emit: (...args: unknown[]) => boolean;
  on: (...args: unknown[]) => EmitterLike;
  once: (...args: unknown[]) => EmitterLike;
  off: (...args: unknown[]) => EmitterLike;
  addListener: (...args: unknown[]) => EmitterLike;
  removeListener: (...args: unknown[]) => EmitterLike;
  removeAllListeners: (...args: unknown[]) => EmitterLike;
  listeners: () => unknown[];
  listenerCount: () => number;
  eventNames: () => unknown[];
}

const NOOP_EMITTER: EmitterLike = {
  emit: () => false,
  on: () => NOOP_EMITTER,
  once: () => NOOP_EMITTER,
  off: () => NOOP_EMITTER,
  addListener: () => NOOP_EMITTER,
  removeListener: () => NOOP_EMITTER,
  removeAllListeners: () => NOOP_EMITTER,
  listeners: () => [],
  listenerCount: () => 0,
  eventNames: () => [],
};

interface InternalEmitterHolder {
  _emitter?: EmitterLike | null;
}

interface InternalTransmuxer extends InternalEmitterHolder {
  _controller?: InternalEmitterHolder | null;
}

interface InternalPlayerEngine extends InternalEmitterHolder {
  _mse_controller?: InternalEmitterHolder | null;
  _transmuxer?: InternalTransmuxer | null;
  unload?: () => void;
  detachMediaElement?: () => void;
  destroy?: () => void;
}

interface InternalMpegtsPlayer extends InternalEmitterHolder {
  _player_engine?: InternalPlayerEngine | null;
}

interface CapturedInternals {
  player: InternalMpegtsPlayer;
  engine?: InternalPlayerEngine | null;
  mseController?: InternalEmitterHolder | null;
  transmuxer?: InternalTransmuxer | null;
  controller?: InternalEmitterHolder | null;
}

function captureInternals(player: mpegts.Player): CapturedInternals {
  const internalPlayer = player as unknown as InternalMpegtsPlayer;
  const engine = internalPlayer._player_engine ?? null;
  const mseController = engine?._mse_controller ?? null;
  const transmuxer = engine?._transmuxer ?? null;
  const controller = transmuxer?._controller ?? null;
  return {
    player: internalPlayer,
    engine,
    mseController,
    transmuxer,
    controller,
  };
}

function ensureNonNullEmitters(captured: CapturedInternals): void {
  const holders: Array<InternalEmitterHolder | null | undefined> = [
    captured.controller,
    captured.transmuxer,
    captured.mseController,
    captured.engine,
    captured.player,
  ];
  for (const holder of holders) {
    if (holder && holder._emitter == null) {
      holder._emitter = NOOP_EMITTER;
    }
  }
}

/**
 * Wraps an mpegts.js Player instance so that asynchronous microtask callbacks
 * inside Transmuxer (e.g. `_onPESPrivateDataDescriptor` queued via
 * `Promise.resolve().then(...)`) never throw a TypeError when `unload()` or
 * `destroy()` nulls out `_emitter` before the microtask queue drains.
 */
export function createSafeMpegtsPlayer(
  mediaDataSource: mpegts.MediaDataSource,
  config?: mpegts.Config,
): mpegts.Player {
  const player = mpegts.createPlayer(mediaDataSource, config);
  const internalPlayer = player as unknown as InternalMpegtsPlayer;
  const engine = internalPlayer._player_engine;

  if (engine) {
    if (typeof engine.unload === 'function') {
      const origUnload = engine.unload.bind(engine);
      engine.unload = () => {
        const snapshot = captureInternals(player);
        try {
          origUnload();
        } finally {
          ensureNonNullEmitters(snapshot);
        }
      };
    }

    if (typeof engine.detachMediaElement === 'function') {
      const origDetach = engine.detachMediaElement.bind(engine);
      engine.detachMediaElement = () => {
        const snapshot = captureInternals(player);
        try {
          origDetach();
        } finally {
          ensureNonNullEmitters(snapshot);
        }
      };
    }

    if (typeof engine.destroy === 'function') {
      const origDestroy = engine.destroy.bind(engine);
      engine.destroy = () => {
        const snapshot = captureInternals(player);
        try {
          origDestroy();
        } finally {
          ensureNonNullEmitters(snapshot);
        }
      };
    }
  }

  return player;
}

export function destroySafeMpegtsPlayer(player: mpegts.Player): void {
  const snapshot = captureInternals(player);
  try {
    try {
      player.pause();
    } catch {
      // ignore teardown errors
    }
    try {
      player.unload();
    } catch {
      // ignore teardown errors
    }
    try {
      player.detachMediaElement();
    } catch {
      // ignore teardown errors
    }
    try {
      player.destroy();
    } catch {
      // ignore teardown errors
    }
  } finally {
    ensureNonNullEmitters(snapshot);
  }
}
