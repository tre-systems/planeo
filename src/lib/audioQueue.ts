// Sequential 3D-spatialized audio playback queue for shared agent voices.
//
// - Reuses a single persistent HTMLAudioElement unlocked during the Start
//   overlay click gesture so Chrome, Safari, and mobile browsers allow
//   subsequent async agent speech without autoplay errors.
// - Routes playback through a Web Audio HRTF PannerNode (with graceful plain
//   stereo fallback when Web Audio is unavailable) synced every frame to the
//   player's camera pose and the currently speaking eyeball's 3D coordinates.
// - Plays one utterance at a time so Orion, Nova, and Vega never talk over each
//   other, bounding pending live clips and guarding against stalled elements.

export type Vec3Tuple = readonly [number, number, number];

export interface QueuedAudioItem {
  id: string;
  src: string;
  speakerId?: string | undefined;
  onStart?: () => void;
  onEnd?: () => void;
  onBlocked?: () => void;
  onError?: () => void;
  onCancelled?: () => void;
}

export interface AudioPlayerAdapter {
  play(
    src: string,
    handlers: {
      onEnded: () => void;
      onError: () => void;
    },
  ): Promise<void>;
  stop(): void;
  unlock(): void;
  updateListenerPose?: (
    position: Vec3Tuple,
    forward: Vec3Tuple,
    up?: Vec3Tuple,
  ) => void;
  updateSourcePosition?: (position: Vec3Tuple | null) => void;
}

const MAX_PENDING_LIVE_ITEMS = 3;
// Max wall-clock duration for a single 240-char utterance (~18 s max real
// speech). Guarantees a stalled browser media element can never deadlock the
// sequential queue forever.
const MAX_CLIP_PLAYBACK_MS = 45_000;
// Tiny 44-byte silent PCM WAV used to prime Safari/Chrome autoplay inside the
// Start overlay click gesture.
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

const setParam = (
  param: AudioParam | undefined,
  value: number,
  now: number,
): void => {
  if (!param || !Number.isFinite(value)) return;
  try {
    param.setValueAtTime(value, now);
  } catch {
    param.value = value;
  }
};

const createBrowserAudioAdapter = (): AudioPlayerAdapter => {
  let element: HTMLAudioElement | null = null;
  let audioCtx: AudioContext | null = null;
  let panner: PannerNode | null = null;
  let spatialWired = false;
  let spatialFailed = false;
  let unlocked = false;
  let lastListenerPos: Vec3Tuple = [0, 0, 0];

  const getElement = (): HTMLAudioElement | null => {
    if (typeof Audio === "undefined") return null;
    if (!element) {
      element = new Audio();
      element.preload = "auto";
    }
    return element;
  };

  // Lazily attach a Web Audio HRTF PannerNode onto the single persistent
  // HTMLAudioElement inside a user gesture or playback start. Falls back
  // transparently to standard stereo HTMLAudioElement output if unsupported.
  const ensureSpatialGraph = (audio: HTMLAudioElement): void => {
    if (spatialWired || spatialFailed) return;
    if (typeof window === "undefined") {
      spatialFailed = true;
      return;
    }
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) {
      spatialFailed = true;
      return;
    }
    try {
      const ctx = new Ctx();
      const source = ctx.createMediaElementSource(audio);
      const node = ctx.createPanner();
      node.panningModel = "HRTF";
      node.distanceModel = "inverse";
      // Full volume within 35 units and gentle rolloff so voices stay clearly
      // audible across the 240-unit gallery while panning naturally in 3D.
      node.refDistance = 35;
      node.maxDistance = 320;
      node.rolloffFactor = 0.55;
      node.coneInnerAngle = 360;
      node.coneOuterAngle = 360;

      source.connect(node);
      node.connect(ctx.destination);
      audioCtx = ctx;
      panner = node;
      spatialWired = true;
    } catch {
      spatialFailed = true;
    }
  };

  const resumeContext = (): void => {
    if (audioCtx && audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => {});
    }
  };

  const applyPannerPosition = (pos: Vec3Tuple): void => {
    if (!audioCtx || !panner) return;
    const [x, y, z] = pos;
    const now = audioCtx.currentTime;
    if ("positionX" in panner && panner.positionX) {
      setParam(panner.positionX, x, now);
      setParam(panner.positionY, y, now);
      setParam(panner.positionZ, z, now);
    } else if (typeof panner.setPosition === "function") {
      panner.setPosition(x, y, z);
    }
  };

  return {
    unlock() {
      const audio = getElement();
      if (!audio) return;
      ensureSpatialGraph(audio);
      resumeContext();
      if (unlocked) return;
      unlocked = true;
      audio.src = SILENT_WAV_DATA_URI;
      audio.volume = 0;
      const playResult = audio.play();
      if (playResult && typeof playResult.then === "function") {
        void playResult
          .then(() => {
            // Only reset if real speech playback hasn't already taken over.
            if (audio.src === SILENT_WAV_DATA_URI) {
              audio.pause();
              audio.currentTime = 0;
            }
            audio.volume = 1;
          })
          .catch(() => {
            // Allow a subsequent click/keydown gesture to retry unlocking.
            unlocked = false;
            audio.volume = 1;
          });
      } else {
        audio.volume = 1;
      }
    },

    async play(src, handlers) {
      const audio = getElement();
      if (!audio) throw new Error("Audio unavailable");
      ensureSpatialGraph(audio);
      resumeContext();
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.volume = 1;
      audio.src = src;
      audio.onended = handlers.onEnded;
      audio.onerror = handlers.onError;
      await audio.play();
    },

    stop() {
      if (!element) return;
      element.onended = null;
      element.onerror = null;
      element.pause();
      element.removeAttribute("src");
      try {
        element.load();
      } catch {
        // Ignore load() errors in jsdom / headless environments.
      }
    },

    updateListenerPose(position, forward, up = [0, 1, 0]) {
      lastListenerPos = position;
      if (!audioCtx || audioCtx.state !== "running") return;
      const listener = audioCtx.listener;
      const now = audioCtx.currentTime;
      const [px, py, pz] = position;
      const [fx, fy, fz] = forward;
      const [ux, uy, uz] = up;

      if ("positionX" in listener && listener.positionX) {
        setParam(listener.positionX, px, now);
        setParam(listener.positionY, py, now);
        setParam(listener.positionZ, pz, now);
        setParam(listener.forwardX, fx, now);
        setParam(listener.forwardY, fy, now);
        setParam(listener.forwardZ, fz, now);
        setParam(listener.upX, ux, now);
        setParam(listener.upY, uy, now);
        setParam(listener.upZ, uz, now);
      } else {
        listener.setPosition?.(px, py, pz);
        listener.setOrientation?.(fx, fy, fz, ux, uy, uz);
      }
    },

    updateSourcePosition(position) {
      // Null position centers audio directly on the listener (full stereo).
      applyPannerPosition(position ?? lastListenerPos);
    },
  };
};

