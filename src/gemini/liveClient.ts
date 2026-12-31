import {
  ActivityHandling,
  GoogleGenAI,
  Modality,
  type LiveConnectConfig,
  type LiveConnectParameters,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import type { GeminiVoiceName } from '../config.js';

export type PersonalityPresetId = 'friendly' | 'playful' | 'teacher' | 'brief';

const PERSONALITY_TEXT: Record<PersonalityPresetId, string> = {
  friendly:
    'Be warm, friendly, conversational, and helpful. Keep answers short (1-3 sentences) unless asked for detail.',
  playful:
    'Be upbeat, witty, and playful like a good friend in voice chat. Keep answers short and punchy unless asked for detail.',
  teacher:
    'Be patient, clear, and encouraging like a great tutor. Keep answers concise unless the listener asks for a deeper explanation.',
  brief:
    'Be ultra-concise and direct. Answer in 1-2 short sentences unless asked for detail.',
};

const FALLBACK_LIVE_MODELS = [
  'gemini-live-1',
  'gemini-2.5-flash-native-audio-latest',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
];

export interface GeminiSessionPreferences {
  voiceName: GeminiVoiceName;
  language: string; // 'auto' or specific language
  personalityPreset: PersonalityPresetId;
  customPersonality?: string;
}

export interface GeminiLiveCallbacks {
  onReady?: (model: string) => void;
  onAudioChunk: (pcm24kMono: Buffer) => void;
  onInputTranscription?: (text: string) => void;
  onOutputTranscription?: (text: string) => void;
  onTurnComplete?: () => void;
  onInterrupted?: () => void;
  onErrorNotice: (message: string) => void;
  onReconnecting?: (reason: string) => void;
}

export type LiveConnector = (params: LiveConnectParameters) => Promise<Session>;

export interface GeminiLiveClientOptions {
  apiKey: string;
  model: string;
  preferences: GeminiSessionPreferences;
  callbacks: GeminiLiveCallbacks;
  connector?: LiveConnector;
}

export function buildSystemInstruction(prefs: GeminiSessionPreferences): string {
  const personalityLine = prefs.customPersonality?.trim()
    ? `Personality: ${prefs.customPersonality.trim()} Keep answers short and natural for voice unless asked for detail.`
    : PERSONALITY_TEXT[prefs.personalityPreset];

  const languageLine =
    prefs.language.toLowerCase() === 'auto'
      ? 'Language rule: Reply in the exact language the speaker just used, and switch immediately when they switch. Handle code-mixed speech like Hinglish (Hindi+English) or Gujlish (Gujarati+English) naturally in the same style.'
      : `Language rule: Always reply in ${prefs.language}, even if the speaker uses another language, unless they explicitly ask you to translate.`;

  return [
    'You are a real-time voice assistant sitting inside a Discord voice channel.',
    personalityLine,
    languageLine,
    'Multiple people may be in the voice channel. When a turn starts with [Speaker: Name], that tells you who is speaking—use their name naturally when helpful, and do not read the bracketed tag aloud.',
    'You have Google Search enabled. Use it for current events, news, live sports scores, weather, or recent facts.',
    'Do not use markdown formatting, bullet lists, or URLs when speaking—speak cleanly as natural conversation.',
  ].join('\n');
}

function isQuotaError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('429') ||
    lower.includes('rate limit')
  );
}

function isAuthError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('api key') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied') ||
    lower.includes('401') ||
    lower.includes('403')
  );
}

function isModelUnavailableError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('not found') ||
    lower.includes('404') ||
    lower.includes('not supported') ||
    lower.includes('invalid model') ||
    lower.includes('model') && lower.includes('unavailable')
  );
}

export class GeminiLiveClient {
  private readonly ai: GoogleGenAI;
  private readonly connector: LiveConnector;
  private activeModel: string;
  private preferences: GeminiSessionPreferences;
  private session: Session | null = null;
  private resumptionHandle: string | undefined;
  private closedByUser = false;
  private reconnecting = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private goAwayTimer: NodeJS.Timeout | null = null;
  private connectPromise: Promise<void> | null = null;

  constructor(private readonly options: GeminiLiveClientOptions) {
    this.ai = new GoogleGenAI({
      apiKey: options.apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });
    this.connector =
      options.connector ?? ((params) => this.ai.live.connect(params));
    this.activeModel = options.model;
    this.preferences = { ...options.preferences };
  }

  getModel(): string {
    return this.activeModel;
  }

  getResumptionHandle(): string | undefined {
    return this.resumptionHandle;
  }

