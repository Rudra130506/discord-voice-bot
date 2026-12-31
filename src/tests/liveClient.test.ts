import assert from 'node:assert/strict';
import test from 'node:test';
import type { LiveConnectParameters, Session } from '@google/genai';
import { GeminiLiveClient } from '../gemini/liveClient.js';

function createMockSession(
  sentRealtime: unknown[],
  closedFlag: { closed: boolean }
): Session {
  return {
    sendRealtimeInput(params: unknown) {
      sentRealtime.push(params);
    },
    sendClientContent() {},
    sendToolResponse() {},
    sendContextUpdate() {},
    close() {
      closedFlag.closed = true;
    },
  } as unknown as Session;
}

test('GeminiLiveClient configures resumption, compression, search, and handles GoAway', async () => {
  const connectCalls: LiveConnectParameters[] = [];
  const sentRealtime: unknown[] = [];
  const receivedAudio: Buffer[] = [];
  const notices: string[] = [];

  const client = new GeminiLiveClient({
    apiKey: 'test-key',
    model: 'gemini-live-1',
    preferences: {
      voiceName: 'Kore',
      language: 'auto',
      personalityPreset: 'friendly',
    },
    callbacks: {
      onAudioChunk: (chunk) => receivedAudio.push(chunk),
      onErrorNotice: (msg) => notices.push(msg),
    },
    connector: async (params) => {
      connectCalls.push(params);
      const closed = { closed: false };
      return createMockSession(sentRealtime, closed);
    },
  });

  await client.connect();
  assert.equal(connectCalls.length, 1);
  assert.equal(connectCalls[0].model, 'gemini-live-1');
  assert.ok(connectCalls[0].config?.contextWindowCompression?.slidingWindow);
  assert.ok(connectCalls[0].config?.tools);
  assert.ok(connectCalls[0].config?.inputAudioTranscription);

  // Send speaker hint, audio chunk, and audioStreamEnd
  client.sendSpeakerHint('Alice');
  await client.sendAudio16kMono(Buffer.from([1, 2, 3, 4]));
  client.sendAudioStreamEnd();

  assert.equal(sentRealtime.length, 3);
  assert.deepEqual(sentRealtime[0], { text: '[Speaker: Alice]' });
  assert.deepEqual(sentRealtime[2], { audioStreamEnd: true });

  // Simulate sessionResumptionUpdate + audio + GoAway
  const cbs = connectCalls[0].callbacks;
  cbs.onmessage({
    sessionResumptionUpdate: { newHandle: 'resume-token-123', resumable: true },
  } as never);
  cbs.onmessage({
    serverContent: {
      modelTurn: {
        parts: [
          {
            inlineData: {
              mimeType: 'audio/pcm;rate=24000',
              data: Buffer.from([9, 8, 7, 6]).toString('base64'),
            },
          },
        ],
      },
    },
  } as never);
  assert.equal(receivedAudio.length, 1);
  assert.deepEqual(receivedAudio[0], Buffer.from([9, 8, 7, 6]));

  cbs.onmessage({ goAway: { timeLeft: '5s' } } as never);
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(connectCalls.length, 2);
  assert.equal(connectCalls[1].config?.sessionResumption?.handle, 'resume-token-123');
  assert.equal(notices.length, 0);

  client.close();
});

test('GeminiLiveClient falls back when primary model is 404 and surfaces quota errors', async () => {
  const notices: string[] = [];
  let attempts = 0;

  const client = new GeminiLiveClient({
    apiKey: 'test-key',
    model: 'gemini-nonexistent-model',
    preferences: {
      voiceName: 'Puck',
      language: 'Gujarati',
      personalityPreset: 'brief',
    },
    callbacks: {
      onAudioChunk: () => {},
      onErrorNotice: (msg) => notices.push(msg),
    },
    connector: async (params) => {
      attempts++;
      if (attempts === 1) {
        throw new Error(`404 Model ${params.model} not found`);
      }
      return createMockSession([], { closed: false });
    },
  });

  await client.connect();
  assert.equal(attempts, 2);
  assert.equal(client.getModel(), 'gemini-live-1');
  assert.ok(notices.some((n) => n.includes('switched to `gemini-live-1`')));
  client.close();

  // Quota error test
  const quotaNotices: string[] = [];
  const quotaClient = new GeminiLiveClient({
    apiKey: 'test-key',
    model: 'gemini-live-1',
    preferences: {
      voiceName: 'Kore',
      language: 'auto',
      personalityPreset: 'friendly',
    },
    callbacks: {
      onAudioChunk: () => {},
      onErrorNotice: (msg) => quotaNotices.push(msg),
    },
    connector: async () => {
      throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded');
    },
  });

  await assert.rejects(() => quotaClient.connect());
  assert.ok(quotaNotices.some((n) => n.toLowerCase().includes('quota')));
});
