import assert from 'node:assert/strict';
import test from 'node:test';
import { SpeakerSpeechGate } from '../audio/speechGate.js';

function makeFrame(amplitude: number): Buffer {
  const buf = Buffer.alloc(640); // 20 ms at 16 kHz mono 16-bit
  for (let i = 0; i < 320; i++) {
    buf.writeInt16LE(amplitude, i * 2);
  }
  return buf;
}

test('SpeakerSpeechGate ignores short coughs/noises under minSpeechMs', () => {
  let confirmed = 0;
  let ignored = 0;
  let fakeNow = 1000;

  const gate = new SpeakerSpeechGate('u1', 'Alice', {
    minSpeechMs: 280,
    rmsThreshold: 350,
    silenceEndMs: 700,
    nowMs: () => fakeNow,
    onSpeechConfirmed: () => {
      confirmed++;
    },
    onSpeechChunk: () => {},
    onSpeechEnded: () => {},
    onNoiseIgnored: () => {
      ignored++;
    },
  });

  // 5 voiced frames = 100 ms cough
  for (let i = 0; i < 5; i++) {
    fakeNow += 20;
    gate.pushPcm16k(makeFrame(2000));
  }
  gate.finish();

  assert.equal(confirmed, 0);
  assert.equal(ignored, 1);
});

test('SpeakerSpeechGate confirms sustained speech and reports duration', () => {
  let confirmed = 0;
  let bufferedCount = 0;
  let streamedCount = 0;
  let endedDuration = 0;
  let fakeNow = 5000;

  const gate = new SpeakerSpeechGate('u2', 'Bob', {
    minSpeechMs: 280,
    rmsThreshold: 350,
    silenceEndMs: 700,
    nowMs: () => fakeNow,
    onSpeechConfirmed: (_id, _name, buffered) => {
      confirmed++;
      bufferedCount = buffered.length;
    },
    onSpeechChunk: () => {
      streamedCount++;
    },
    onSpeechEnded: (_id, _name, durationMs) => {
      endedDuration = durationMs;
    },
  });

  // 20 voiced frames = 400 ms speech
  for (let i = 0; i < 20; i++) {
    fakeNow += 20;
    gate.pushPcm16k(makeFrame(1800));
  }
  gate.finish();

  assert.equal(confirmed, 1);
  assert.equal(bufferedCount, 14); // 14 * 20ms = 280ms
  assert.equal(streamedCount, 6);
  assert.equal(endedDuration, 400);
});
