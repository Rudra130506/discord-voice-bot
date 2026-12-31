import { SlashCommandBuilder } from 'discord.js';
import { SUPPORTED_VOICES } from '../config.js';

export const PERSONALITY_PRESETS = [
  { name: 'Friendly & Concise (Default)', value: 'friendly' },
  { name: 'Witty & Playful', value: 'playful' },
  { name: 'Calm Teacher', value: 'teacher' },
  { name: 'Direct & Ultra-Brief', value: 'brief' },
] as const;

export const LANGUAGE_CHOICES = [
  { name: 'Auto (Match speaker, supports Hinglish/Gujlish)', value: 'auto' },
  { name: 'English', value: 'English' },
  { name: 'Hindi', value: 'Hindi' },
  { name: 'Gujarati', value: 'Gujarati' },
] as const;

export function buildSlashCommands() {
  return [
    new SlashCommandBuilder()
      .setName('join')
      .setDescription('Join your current voice channel and start listening with Gemini Live'),

    new SlashCommandBuilder()
      .setName('leave')
      .setDescription('Leave the current voice channel and close the Gemini session'),

    new SlashCommandBuilder()
      .setName('mode')
      .setDescription('Choose whether the bot answers everything or only when called by name')
      .addStringOption((opt) =>
        opt
          .setName('type')
          .setDescription('Conversation mode')
          .setRequired(true)
          .addChoices(
            { name: 'chat (answer everything)', value: 'chat' },
            { name: 'wake (answer only when called by name)', value: 'wake' }
          )
      ),

    new SlashCommandBuilder()
      .setName('follow')
      .setDescription('Toggle following you when you move to another voice channel')
      .addBooleanOption((opt) =>
        opt
          .setName('enabled')
          .setDescription('Turn follow mode on or off (leave blank to toggle)')
          .setRequired(false)
      ),

    new SlashCommandBuilder()
      .setName('language')
      .setDescription('Set reply language (auto matches the speaker, or lock one language)')
      .addStringOption((opt) =>
        opt
          .setName('target')
          .setDescription('Language preset or "auto"')
          .setRequired(false)
          .addChoices(...LANGUAGE_CHOICES)
      )
      .addStringOption((opt) =>
        opt
          .setName('custom')
          .setDescription('Or type any custom language (e.g. Marathi, Spanish)')
          .setRequired(false)
      ),

    new SlashCommandBuilder()
      .setName('voice')
      .setDescription('Change the Gemini voice')
      .addStringOption((opt) =>
        opt
          .setName('name')
          .setDescription('Prebuilt Gemini voice')
          .setRequired(true)
          .addChoices(
            ...SUPPORTED_VOICES.map((voice) => ({ name: voice, value: voice }))
          )
      ),

    new SlashCommandBuilder()
      .setName('personality')
      .setDescription('Change how the bot behaves and speaks')
      .addStringOption((opt) =>
        opt
          .setName('preset')
          .setDescription('Built-in personality preset')
          .setRequired(false)
          .addChoices(...PERSONALITY_PRESETS)
      )
      .addStringOption((opt) =>
        opt
          .setName('custom')
          .setDescription('Custom personality instruction (overrides preset)')
          .setRequired(false)
      ),

    new SlashCommandBuilder()
      .setName('reset')
      .setDescription('Forget the current conversation and start a fresh Gemini session'),
  ].map((builder) => builder.toJSON());
}
