import {
  AudioPlayer,
  AudioPlayerStatus,
  EndBehaviorType,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnection,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import type { Guild, TextBasedChannel, VoiceBasedChannel, VoiceState } from 'discord.js';
import { PassThrough } from 'node:stream';
import type { AppConfig, GeminiVoiceName } from '../config.js';
import {
  Pcm24kMonoTo48kStereoConverter,
  bufferToPcmReadable,
  createOpusDecoder,
  createTestTonePcm48kStereo,
  downsample48kStereoTo16kMono,
} from '../audio/pcm.js';
import { SpeakerSpeechGate } from '../audio/speechGate.js';
import {
  GeminiLiveClient,
  type GeminiSessionPreferences,
  type PersonalityPresetId,
} from '../gemini/liveClient.js';
import type { DailyQuotaTracker } from '../usage/quotaTracker.js';
import { TurnCoordinator, type BotMode } from './turnCoordinator.js';
import { WakeWordDetector } from './wakeDetector.js';

const ALONE_TIMEOUT_MS = 5 * 60_000;
const QUOTA_TICK_MS = 15_000;

export function countHumanMembers(channel: VoiceBasedChannel): number {
  let count = 0;
  for (const member of channel.members.values()) {
    if (!member.user.bot) count++;
  }
  return count;
}

export class GuildVoiceSession {
  readonly guildId: string;
  private connection: VoiceConnection;
  private readonly player: AudioPlayer;
  private readonly pcmUpsampler = new Pcm24kMonoTo48kStereoConverter();
  private readonly gemini: GeminiLiveClient;
  private readonly coordinator: TurnCoordinator;
  private readonly activeStreams = new Set<string>();
  private readonly speechGates = new Map<string, SpeakerSpeechGate>();

  private currentChannel: VoiceBasedChannel;
  private textChannel: TextBasedChannel | null;
  private followUserId: string | null = null;
  private modePinnedByUser = false;
  private preferences: GeminiSessionPreferences;
  private outputStream: PassThrough | null = null;
  private aloneTimer: NodeJS.Timeout | null = null;
  private quotaTimer: NodeJS.Timeout | null = null;
  private lastQuotaTickAt = Date.now();
  private destroyed = false;
  private lastErrorNoticeAt = 0;

  constructor(
    private readonly guild: Guild,
    initialVoiceChannel: VoiceBasedChannel,
    textChannel: TextBasedChannel | null,
    private readonly config: AppConfig,
    private readonly quotaTracker: DailyQuotaTracker,
    private readonly onSessionClosed: (guildId: string) => void
  ) {
    this.guildId = guild.id;
    this.currentChannel = initialVoiceChannel;
    this.textChannel = textChannel;

    const humansCount = countHumanMembers(initialVoiceChannel);
    const initialMode: BotMode = humansCount >= 2 ? 'wake' : 'chat';

    this.preferences = {
      voiceName: config.defaultVoice,
      language: 'auto',
      personalityPreset: 'friendly',
    };

    this.player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    this.player.on('error', (err) => {
      console.error(`[Guild ${this.guildId}] AudioPlayer error:`, err.message);
    });

    this.player.on(AudioPlayerStatus.Idle, () => {
      this.coordinator.setBotSpeaking(false);
    });

    this.coordinator = new TurnCoordinator(
      initialMode,
      new WakeWordDetector(config.wakeNames),
      {
        onBargeIn: () => this.stopBotPlayback(),
        onAttributeSpeaker: (displayName) => this.gemini.sendSpeakerHint(displayName),
        onForwardInputAudio: (pcm16k) => {
          void this.gemini.sendAudio16kMono(pcm16k).catch((err) => {
            console.error(`[Guild ${this.guildId}] Failed to stream audio:`, err);
          });
        },
        onEndInputStream: () => this.gemini.sendAudioStreamEnd(),
        onEmitOutputAudio: (pcm48k) => this.enqueuePlaybackChunk(pcm48k),
        onOutputTurnFinished: () => this.finishPlaybackStream(),
      }
    );

    this.gemini = new GeminiLiveClient({
      apiKey: config.geminiApiKey,
      model: config.geminiLiveModel,
      preferences: this.preferences,
      callbacks: {
        onReady: (model) => {
          console.log(`[Guild ${this.guildId}] Gemini Live ready (${model}).`);
        },
        onAudioChunk: (pcm24kMono) => {
          const pcm48kStereo = this.pcmUpsampler.convert(pcm24kMono);
          this.coordinator.handleOutputAudio48k(pcm48kStereo);
        },
        onInputTranscription: (text) => {
          this.coordinator.handleInputTranscription(text);
        },
        onInterrupted: () => {
          this.coordinator.handleServerInterrupted();
        },
        onTurnComplete: () => {
          this.pcmUpsampler.reset();
          this.coordinator.handleOutputTurnComplete();
        },
        onReconnecting: (reason) => {
          console.log(`[Guild ${this.guildId}] Reconnecting Gemini Live (${reason})...`);
        },
        onErrorNotice: (msg) => {
          void this.postTextNotice(msg, true);
        },
      },
    });

    this.connection = this.createVoiceConnection(initialVoiceChannel);
  }

  private createVoiceConnection(channel: VoiceBasedChannel): VoiceConnection {
    const conn = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    conn.subscribe(this.player);

    conn.on(VoiceConnectionStatus.Disconnected, async () => {
      if (this.destroyed) return;
      try {
        await Promise.race([
          entersState(conn, VoiceConnectionStatus.Signalling, 5_000),
          entersState(conn, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        console.warn(`[Guild ${this.guildId}] Voice connection lost; cleaning up.`);
        await this.destroy('Disconnected from voice channel.');
      }
    });

    conn.on('error', (err) => {
      console.error(`[Guild ${this.guildId}] VoiceConnection error:`, err.message);
    });

    return conn;
  }

  async start(): Promise<void> {
    await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
    this.setupReceiver(this.connection);

    // Play Step 1 test chime immediately while Gemini Live connects in parallel.
    this.playTestChime();

    await this.postTextNotice(
      [
        `Joined **${this.currentChannel.name}** and listening.`,
        `Notice: Voice audio from this channel is streamed in real time to **Google Gemini Live API** and is **never saved**.`,
        `Mode: **${this.coordinator.getMode()}**${this.coordinator.getMode() === 'wake' ? ` (say one of: ${this.config.wakeNames.slice(0, 4).join(', ')})` : ''}.`,
      ].join('\n')
    );

    try {
      await this.gemini.connect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.postTextNotice(`Failed to connect to Gemini Live: ${msg}`, true);
    }

    this.startQuotaTracking();
    this.evaluateAloneTimer();
  }

  playTestChime(): void {
    const tonePcm = createTestTonePcm48kStereo();
    const resource = createAudioResource(bufferToPcmReadable(tonePcm), {
      inputType: StreamType.Raw,
    });
    this.player.play(resource);
  }

  private setupReceiver(conn: VoiceConnection): void {
    const receiver = conn.receiver;
    receiver.speaking.on('start', (userId) => {
      if (this.destroyed) return;
      if (this.activeStreams.has(userId)) return;

      const member =
        this.currentChannel.members.get(userId) ??
        this.guild.members.cache.get(userId);
      if (member?.user.bot) {
        return; // Ignore other bots' audio.
      }

      const displayName = member?.displayName ?? `User-${userId.slice(-4)}`;
      this.activeStreams.add(userId);

      const opusStream = receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: this.config.silenceEndMs,
        },
      });

      const decoder = createOpusDecoder(48000, 2);
      const gate = new SpeakerSpeechGate(userId, displayName, {
        minSpeechMs: this.config.minSpeechMs,
        rmsThreshold: this.config.speechRmsThreshold,
        silenceEndMs: this.config.silenceEndMs,
        onSpeechConfirmed: (id, name, bufferedPcm16k) => {
          const accepted = this.coordinator.handleSpeechConfirmed(
            id,
            name,
            bufferedPcm16k
          );
          if (!accepted) {
            console.log(
              `[Guild ${this.guildId}] Ignored overlapping speech from ${name} (${id}); another speaker has the turn.`
            );
          }
        },
        onSpeechChunk: (id, pcm16k) => {
          this.coordinator.handleSpeechChunk(id, pcm16k);
        },
        onSpeechEnded: (id, name, durationMs) => {
          console.log(
            `[Guild ${this.guildId}] Speaker ${name} (${id}) spoke for ${(durationMs / 1000).toFixed(2)}s.`
          );
          this.coordinator.handleSpeechEnded(id);
        },
        onNoiseIgnored: (id, name, durationMs, maxRms) => {
          console.log(
            `[Guild ${this.guildId}] Ignored short noise/cough from ${name} (${id}) (${durationMs}ms, rms=${maxRms}).`
          );
        },
      });

      this.speechGates.set(userId, gate);

      opusStream.on('data', (opusPacket: Buffer) => {
        if (this.destroyed) return;
        try {
          const pcm48kStereo = decoder.decode(opusPacket);
          const pcm16kMono = downsample48kStereoTo16kMono(pcm48kStereo);
          gate.pushPcm16k(pcm16kMono);
        } catch (err) {
          // Malformed or DAVE-transition Opus packet; ignore safely without crashing.
          console.debug(`[Guild ${this.guildId}] Opus decode warning:`, err);
        }
      });

      const cleanup = () => {
        this.activeStreams.delete(userId);
        this.speechGates.delete(userId);
        gate.finish();
      };

      opusStream.once('end', cleanup);
      opusStream.once('close', cleanup);
      opusStream.once('error', (err) => {
        console.warn(`[Guild ${this.guildId}] Receive stream error (${userId}):`, err.message);
        cleanup();
      });
    });
  }

  private enqueuePlaybackChunk(pcm48kStereo: Buffer): void {
    if (this.destroyed || pcm48kStereo.length === 0) return;

    if (!this.outputStream || this.outputStream.destroyed) {
      this.outputStream = new PassThrough();
      const resource = createAudioResource(this.outputStream, {
        inputType: StreamType.Raw,
      });
      this.player.play(resource);
    }

    this.outputStream.write(pcm48kStereo);
  }

  private finishPlaybackStream(): void {
    if (this.outputStream && !this.outputStream.destroyed) {
      this.outputStream.end();
    }
    this.outputStream = null;
  }

  private stopBotPlayback(): void {
    this.pcmUpsampler.reset();
    if (this.outputStream && !this.outputStream.destroyed) {
      this.outputStream.destroy();
    }
    this.outputStream = null;
    this.player.stop(true);
  }

  getMode(): BotMode {
    return this.coordinator.getMode();
  }

  setMode(mode: BotMode, pinnedByUser = true): void {
    if (pinnedByUser) this.modePinnedByUser = true;
    this.coordinator.setMode(mode);
  }

  getChannelId(): string {
    return this.currentChannel.id;
  }

  getFollowUserId(): string | null {
    return this.followUserId;
  }

  toggleFollowUser(userId: string, explicit?: boolean): boolean {
    if (explicit === true) {
      this.followUserId = userId;
      return true;
    }
    if (explicit === false) {
      if (this.followUserId === userId) this.followUserId = null;
      return false;
    }
    this.followUserId = this.followUserId === userId ? null : userId;
    return this.followUserId !== null;
  }

  async setLanguage(language: string): Promise<void> {
    this.preferences.language = language;
    await this.gemini.updatePreferences({ language });
  }

  async setVoice(voiceName: GeminiVoiceName): Promise<void> {
    this.preferences.voiceName = voiceName;
    await this.gemini.updatePreferences({ voiceName });
  }

  async setPersonality(
    personalityPreset: PersonalityPresetId,
    customPersonality?: string
  ): Promise<void> {
    this.preferences.personalityPreset = personalityPreset;
    this.preferences.customPersonality = customPersonality;
    await this.gemini.updatePreferences({
      personalityPreset,
      customPersonality,
    });
  }

  async resetConversation(): Promise<void> {
    this.stopBotPlayback();
    this.coordinator.resetTurnState();
    await this.gemini.resetConversation();
  }

  async handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    if (this.destroyed) return;

    // Follow user if enabled and they switched to a different voice channel in this guild.
    if (
      this.followUserId &&
      newState.id === this.followUserId &&
      newState.channel &&
      newState.channelId !== this.currentChannel.id &&
      oldState.channelId === this.currentChannel.id
    ) {
      await this.moveToChannel(newState.channel);
    }

    // Re-evaluate channel population (for default wake mode and 5-minute alone timer).
    const freshChannel = this.guild.channels.cache.get(this.currentChannel.id);
    if (freshChannel && freshChannel.isVoiceBased()) {
      this.currentChannel = freshChannel;
    }

    const humans = countHumanMembers(this.currentChannel);
    if (!this.modePinnedByUser) {
      const targetMode: BotMode = humans >= 2 ? 'wake' : 'chat';
      if (targetMode !== this.coordinator.getMode()) {
        this.coordinator.setMode(targetMode);
        await this.postTextNotice(
          `Switched mode to **${targetMode}** (${humans} ${humans === 1 ? 'person' : 'people'} in voice channel). Use \`/mode\` to override.`
        );
      }
    }

    this.evaluateAloneTimer();
  }

  private async moveToChannel(targetChannel: VoiceBasedChannel): Promise<void> {
    if (this.destroyed) return;
    this.currentChannel = targetChannel;
    // joinVoiceChannel reuses the existing guild VoiceConnection and moves it to targetChannel.
    joinVoiceChannel({
      channelId: targetChannel.id,
      guildId: targetChannel.guild.id,
      adapterCreator: targetChannel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 15_000);
      await this.postTextNotice(`Followed to **${targetChannel.name}**.`);
    } catch (err) {
      console.error(`[Guild ${this.guildId}] Failed to follow to channel:`, err);
    }
  }

  private evaluateAloneTimer(): void {
    const humans = countHumanMembers(this.currentChannel);
    if (humans === 0) {
      if (!this.aloneTimer) {
        this.aloneTimer = setTimeout(() => {
          void this.destroy('Left voice channel after 5 minutes alone.');
        }, ALONE_TIMEOUT_MS);
      }
    } else if (this.aloneTimer) {
      clearTimeout(this.aloneTimer);
      this.aloneTimer = null;
    }
  }

  private startQuotaTracking(): void {
    if (!this.quotaTracker.isEnabled()) return;
    this.lastQuotaTickAt = Date.now();
    this.quotaTimer = setInterval(() => {
      if (this.destroyed) return;
      const now = Date.now();
      const elapsed = now - this.lastQuotaTickAt;
      this.lastQuotaTickAt = now;
      this.quotaTracker.recordUsageMs(this.guildId, elapsed);

      if (this.quotaTracker.isLimitReached(this.guildId)) {
        void this.destroy(
          `Daily server voice limit reached (${this.quotaTracker.formatSummary(this.guildId)}). Leaving voice channel.`
        );
      }
    }, QUOTA_TICK_MS);
  }

  private async postTextNotice(message: string, throttleErrors = false): Promise<void> {
    if (throttleErrors) {
      const now = Date.now();
      if (now - this.lastErrorNoticeAt < 10_000) return;
      this.lastErrorNoticeAt = now;
    }
    const channel = this.textChannel;
    if (!channel || !('send' in channel)) return;
    try {
      await channel.send(message);
    } catch (err) {
      console.warn(`[Guild ${this.guildId}] Failed to send text notice:`, err);
    }
  }

  async destroy(reason?: string): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.aloneTimer) {
      clearTimeout(this.aloneTimer);
      this.aloneTimer = null;
    }
    if (this.quotaTimer) {
      clearInterval(this.quotaTimer);
      this.quotaTimer = null;
    }

    for (const gate of this.speechGates.values()) {
      gate.finish();
    }
    this.speechGates.clear();
    this.activeStreams.clear();

    this.stopBotPlayback();
    this.gemini.close();

    try {
      this.connection.destroy();
    } catch {
      // Ignore if already destroyed.
    }

    if (reason) {
      await this.postTextNotice(reason);
    }

    this.onSessionClosed(this.guildId);
  }
}
