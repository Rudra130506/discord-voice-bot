import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig, parseWakeNames } from '../config.js';
import { DailyQuotaTracker } from '../usage/quotaTracker.js';

test('loadConfig validates required env vars and defaults', () => {
  assert.throws(() => loadConfig({}), /DISCORD_TOKEN, DISCORD_CLIENT_ID, GEMINI_API_KEY/);

  const cfg = loadConfig({
    DISCORD_TOKEN: 'tok',
    DISCORD_CLIENT_ID: 'cid',
    GEMINI_API_KEY: 'gkey',
  });
  assert.equal(cfg.geminiLiveModel, 'gemini-live-1');
  assert.equal(cfg.defaultVoice, 'Kore');
  assert.equal(cfg.dailyLimitMinutes, 60);
  assert.ok(cfg.wakeNames.includes('जेमिनी'));
  assert.ok(cfg.wakeNames.includes('જેમિની'));

  assert.deepEqual(parseWakeNames('Bob, बॉट, બોટ'), ['Bob', 'बॉट', 'બોટ']);
});

test('DailyQuotaTracker enforces per-server minute limits and rolls over daily', () => {
  let day = '2026-12-31T10:00:00.000Z';
  const tracker = new DailyQuotaTracker(2, null, () => new Date(day));

  assert.equal(tracker.isLimitReached('guild-1'), false);
  tracker.recordUsageMs('guild-1', 60_000);
  assert.equal(tracker.isLimitReached('guild-1'), false);
  tracker.recordUsageMs('guild-1', 60_000);
  assert.equal(tracker.isLimitReached('guild-1'), true);
  assert.equal(tracker.isLimitReached('guild-2'), false);

  // Next calendar day resets usage automatically
  day = '2027-01-01T00:01:00.000Z';
  assert.equal(tracker.isLimitReached('guild-1'), false);
});
