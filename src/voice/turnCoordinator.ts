import { WakeWordDetector } from './wakeDetector.js';

export type BotMode = 'chat' | 'wake';

export interface TurnCoordinatorCallbacks {
  onBargeIn: () => void;
  onAttributeSpeaker: (displayName: string) => void;
  onForwardInputAudio: (pcm16kChunk: Buffer) => void;
  onEndInputStream: () => void;
  onEmitOutputAudio: (pcm48kStereoChunk: Buffer) => void;
  onOutputTurnFinished: () => void;
}

const MAX_WAKE_BUFFER_BYTES = 48_000 * 2 * 2 * 3; // Up to 3 seconds at 48 kHz stereo 16-bit

/**
 * Coordinates single-speaker input turns, barge-in interruption, and /mode wake gating.
 */
export class TurnCoordinator {
  private activeSpeakerId: string | null = null;
  private lastAttributedSpeakerId: string | null = null;
  private isBotSpeaking = false;
  private mode: BotMode;
  private currentTranscript = '';
  private wakeMatched = false;
  private pendingWakeAudio: Buffer[] = [];
  private pendingWakeBytes = 0;

  constructor(
    initialMode: BotMode,
    private readonly wakeDetector: WakeWordDetector,
    private readonly callbacks: TurnCoordinatorCallbacks
  ) {
    this.mode = initialMode;
  }

  getMode(): BotMode {
    return this.mode;
  }

  setMode(mode: BotMode): void {
    this.mode = mode;
    if (mode === 'chat' && !this.wakeMatched && this.pendingWakeAudio.length > 0) {
      this.wakeMatched = true;
      this.flushPendingWakeAudio();
    }
  }

  getActiveSpeakerId(): string | null {
    return this.activeSpeakerId;
  }

  isOutputPlaying(): boolean {
    return this.isBotSpeaking;
  }

  setBotSpeaking(speaking: boolean): void {
    this.isBotSpeaking = speaking;
  }

  handleSpeechConfirmed(
    speakerId: string,
    displayName: string,
    bufferedPcm16k: Buffer[]
  ): boolean {
    if (this.activeSpeakerId !== null && this.activeSpeakerId !== speakerId) {
      return false;
    }

    this.activeSpeakerId = speakerId;
    this.currentTranscript = '';
    this.wakeMatched = false;
    this.pendingWakeAudio = [];
    this.pendingWakeBytes = 0;

    if (this.isBotSpeaking) {
      this.isBotSpeaking = false;
      this.callbacks.onBargeIn();
    }

    if (this.lastAttributedSpeakerId !== speakerId) {
      this.lastAttributedSpeakerId = speakerId;
      this.callbacks.onAttributeSpeaker(displayName);
    }

    for (const chunk of bufferedPcm16k) {
      this.callbacks.onForwardInputAudio(chunk);
    }
    return true;
  }

  handleSpeechChunk(speakerId: string, pcm16kChunk: Buffer): void {
    if (this.activeSpeakerId !== speakerId) return;
    this.callbacks.onForwardInputAudio(pcm16kChunk);
  }

  handleSpeechEnded(speakerId: string): boolean {
    if (this.activeSpeakerId !== speakerId) return false;
    this.activeSpeakerId = null;
    this.callbacks.onEndInputStream();
    return true;
  }

  handleInputTranscription(text: string): void {
    this.currentTranscript = `${this.currentTranscript} ${text}`.trim();
    if (this.mode === 'wake' && !this.wakeMatched) {
      if (this.wakeDetector.matches(this.currentTranscript)) {
        this.wakeMatched = true;
        this.flushPendingWakeAudio();
      }
    }
  }

  handleOutputAudio48k(pcm48kStereo: Buffer): void {
    if (pcm48kStereo.length === 0) return;

    if (this.mode === 'chat' || this.wakeMatched) {
      this.isBotSpeaking = true;
      this.callbacks.onEmitOutputAudio(pcm48kStereo);
      return;
    }

    // Buffer briefly in wake mode until inputTranscription confirms a wake name.
    if (this.pendingWakeBytes + pcm48kStereo.length <= MAX_WAKE_BUFFER_BYTES) {
      this.pendingWakeAudio.push(pcm48kStereo);
      this.pendingWakeBytes += pcm48kStereo.length;
    }
  }

  handleServerInterrupted(): void {
    this.isBotSpeaking = false;
    this.pendingWakeAudio = [];
    this.pendingWakeBytes = 0;
    this.callbacks.onBargeIn();
  }

  handleOutputTurnComplete(): void {
    if (this.mode === 'wake' && !this.wakeMatched) {
      // Drop buffered audio since the bot was not addressed by name.
      this.pendingWakeAudio = [];
      this.pendingWakeBytes = 0;
      this.isBotSpeaking = false;
      return;
    }

    this.isBotSpeaking = false;
    this.callbacks.onOutputTurnFinished();
  }

  resetTurnState(): void {
    this.activeSpeakerId = null;
    this.lastAttributedSpeakerId = null;
    this.isBotSpeaking = false;
    this.currentTranscript = '';
    this.wakeMatched = false;
    this.pendingWakeAudio = [];
    this.pendingWakeBytes = 0;
  }

  private flushPendingWakeAudio(): void {
    if (this.pendingWakeAudio.length === 0) return;
    this.isBotSpeaking = true;
    for (const chunk of this.pendingWakeAudio) {
      this.callbacks.onEmitOutputAudio(chunk);
    }
    this.pendingWakeAudio = [];
    this.pendingWakeBytes = 0;
  }
}