  isConnected(): boolean {
    return this.session !== null && !this.closedByUser;
  }

  async connect(): Promise<void> {
    if (this.closedByUser) return;
    if (this.session) return;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.connectWithFallback();
    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  private buildConnectConfig(): LiveConnectConfig {
    return {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.preferences.voiceName,
          },
        },
      },
      systemInstruction: buildSystemInstruction(this.preferences),
      tools: [{ googleSearch: {} }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: {
        slidingWindow: {},
      },
      sessionResumption: this.resumptionHandle
        ? { handle: this.resumptionHandle }
        : {},
      realtimeInputConfig: {
        automaticActivityDetection: {
          silenceDurationMs: 600,
        },
        activityHandling: ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
      },
    };
  }

  private async connectWithFallback(): Promise<void> {
    const candidates = [
      this.activeModel,
      ...FALLBACK_LIVE_MODELS.filter((m) => m !== this.activeModel),
    ];

    let lastError: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      try {
        await this.openSingleConnection(candidate);
        if (candidate !== this.activeModel) {
          this.options.callbacks.onErrorNotice(
            `Configured model \`${this.activeModel}\` was unavailable; switched to \`${candidate}\`.`
          );
          this.activeModel = candidate;
        }
        this.reconnectAttempts = 0;
        this.options.callbacks.onReady?.(this.activeModel);
        return;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (isAuthError(msg) || isQuotaError(msg)) {
          this.notifyFailure(msg);
          throw err;
        }
        // Only fall back to another model if this error looks model-related.
        if (!isModelUnavailableError(msg) && i === 0) {
          this.notifyFailure(msg);
          throw err;
        }
      }
    }

    const finalMsg =
      lastError instanceof Error ? lastError.message : String(lastError);
    this.notifyFailure(finalMsg);
    throw lastError instanceof Error ? lastError : new Error(finalMsg);
  }

  private async openSingleConnection(model: string): Promise<void> {
    let openedSession: Session | null = null;
    let setupErrored: Error | null = null;

    openedSession = await this.connector({
      model,
      config: this.buildConnectConfig(),
      callbacks: {
        onopen: () => {
          console.log(`[GeminiLive] WebSocket connected (${model}).`);
        },
        onmessage: (msg) => {
          this.handleServerMessage(msg);
        },
        onerror: (ev) => {
          const msg =
            (ev as { message?: string; error?: { message?: string } }).message ??
            (ev as { error?: { message?: string } }).error?.message ??
            'Gemini Live WebSocket error';
          setupErrored = new Error(msg);
          console.error('[GeminiLive] Error:', msg);
          if (isQuotaError(msg) || isAuthError(msg)) {
            this.notifyFailure(msg);
          }
        },
        onclose: (ev) => {
          const reason = ev?.reason || `code ${ev?.code ?? 'unknown'}`;
          console.warn(`[GeminiLive] Connection closed (${reason}).`);
          if (this.session === openedSession) {
            this.session = null;
          }
          if (isQuotaError(reason) || isAuthError(reason)) {
            this.notifyFailure(reason);
            return;
          }
          if (!this.closedByUser && !this.reconnecting) {
            this.scheduleReconnect(`closed (${reason})`);
          }
        },
      },
    });

    if (setupErrored) {
      throw setupErrored;
    }

    this.session = openedSession;
  }

  private handleServerMessage(msg: LiveServerMessage): void {
    if (msg.sessionResumptionUpdate) {
      const update = msg.sessionResumptionUpdate;
      if (update.resumable !== false && update.newHandle) {
        this.resumptionHandle = update.newHandle;
      }
    }

    if (msg.goAway) {
      const timeLeft = msg.goAway.timeLeft ?? 'soon';
      console.warn(`[GeminiLive] Received GoAway (timeLeft: ${timeLeft}). Proactively reconnecting...`);
      this.scheduleProactiveGoAwayReconnect();
    }

    const content = msg.serverContent;
    if (!content) return;

    if (content.interrupted) {
      this.options.callbacks.onInterrupted?.();
    }

    if (content.inputTranscription?.text) {
      this.options.callbacks.onInputTranscription?.(content.inputTranscription.text);
    }

    if (content.outputTranscription?.text) {
      this.options.callbacks.onOutputTranscription?.(content.outputTranscription.text);
    }

    if (content.modelTurn?.parts) {
      for (const part of content.modelTurn.parts) {
        const inline = part.inlineData;
        if (inline?.data && (!inline.mimeType || inline.mimeType.startsWith('audio/'))) {
          const pcmBytes = Buffer.from(inline.data, 'base64');
          if (pcmBytes.length > 0) {
            this.options.callbacks.onAudioChunk(pcmBytes);
          }
        }
      }
    }

    if (content.turnComplete) {
      this.options.callbacks.onTurnComplete?.();
    }
  }

  private scheduleProactiveGoAwayReconnect(): void {
    if (this.closedByUser || this.reconnecting || this.goAwayTimer) return;
    this.goAwayTimer = setTimeout(() => {
      this.goAwayTimer = null;
      void this.performReconnect('GoAway received');
    }, 100);
  }

  private scheduleReconnect(reason: string): void {
    if (this.closedByUser || this.reconnecting || this.reconnectTimer) return;
    this.reconnectAttempts++;
    if (this.reconnectAttempts > 5) {
      this.options.callbacks.onErrorNotice(
        `Gemini Live disconnected repeatedly (${reason}) and could not reconnect. Use \`/reset\` or \`/leave\` and \`/join\` to try again.`
      );
      return;
    }

    const delayMs = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 15_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.performReconnect(reason);
    }, delayMs);
  }

  private async performReconnect(reason: string): Promise<void> {
    if (this.closedByUser || this.reconnecting) return;
    this.reconnecting = true;
    this.options.callbacks.onReconnecting?.(reason);

    try {
      if (this.session) {
        try {
          this.session.close();
        } catch {
          // Ignore close errors on old socket.
        }
        this.session = null;
      }
      await this.connect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[GeminiLive] Reconnect failed:', msg);
      if (!isQuotaError(msg) && !isAuthError(msg)) {
        this.scheduleReconnect(msg);
      }
    } finally {
      this.reconnecting = false;
    }
  }

  private notifyFailure(rawError: string): void {
    if (isQuotaError(rawError)) {
      this.options.callbacks.onErrorNotice(
        'Gemini API quota or rate limit was reached. Please wait a bit or check your Gemini API billing/quota.'
      );
      return;
    }
    if (isAuthError(rawError)) {
      this.options.callbacks.onErrorNotice(
        'Gemini API authentication failed. Please check `GEMINI_API_KEY` in `.env`.'
      );
      return;
    }
    this.options.callbacks.onErrorNotice(
      `Gemini Live encountered an error: ${rawError}`
    );
  }

  /**
   * Sends realtime speaker attribution without interrupting active turns.
   */
  sendSpeakerHint(displayName: string): void {
    if (!this.session || this.closedByUser) return;
    try {
      this.session.sendRealtimeInput({
        text: `[Speaker: ${displayName}]`,
      });
    } catch (err) {
      console.warn('[GeminiLive] Failed to send speaker hint:', err);
    }
  }

  /**
   * Streams 16 kHz mono 16-bit PCM audio chunk to Gemini Live.
   */
  async sendAudio16kMono(pcm16k: Buffer): Promise<void> {
    if (this.closedByUser || pcm16k.length === 0) return;
    if (!this.session) {
      await this.connect();
    }
    if (!this.session) return;

    this.session.sendRealtimeInput({
      audio: {
        data: pcm16k.toString('base64'),
        mimeType: 'audio/pcm;rate=16000',
      },
    });
  }

  /**
   * Signals end of user speech so Gemini flushes buffered audio immediately.
   */
  sendAudioStreamEnd(): void {
    if (!this.session || this.closedByUser) return;
    try {
      this.session.sendRealtimeInput({ audioStreamEnd: true });
    } catch (err) {
      console.warn('[GeminiLive] Failed to send audioStreamEnd:', err);
    }
  }

  async updatePreferences(next: Partial<GeminiSessionPreferences>): Promise<void> {
    const voiceChanged =
      next.voiceName !== undefined && next.voiceName !== this.preferences.voiceName;
    this.preferences = { ...this.preferences, ...next };

    if (!this.session || this.closedByUser) return;

    // Voice changes require reconnecting with updated speechConfig; keep resumptionHandle.
    if (voiceChanged) {
      await this.performReconnect('voice updated');
      return;
    }

    try {
      this.session.sendContextUpdate({
        systemInstruction: buildSystemInstruction(this.preferences),
      });
    } catch {
      await this.performReconnect('preferences updated');
    }
  }

  async resetConversation(): Promise<void> {
    this.resumptionHandle = undefined;
    await this.performReconnect('conversation reset');
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.goAwayTimer) {
      clearTimeout(this.goAwayTimer);
      this.goAwayTimer = null;
    }
    if (this.session) {
      try {
        this.session.close();
      } catch {
        // Ignore close error.
      }
      this.session = null;
    }
  }
}
