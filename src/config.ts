import 'dotenv/config';

export const SUPPORTED_VOICES = [
  'Aoede',
  'Charon',
  'Fenrir',
  'Kore',
  'Puck',
  'Zephyr',
] as const;

export type GeminiVoiceName = (typeof SUPPORTED_VOICES)[number];

export interface AppConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId?: string;
  geminiApiKey: string;
  geminiLiveModel: string;
  wakeNames: string[];
  defaultVoice: GeminiVoiceName;
  dailyLimitMinutes: number;
  minSpeechMs: number;
  speechRmsThreshold: number;
  silenceEndMs: number;
}

const DEFAULT_WAKE_NAMES = [
  'gemini',
  'जेमिनी',
  'जैमिनी',
  'જેમિની',
  'બોટ',
  'बॉट',
  'hey bot',
  'assistant',
];

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function parseWakeNames(raw: string | undefined): string[] {
  if (!raw || raw.trim() === '') {
    return [...DEFAULT_WAKE_NAMES];
  }
  const names = raw
    .split(',')
    .map((entry) => entry.trim().normalize('NFKC'))
    .filter((entry) => entry.length > 0);
  return names.length > 0 ? names : [...DEFAULT_WAKE_NAMES];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const discordToken = env.DISCORD_TOKEN?.trim() ?? '';
  const discordClientId = env.DISCORD_CLIENT_ID?.trim() ?? '';
  const geminiApiKey = env.GEMINI_API_KEY?.trim() ?? '';

  const missing: string[] = [];
  if (!discordToken) missing.push('DISCORD_TOKEN');
  if (!discordClientId) missing.push('DISCORD_CLIENT_ID');
  if (!geminiApiKey) missing.push('GEMINI_API_KEY');

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and fill them in.`
    );
  }

  const rawVoice = env.DEFAULT_VOICE?.trim();
  const defaultVoice = SUPPORTED_VOICES.includes(rawVoice as GeminiVoiceName)
    ? (rawVoice as GeminiVoiceName)
    : 'Kore';

  return {
    discordToken,
    discordClientId,
    discordGuildId: env.DISCORD_GUILD_ID?.trim() || undefined,
    geminiApiKey,
    geminiLiveModel: env.GEMINI_LIVE_MODEL?.trim() || 'gemini-live-1',
    wakeNames: parseWakeNames(env.WAKE_NAMES),
    defaultVoice,
    dailyLimitMinutes: parsePositiveInt(env.DAILY_LIMIT_MINUTES, 60),
    minSpeechMs: parsePositiveInt(env.MIN_SPEECH_MS, 280),
    speechRmsThreshold: parsePositiveInt(env.SPEECH_RMS_THRESHOLD, 350),
    silenceEndMs: parsePositiveInt(env.SILENCE_END_MS, 700),
  };
}
