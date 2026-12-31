import assert from 'node:assert/strict';
import test from 'node:test';
import { StreamType, createAudioResource } from '@discordjs/voice';
import {
  Pcm24kMonoTo48kStereoConverter,
  bufferToPcmReadable,
  computeRmsInt16,
  createOpusDecoder,
  createTestTonePcm48kStereo,
  downsample48kStereoTo16kMono,
  upsample24kMonoTo48kStereo,
} from '../audio/pcm.js';

test('Opus 48kHz stereo roundtrip and 16kHz mono downsample', () => {
  const codec = createOpusDecoder(48000, 2);

  // Generate 20 ms (960 samples/ch) of 440 Hz stereo 16-bit PCM at 48 kHz (3840 bytes)
  const pcm48k = Buffer.alloc(960 * 4);
  for (let i = 0; i < 960; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 8000);
    pcm48k.writeInt16LE(val, i * 4);
    pcm48k.writeInt16LE(val, i * 4 + 2);
  }

  const opusPacket = codec.encode(pcm48k);
  assert.ok(opusPacket.length > 0);

  const decoded48k = codec.decode(opusPacket);
  assert.equal(decoded48k.length, 3840);

  const pcm16kMono = downsample48kStereoTo16kMono(decoded48k);
  assert.equal(pcm16kMono.length, 640); // 320 samples * 2 bytes
  assert.ok(computeRmsInt16(pcm16kMono) > 1000);
});

test('24kHz mono to 48kHz stereo upsampler interpolates across chunks', () => {
  const converter = new Pcm24kMonoTo48kStereoConverter();
  const chunk1 = Buffer.alloc(4);
  chunk1.writeInt16LE(1000, 0);
  chunk1.writeInt16LE(2000, 2);

  const out1 = converter.convert(chunk1);
  assert.equal(out1.length, 16); // 2 input samples -> 4 stereo frames -> 16 bytes
  assert.equal(out1.readInt16LE(4), 1000); // frame 1 L
  assert.equal(out1.readInt16LE(8), 1500); // interpolated midpoint between 1000 and 2000
  assert.equal(out1.readInt16LE(12), 2000);

  const chunk2 = Buffer.alloc(2);
  chunk2.writeInt16LE(4000, 0);
  const out2 = converter.convert(chunk2);
  assert.equal(out2.readInt16LE(0), 3000); // midpoint between prev=2000 and 4000
  assert.equal(out2.readInt16LE(4), 4000);
  assert.equal(out2.readInt16LE(6), 4000);

  const single = upsample24kMonoTo48kStereo(chunk1);
  assert.equal(single.length, 16);
});

test('Test tone generator creates valid StreamType.Raw AudioResource', () => {
  const tone = createTestTonePcm48kStereo();
  assert.ok(tone.length > 0);
  assert.equal(tone.length % 4, 0);
  const resource = createAudioResource(bufferToPcmReadable(tone), {
    inputType: StreamType.Raw,
  });
  assert.ok(resource);
});
