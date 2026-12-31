# Discord Gemini Live Voice Bot

A real-time Discord voice assistant powered by the **Google Gemini Live API** (`@google/genai`), **discord.js v14**, and **@discordjs/voice** with **DAVE E2EE** (`@snazzah/davey`).

Sit in a voice channel with friends and talk naturally—the bot streams voice both ways in real time, replies in the language you just spoke (English, Hindi, Gujarati, Hinglish, etc.), stops immediately when interrupted, and supports Google Search grounding for live info.

---

## Features
- **`/join` & `/leave`**: Joins your voice channel, posts a privacy notice that audio streams to Google and is never saved, and plays a quick chime.
- **Real-time voice conversation**: Streams 16 kHz mono PCM to Gemini Live and streams 48 kHz stereo PCM back without waiting for the full reply.
- **Multilingual + Code-Mixed Speech**: Replies in the language you speak (English, Hindi, Gujarati, Hinglish, etc.) and switches automatically—or lock one with `/language`.
- **Smart Barge-In & Cough Filter**: Ignores short coughs/clicks, and stops speaking immediately if someone talks over it.
- **`/mode chat` vs `/mode wake`**: Answer everything (`chat`) or only when called by name (`wake`). Automatically defaults to `wake` when 2+ people are in the voice channel. Supports custom spellings in `.env` (including Hindi Devanagari and Gujarati script).
- **`/follow`**: Automatically moves with you when you switch voice channels.
- **`/voice` & `/personality`**: Switch between Gemini voices (`Aoede`, `Charon`, `Fenrir`, `Kore`, `Puck`, `Zephyr`) and built-in or custom personalities.
- **`/reset`**: Clears conversation history and restarts the Gemini session.
- **Google Search Grounding**: Answers current questions (news, weather, live scores).
- **Long-Call Resilience**: Uses Gemini Live `sessionResumption`, `contextWindowCompression`, and `GoAway` auto-reconnection.
- **Cost & Privacy Guardrails**: Auto-leaves after 5 minutes alone, enforces a configurable daily minute limit per server, ignores other bots, and never saves audio.

---

## 1. Create the Discord Bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Give it a name (for example, `Gemini Voice`) and click **Create**.
3. Open **General Information** and copy the **Application ID** — this is your `DISCORD_CLIENT_ID`.
4. Open **Bot** in the left sidebar:
   - Click **Reset Token** and copy the token — this is your `DISCORD_TOKEN` (keep it secret!).
   - Under **Privileged Gateway Intents**, this bot only needs **non-privileged** intents (`Guilds` and `GuildVoiceStates`) by default, so you do not need to enable privileged intents.

### Bot Permissions & Invite Link
1. In the left sidebar, open **OAuth2 → URL Generator**.
2. Under **Scopes**, check:
   - `bot`
   - `applications.commands`
3. Under **Bot Permissions**, check:
   - `View Channels`
   - `Send Messages`
   - `Connect`
   - `Speak`
   - `Use Voice Activity`
4. Copy the generated URL at the bottom, open it in your browser, select your Discord server, and authorize the bot.

---

## 2. Get Your Gemini API Key

1. Open [Google AI Studio](https://aistudio.google.com/apikey) and sign in with your Google account.
2. Click **Create API key**, choose or create a Google Cloud project, and copy the key — this is your `GEMINI_API_KEY`.
3. Never share or commit this key. Keep it only in `.env` (which is listed in `.gitignore`).

---

## 3. Configure and Run Locally

### Requirements
- **Node.js 22.12 or newer** (check with `node --version`)
- **npm** (included with Node.js)

### Setup
```bash
# 1. Install dependencies
npm install

# 2. Verify native Opus and DAVE encryption bindings
npm run check:deps

# 3. Create your .env file
cp .env.example .env
```

Edit `.env` and fill in your credentials:
```env
DISCORD_TOKEN=your_discord_bot_token_here
DISCORD_CLIENT_ID=your_discord_application_client_id_here
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_LIVE_MODEL=gemini-live-1
WAKE_NAMES=gemini,जेमिनी,जैमिनी,જેમિની,બોટ,बॉट,hey bot,assistant
DAILY_LIMIT_MINUTES=60
```

> **Tip:** During testing, set `DISCORD_GUILD_ID=your_server_id` in `.env` so slash commands register instantly in your server instead of waiting up to 1 hour for global Discord command propagation.

### Build, Test, and Start
```bash
# Run automated unit & pipeline tests
npm test

# Build TypeScript and start the bot
npm run build
npm start
```

Or run in development watch mode:
```bash
npm run dev
```

---

## 4. Testing in Order

1. Join a Discord voice channel and run `/join`. You should see the Google audio privacy notice in text chat and hear a short 3-note chime.
2. Speak for ~1 second; check the terminal logs to verify your display name and speech duration are logged (while short coughs/taps are ignored).
3. Ask a question in English, Hindi, or Gujarati—and try interrupting the bot mid-sentence.
4. Invite a second person into the voice channel (it will default to `wake` mode) and test calling it by name, switching to `/mode chat`, `/follow`, `/language`, `/voice`, `/personality`, and `/reset`.

---

## 5. Hosting 24/7

Because Discord voice bots maintain persistent WebSocket and UDP connections, **use an always-on host** (not serverless functions).

### Option A: Small Linux VPS (Ubuntu/Debian) + PM2
1. Provision a small VPS (e.g., Hetzner, DigitalOcean, AWS Lightsail, or Oracle Cloud Free Tier).
2. Install Node.js 22+:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs build-essential python3
   ```
3. Clone your repo, create `.env`, install dependencies, and build:
   ```bash
   npm ci
   npm run build
   ```
4. Run 24/7 with **PM2**:
   ```bash
   sudo npm install -g pm2
   pm2 start dist/index.js --name gemini-voice-bot
   pm2 save
   pm2 startup
   ```
   View logs anytime with `pm2 logs gemini-voice-bot`.

### Option B: Managed Container Platforms (Railway / Fly.io / Render)
1. Deploy as a **Background Worker** (no HTTP port required) with Node 22+.
2. Set `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `GEMINI_API_KEY`, `GEMINI_LIVE_MODEL`, and `WAKE_NAMES` in the host's environment variables dashboard (do not upload `.env`).
3. Set Build Command: `npm ci && npm run build`
4. Set Start Command: `npm start`
