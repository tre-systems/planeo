// Sequential audio playback queue for shared agent voices.
//
// - Reuses a single persistent HTMLAudioElement unlocked during the Start
//   overlay click gesture so Chrome, Safari, and mobile browsers allow
//   subsequent async agent speech without autoplay errors.
// - Plays one utterance at a time so Orion and Nova never talk over each other,
//   bounding pending live clips so backgrounded tabs never replay a stale backlog.

export interface QueuedAudioItem {
  id: string;
  src: string;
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

const createBrowserAudioAdapter = (): AudioPlayerAdapter => {
  let element: HTMLAudioElement | null = null;
  let unlocked = false;

  const getElement = (): HTMLAudioElement | null => {
    if (typeof Audio === "undefined") return null;
    if (!element) {
      element = new Audio();
      element.preload = "auto";
    }
    return element;
  };

  return {
    unlock() {
      if (unlocked) return;
      const audio = getElement();
      if (!audio) return;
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
  };
};

export class AudioPlaybackQueue {
  private readonly adapter: AudioPlayerAdapter;
  private readonly maxClipMs: number;
  private readonly pending: QueuedAudioItem[] = [];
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

  unlock(): void {
    this.adapter.unlock();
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
    prevActive?.onCancelled?.();
    for (const item of prevPending) {
      item.onCancelled?.();
    }
  }

  getActiveId(): string | null {
    return this.active?.id ?? null;
  }

  private pump(): void {
    if (this.active) return;
    const next = this.pending.shift();
    if (!next) return;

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