export class AudioPlaybackQueue {
  private readonly adapter: AudioPlayerAdapter;
  private readonly maxClipMs: number;
  private readonly pending: QueuedAudioItem[] = [];
  private readonly externalStopHandlers = new Set<() => void>();
  private active: QueuedAudioItem | null = null;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;
  private playbackSeq = 0;

  constructor(
    adapter: AudioPlayerAdapter = createBrowserAudioAdapter(),
    maxClipMs: number = MAX_CLIP_PLAYBACK_MS,
  ) {
    this.adapter = adapter;
    this.maxClipMs = maxClipMs;
  }

  private clearActiveTimer(): void {
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
  }

  private cancelExternalSpeech(): void {
    for (const stop of [...this.externalStopHandlers]) {
      try {
        stop();
      } catch {
        // Ignore external speech teardown failures.
      }
    }
  }

  // Register a cancel hook for out-of-band speech (e.g., Web Speech fallback)
  // so mute actions and queued Aura-1 clips never overlap with local speech.
  registerExternalStop(stop: () => void): () => void {
    this.externalStopHandlers.add(stop);
    return () => {
      this.externalStopHandlers.delete(stop);
    };
  }

  unlock(): void {
    this.adapter.unlock();
  }

  updateListenerPose(
    position: Vec3Tuple,
    forward: Vec3Tuple,
    up?: Vec3Tuple,
  ): void {
    this.adapter.updateListenerPose?.(position, forward, up);
  }

  updateSourcePosition(position: Vec3Tuple | null): void {
    this.adapter.updateSourcePosition?.(position);
  }

  enqueue(item: QueuedAudioItem): void {
    if (this.active?.id === item.id) return;
    if (this.pending.some((queued) => queued.id === item.id)) return;

    // Keep live chatter crisp: drop the oldest queued item if more than 3
    // utterances back up while the current speaker is talking.
    while (this.pending.length >= MAX_PENDING_LIVE_ITEMS) {
      const dropped = this.pending.shift();
      dropped?.onCancelled?.();
    }
    this.pending.push(item);
    if (!this.active) {
      this.pump();
    }
  }

  playNow(item: QueuedAudioItem): void {
    // Interrupt current playback and clear any queued auto-play backlog so an
    // explicit user Replay/Play click responds immediately.
    this.stopAll();
    this.pending.push(item);
    this.pump();
  }

  stop(id: string): void {
    const idx = this.pending.findIndex((queued) => queued.id === id);
    if (idx !== -1) {
      const [removed] = this.pending.splice(idx, 1);
      removed?.onCancelled?.();
    }
    if (this.active?.id === id) {
      const stopped = this.active;
      this.active = null;
      this.playbackSeq += 1;
      this.clearActiveTimer();
      this.adapter.stop();
      stopped.onCancelled?.();
      this.pump();
    }
  }

  stopAll(): void {
    this.playbackSeq += 1;
    this.clearActiveTimer();
    const prevActive = this.active;
    this.active = null;
    const prevPending = this.pending.splice(0, this.pending.length);
    this.adapter.stop();
    this.cancelExternalSpeech();
    prevActive?.onCancelled?.();
    for (const item of prevPending) {
      item.onCancelled?.();
    }
  }

  getActiveId(): string | null {
    return this.active?.id ?? null;
  }

  getActiveSpeakerId(): string | null {
    return this.active?.speakerId ?? null;
  }

  private pump(): void {
    if (this.active) return;
    const next = this.pending.shift();
    if (!next) return;

    this.cancelExternalSpeech();
    this.active = next;
    const seq = ++this.playbackSeq;

    const finish = (cb?: () => void) => {
      if (this.playbackSeq !== seq) return;
      this.clearActiveTimer();
      this.active = null;
      cb?.();
      this.pump();
    };

    if (this.maxClipMs > 0) {
      this.activeTimer = setTimeout(() => {
        if (this.playbackSeq !== seq) return;
        this.adapter.stop();
        finish(next.onEnd);
      }, this.maxClipMs);
    }

    void this.adapter
      .play(next.src, {
        onEnded: () => finish(next.onEnd),
        onError: () => finish(next.onError),
      })
      .then(() => {
        if (this.playbackSeq === seq) {
          next.onStart?.();
        }
      })
      .catch(() => {
        finish(next.onBlocked);
      });
  }
}

export const audioQueue = new AudioPlaybackQueue();

export const unlockAudioPlayback = (): void => {
  audioQueue.unlock();
};
