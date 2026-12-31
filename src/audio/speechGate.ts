import { computeRmsInt16 } from './pcm.js';

export interface SpeechGateOptions {
  minSpeechMs: number;
  rmsThreshold: number;
  silenceEndMs: number;
  frameDurationMs?: number;
  nowMs?: () => number;
  onSpeechConfirmed: (speakerId: string, displayName: string, bufferedPcm16k: Buffer[]) => void;
  onSpeechChunk: (speakerId: string, pcm16kChunk: Buffer) => void;
  onSpeechEnded: (speakerId: string, displayName: string, durationMs: number) => void;
  onNoiseIgnored?: (speakerId: string, displayName: string, durationMs: number, maxRms: number) => void;
}

interface PendingFrame {
  pcm16k: Buffer;
  rms: number;
  timestampMs: number;
}

/**
 * Filters out coughs, clicks, and very short noises before confirming a real speech turn.
 * Once sustained voiced audio exceeds minSpeechMs, flushes pre-buffered frames immediately
 * and streams subsequent audio until silenceEndMs elapses or the stream closes.
 */
export class SpeakerSpeechGate {
  private readonly frameDurationMs: number;
  private readonly nowMs: () => number;
  private preBuffer: PendingFrame[] = [];
  private confirmed = false;
  private ended = false;
  private startTimestampMs: number | null = null;
  private lastVoicedTimestampMs: number | null = null;
  private voicedFramesCount = 0;
  private maxRms = 0;
  private silenceTimer: NodeJS.Timeout | null = null;

  constructor(
    public readonly speakerId: string,
    public readonly displayName: string,
    private readonly options: SpeechGateOptions
  ) {
    this.frameDurationMs = options.frameDurationMs ?? 20;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  pushPcm16k(pcm16k: Buffer): void {
    if (this.ended || pcm16k.length === 0) return;

    const now = this.nowMs();
    const rms = computeRmsInt16(pcm16k);
    if (rms > this.maxRms) this.maxRms = rms;

    const isVoiced = rms >= this.options.rmsThreshold;
    if (this.startTimestampMs === null) {
      if (!isVoiced) {
        // Ignore leading silence before any voiced energy appears.
        return;
      }
      this.startTimestampMs = now;
    }

    if (isVoiced) {
      this.voicedFramesCount++;
      this.lastVoicedTimestampMs = now;
      this.resetSilenceTimer();
    }

    if (!this.confirmed) {
      this.preBuffer.push({ pcm16k, rms, timestampMs: now });
      const bufferedMs = this.preBuffer.length * this.frameDurationMs;
      const voicedMs = this.voicedFramesCount * this.frameDurationMs;

      // Confirm once we have enough sustained audio AND at least ~140 ms of voiced energy
      // so a single short cough or mic bump is discarded cleanly.
      const requiredVoicedMs = Math.min(this.options.minSpeechMs, 140);
      if (bufferedMs >= this.options.minSpeechMs && voicedMs >= requiredVoicedMs) {
        this.confirmed = true;
        const chunks = this.preBuffer.map((f) => f.pcm16k);
        this.preBuffer = [];
        this.options.onSpeechConfirmed(this.speakerId, this.displayName, chunks);
      }
      return;
    }

    this.options.onSpeechChunk(this.speakerId, pcm16k);
  }

  finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.clearSilenceTimer();

    const endMs = this.lastVoicedTimestampMs ?? this.nowMs();
    const durationMs =
      this.startTimestampMs !== null
        ? Math.max(this.frameDurationMs, endMs - this.startTimestampMs + this.frameDurationMs)
        : 0;

    if (!this.confirmed) {
      if (this.preBuffer.length > 0) {
        this.options.onNoiseIgnored?.(
          this.speakerId,
          this.displayName,
          durationMs,
          Math.round(this.maxRms)
        );
      }
      this.preBuffer = [];
      return;
    }

    this.options.onSpeechEnded(this.speakerId, this.displayName, durationMs);
  }

  isConfirmed(): boolean {
    return this.confirmed;
  }

  private resetSilenceTimer(): void {
    this.clearSilenceTimer();
    this.silenceTimer = setTimeout(() => {
      this.finish();
    }, this.options.silenceEndMs);
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }
}
