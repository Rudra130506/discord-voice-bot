import { createRequire } from 'node:module';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);

export interface OpusDecoderInstance {
  decode(buf: Buffer): Buffer;
  encode(buf: Buffer): Buffer;
}

type OpusEncoderConstructor = new (
  rate?: number,
  channels?: number
) => OpusDecoderInstance;

const opusModule = require('@discordjs/opus') as {
  OpusEncoder: OpusEncoderConstructor;
};

export function createOpusDecoder(rate = 48000, channels = 2): OpusDecoderInstance {
  return new opusModule.OpusEncoder(rate, channels);
}

/**
 * Clamp a number to signed 16-bit PCM range [-32768, 32767].
 */
function clampInt16(value: number): number {
  if (value > 32767) return 32767;
  if (value < -32768) return -32768;
  return value | 0;
}

/**
 * Downsamples 48 kHz stereo 16-bit signed LE PCM to 16 kHz mono 16-bit signed LE PCM.
 * Uses a 3-frame box filter (6 input samples averaged per output sample) to reduce aliasing.
 */
export function downsample48kStereoTo16kMono(pcm48kStereo: Buffer): Buffer {
  const usableBytes = pcm48kStereo.length - (pcm48kStereo.length % 12);
  if (usableBytes <= 0) return Buffer.alloc(0);

  const outputSampleCount = usableBytes / 12;
  const output = Buffer.allocUnsafe(outputSampleCount * 2);

  for (let i = 0; i < outputSampleCount; i++) {
    const baseOffset = i * 12;
    let sum = 0;
    for (let f = 0; f < 3; f++) {
      const frameOffset = baseOffset + f * 4;
      const left = pcm48kStereo.readInt16LE(frameOffset);
      const right = pcm48kStereo.readInt16LE(frameOffset + 2);
      sum += (left + right) * 0.5;
    }
    output.writeInt16LE(clampInt16(Math.round(sum / 3)), i * 2);
  }

  return output;
}

/**
 * Stateful upsampler that converts 24 kHz mono 16-bit signed LE PCM (from Gemini Live)
 * to 48 kHz stereo 16-bit signed LE PCM (for Discord StreamType.Raw).
 * Maintains the last sample across chunk boundaries for smooth linear interpolation.
 */
export class Pcm24kMonoTo48kStereoConverter {
  private prevSample = 0;
  private hasPrev = false;

  reset(): void {
    this.prevSample = 0;
    this.hasPrev = false;
  }

  convert(pcm24kMono: Buffer): Buffer {
    const usableBytes = pcm24kMono.length - (pcm24kMono.length % 2);
    if (usableBytes <= 0) return Buffer.alloc(0);

    const inputSamples = usableBytes / 2;
    // Each 24 kHz mono sample expands to 2 frames at 48 kHz, each frame has 2 stereo channels (4 bytes).
    const output = Buffer.allocUnsafe(inputSamples * 8);

    for (let i = 0; i < inputSamples; i++) {
      const current = pcm24kMono.readInt16LE(i * 2);
      const prev = this.hasPrev ? this.prevSample : current;
      const midpoint = clampInt16(Math.round((prev + current) * 0.5));

      const outOffset = i * 8;
      // Frame 0: interpolated midpoint between previous and current sample
      output.writeInt16LE(midpoint, outOffset);
      output.writeInt16LE(midpoint, outOffset + 2);
      // Frame 1: current sample
      output.writeInt16LE(current, outOffset + 4);
      output.writeInt16LE(current, outOffset + 6);

      this.prevSample = current;
      this.hasPrev = true;
    }

    return output;
  }
}

/**
 * Stateless helper to convert a single 24 kHz mono PCM buffer into 48 kHz stereo PCM.
 */
export function upsample24kMonoTo48kStereo(pcm24kMono: Buffer): Buffer {
  return new Pcm24kMonoTo48kStereoConverter().convert(pcm24kMono);
}

/**
 * Computes root-mean-square amplitude of a 16-bit signed LE PCM buffer.
 */
export function computeRmsInt16(pcm16: Buffer): number {
  const sampleCount = Math.floor(pcm16.length / 2);
  if (sampleCount === 0) return 0;

  let sumSquares = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcm16.readInt16LE(i * 2);
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / sampleCount);
}

/**
 * Generates a short, pleasant 3-note chime in 48 kHz stereo 16-bit signed LE PCM
 * for Step 1 playback verification without needing external audio files or FFmpeg.
 */
export function createTestTonePcm48kStereo(): Buffer {
  const sampleRate = 48000;
  const notes = [523.25, 659.25, 783.99]; // C5 - E5 - G5 chime
  const noteDurationSec = 0.22;
  const samplesPerNote = Math.floor(sampleRate * noteDurationSec);
  const totalSamples = samplesPerNote * notes.length;
  const buffer = Buffer.allocUnsafe(totalSamples * 4);
  const amplitude = 6000;

  let sampleIndex = 0;
  for (const freq of notes) {
    for (let i = 0; i < samplesPerNote; i++) {
      const t = i / sampleRate;
      const attack = Math.min(1, i / 400);
      const release = Math.min(1, (samplesPerNote - i) / 1200);
      const env = attack * release;
      const val = clampInt16(
        Math.round(Math.sin(2 * Math.PI * freq * t) * amplitude * env)
      );

      const offset = sampleIndex * 4;
      buffer.writeInt16LE(val, offset);
      buffer.writeInt16LE(val, offset + 2);
      sampleIndex++;
    }
  }

  return buffer;
}

/**
 * Wraps a PCM Buffer into a Readable stream in 20 ms chunks (3840 bytes at 48 kHz stereo)
 * suitable for StreamType.Raw playback.
 */
export function bufferToPcmReadable(pcm48kStereo: Buffer): Readable {
  return Readable.from(pcm48kStereo);
}
