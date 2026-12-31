import {
  Client,
  Events,
  GatewayIntentBits,
  GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';
import { loadConfig, type GeminiVoiceName } from './config.js';
import { buildSlashCommands } from './commands/definitions.js';
import type { PersonalityPresetId } from './gemini/liveClient.js';
import { DailyQuotaTracker } from './usage/quotaTracker.js';
import { GuildVoiceSession } from './voice/guildSession.js';

async function registerCommands(
  token: string,
  clientId: string,
  guildId?: string
): Promise<void> {
  const rest = new REST({ version: '10' }).setToken(token);
  const body = buildSlashCommands();

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    console.log(`[Discord] Registered ${body.length} guild slash commands for ${guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log(`[Discord] Registered ${body.length} global slash commands.`);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();

  console.log('[Startup] @discordjs/voice dependency report:\n' + generateDependencyReport());

  const quotaTracker = new DailyQuotaTracker(config.dailyLimitMinutes);
  const sessions = new Map<string, GuildVoiceSession>();

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[Discord] Logged in as ${readyClient.user.tag}.`);
    try {
      await registerCommands(
        config.discordToken,
        config.discordClientId,
        config.discordGuildId
      );
    } catch (err) {
      console.error('[Discord] Failed to register slash commands:', err);
    }
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = newState.guild.id || oldState.guild.id;
    const session = sessions.get(guildId);
    if (!session) return;
    void session.handleVoiceStateUpdate(oldState, newState);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    try {
      await handleSlashCommand(interaction, config, quotaTracker, sessions);
    } catch (err) {
      console.error(`[Command /${interaction.commandName}] Error:`, err);
      const msg = err instanceof Error ? err.message : 'Unexpected error.';
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content: `Error: ${msg}`, flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ content: `Error: ${msg}`, flags: MessageFlags.Ephemeral });
      }
    }
  });

  const shutdown = async () => {
    console.log('\n[Shutdown] Closing active voice sessions...');
    await Promise.all([...sessions.values()].map((s) => s.destroy()));
    client.destroy();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await client.login(config.discordToken);
}

async function handleSlashCommand(
  interaction: ChatInputCommandInteraction,
  config: ReturnType<typeof loadConfig>,
  quotaTracker: DailyQuotaTracker,
  sessions: Map<string, GuildVoiceSession>
): Promise<void> {
  if (!interaction.inGuild() || !interaction.guild) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guild = interaction.guild;
  const member = interaction.member as GuildMember;
  const existing = sessions.get(guild.id);

  switch (interaction.commandName) {
    case 'join': {
      const voiceChannel = member.voice?.channel;
      if (!voiceChannel) {
        await interaction.reply({
          content: 'Join a voice channel first, then run `/join`.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const me = guild.members.me;
      const perms = me ? voiceChannel.permissionsFor(me) : null;
      if (
        perms &&
        (!perms.has(PermissionFlagsBits.Connect) ||
          !perms.has(PermissionFlagsBits.Speak))
      ) {
        await interaction.reply({
          content:
            'I need **Connect** and **Speak** permissions in that voice channel to join.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (quotaTracker.isLimitReached(guild.id)) {
        await interaction.reply({
          content: `Daily server limit reached (${quotaTracker.formatSummary(guild.id)}). Try again tomorrow.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      if (existing) {
        await existing.destroy();
      }

      const session = new GuildVoiceSession(
        guild,
        voiceChannel,
        interaction.channel,
        config,
        quotaTracker,
        (id) => sessions.delete(id)
      );
      sessions.set(guild.id, session);
      await session.start();

      await interaction.editReply(
        `Joined **${voiceChannel.name}** (mode: **${session.getMode()}**, quota: ${quotaTracker.formatSummary(guild.id)}).`
      );
      return;
    }

    case 'leave': {
      if (!existing) {
        await interaction.reply({
          content: 'I am not in a voice channel right now.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await existing.destroy('Left the voice channel.');
      await interaction.reply({
        content: 'Disconnected and closed the Gemini Live session.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    case 'mode': {
      if (!existing) {
        await interaction.reply({
          content: 'Use `/join` first before changing mode.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const type = interaction.options.getString('type', true) as 'chat' | 'wake';
      existing.setMode(type, true);
      await interaction.reply(
        type === 'wake'
          ? `Mode set to **wake** (I will reply only when called by name: ${config.wakeNames.slice(0, 5).join(', ')}).`
          : 'Mode set to **chat** (I will respond to all speakers).'
      );
      return;
    }

    case 'follow': {
      if (!existing) {
        await interaction.reply({
          content: 'Use `/join` first before toggling follow.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const explicit = interaction.options.getBoolean('enabled') ?? undefined;
      const enabled = existing.toggleFollowUser(interaction.user.id, explicit);
      await interaction.reply(
        enabled
          ? `Follow mode **enabled** — I will move with <@${interaction.user.id}> when you switch voice channels.`
          : 'Follow mode **disabled**.'
      );
      return;
    }

    case 'language': {
      if (!existing) {
        await interaction.reply({
          content: 'Use `/join` first before changing language.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const custom = interaction.options.getString('custom')?.trim();
      const target = interaction.options.getString('target')?.trim();
      const chosen = custom || target || 'auto';
      await existing.setLanguage(chosen);
      await interaction.reply(
        chosen.toLowerCase() === 'auto'
          ? 'Language set to **auto** (matches each speaker, including Hinglish & Gujlish).'
          : `Language locked to **${chosen}**.`
      );
      return;
    }

    case 'voice': {
      if (!existing) {
        await interaction.reply({
          content: 'Use `/join` first before changing the voice.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const voiceName = interaction.options.getString('name', true) as GeminiVoiceName;
      await interaction.deferReply();
      await existing.setVoice(voiceName);
      await interaction.editReply(`Voice changed to **${voiceName}**.`);
      return;
    }

    case 'personality': {
      if (!existing) {
        await interaction.reply({
          content: 'Use `/join` first before changing personality.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const preset = (interaction.options.getString('preset') ?? 'friendly') as PersonalityPresetId;
      const custom = interaction.options.getString('custom')?.trim();
      await existing.setPersonality(preset, custom);
      await interaction.reply(
        custom
          ? `Personality updated to custom instruction: "${custom}"`
          : `Personality updated to **${preset}**.`
      );
      return;
    }

    case 'reset': {
      if (!existing) {
        await interaction.reply({
          content: 'No active session to reset. Use `/join` to start one.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply();
      await existing.resetConversation();
      await interaction.editReply('Conversation memory cleared and Gemini Live session restarted.');
      return;
    }
  }
}

void main().catch((err) => {
  console.error('[Fatal]', err);
  process.exit(1);
});
