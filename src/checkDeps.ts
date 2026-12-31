import { generateDependencyReport } from '@discordjs/voice';
import { createOpusDecoder } from './audio/pcm.js';

console.log(generateDependencyReport());
const opus = createOpusDecoder(48000, 2);
const silence = Buffer.alloc(3840);
const encoded = opus.encode(silence);
const decoded = opus.decode(encoded);
console.log(
  `Opus roundtrip OK: encoded=${encoded.length}B, decoded=${decoded.length}B`
);
