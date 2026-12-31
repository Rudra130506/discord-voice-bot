# AGENTS.md

Project guidelines for the Discord Gemini Live voice bot.

## Technical rules
- Input: decode Discord Opus (48 kHz) to 16-bit PCM, 16 kHz mono.
- Output: convert Gemini's 24 kHz mono PCM to 48 kHz stereo.
- Stream both ways. Don't wait for the full reply before playing it.
- Discord sends nothing during silence, so send `audioStreamEnd` (or manual activity start/end) when a user stops speaking.
- One Gemini session per server. One speaker's turn at a time, and tell the model the speaker's name.
- For long calls, use session resumption and context window compression, handle `GoAway`, and reconnect automatically.
- Ignore other bots' audio.

## Safety
- `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` and `GEMINI_API_KEY` go in `.env`. Add `.env` to `.gitignore`, provide `.env.example`, never log keys.
- On joining, post a text notice that the bot is listening and audio goes to Google. Never save audio.
- If the API fails or quota runs out, tell users instead of going silent.
