import assert from 'node:assert/strict';
import test from 'node:test';
import { TurnCoordinator } from '../voice/turnCoordinator.js';
import { WakeWordDetector } from '../voice/wakeDetector.js';

test('WakeWordDetector matches English, Hindi Devanagari, and Gujarati spellings', () => {
  const detector = new WakeWordDetector(['gemini', 'जेमिनी', 'જેમિની', 'hey bot']);

  assert.equal(detector.matches('Hey Gemini, what is the score?'), true);
  assert.equal(detector.matches('अरे जेमिनी आज मौसम कैसा है?'), true);
  assert.equal(detector.matches('હે જેમિની, કેમ છો?'), true);
  assert.equal(detector.matches('Hey bot tell me a joke'), true);
  assert.equal(detector.matches('I am talking to my friend Rahul'), false);
});

test('TurnCoordinator enforces one speaker at a time and barge-in', () => {
  const attributed: string[] = [];
  const forwarded: Buffer[] = [];
  let bargeIns = 0;
  let streamEnds = 0;

  const coord = new TurnCoordinator(
    'chat',
    new WakeWordDetector(['gemini']),
    {
      onBargeIn: () => bargeIns++,
      onAttributeSpeaker: (name) => attributed.push(name),
      onForwardInputAudio: (chunk) => forwarded.push(chunk),
      onEndInputStream: () => streamEnds++,
      onEmitOutputAudio: () => {},
      onOutputTurnFinished: () => {},
    }
  );

  // Bot is currently speaking
  coord.setBotSpeaking(true);

  // Alice speaks -> triggers barge-in and speaker attribution
  const aliceAccepted = coord.handleSpeechConfirmed('u1', 'Alice', [Buffer.from([1, 2])]);
  assert.equal(aliceAccepted, true);
  assert.equal(bargeIns, 1);
  assert.deepEqual(attributed, ['Alice']);

  // Bob tries to overlap while Alice holds the turn -> ignored
  const bobAccepted = coord.handleSpeechConfirmed('u2', 'Bob', [Buffer.from([3, 4])]);
  assert.equal(bobAccepted, false);
  assert.equal(forwarded.length, 1);

  // Alice finishes, then Bob takes a turn
  assert.equal(coord.handleSpeechEnded('u1'), true);
  assert.equal(streamEnds, 1);

  const bobLater = coord.handleSpeechConfirmed('u2', 'Bob', [Buffer.from([5, 6])]);
  assert.equal(bobLater, true);
  assert.deepEqual(attributed, ['Alice', 'Bob']);
});

test('TurnCoordinator in wake mode suppresses output unless wake word matches', () => {
  const emitted: Buffer[] = [];
  let finished = 0;

  const coord = new TurnCoordinator(
    'wake',
    new WakeWordDetector(['gemini', 'जेमिनी', 'જેમિની']),
    {
      onBargeIn: () => {},
      onAttributeSpeaker: () => {},
      onForwardInputAudio: () => {},
      onEndInputStream: () => {},
      onEmitOutputAudio: (chunk) => emitted.push(chunk),
      onOutputTurnFinished: () => finished++,
    }
  );

  // Turn 1: No wake word -> output dropped silently
  coord.handleSpeechConfirmed('u1', 'Alice', [Buffer.from([1, 2])]);
  coord.handleSpeechEnded('u1');
  coord.handleInputTranscription('Just chatting with friends');
  coord.handleOutputAudio48k(Buffer.from([10, 20]));
  coord.handleOutputTurnComplete();
  assert.equal(emitted.length, 0);
  assert.equal(finished, 0);

  // Turn 2: Gujarati wake word split across chunks -> flushes buffered audio and streams rest
  coord.handleSpeechConfirmed('u1', 'Alice', [Buffer.from([1, 2])]);
  coord.handleSpeechEnded('u1');
  coord.handleOutputAudio48k(Buffer.from([30, 40]));
  assert.equal(emitted.length, 0); // Still waiting for wake word
  coord.handleInputTranscription('હે ');
  coord.handleInputTranscription('જેમિની');
  assert.equal(emitted.length, 1); // Flushed immediately on match!
  coord.handleOutputAudio48k(Buffer.from([50, 60]));
  assert.equal(emitted.length, 2); // Streams directly once matched
  coord.handleOutputTurnComplete();
  assert.equal(finished, 1);
});
