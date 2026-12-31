/**
 * Matches wake names across Latin, Hindi (Devanagari), and Gujarati scripts
 * against incoming Gemini inputAudioTranscription text.
 */
export class WakeWordDetector {
  private readonly normalizedNames: string[];

  constructor(wakeNames: string[]) {
    this.normalizedNames = wakeNames
      .map((name) => WakeWordDetector.normalize(name))
      .filter((name) => name.length > 0);
  }

  static normalize(text: string): string {
    return text
      .normalize('NFKC')
      .toLowerCase()
      // Strip punctuation/symbols while preserving letters, marks (Hindi/Gujarati matras), numbers, and whitespace
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  matches(transcript: string): boolean {
    const normalizedTranscript = WakeWordDetector.normalize(transcript);
    if (!normalizedTranscript) return false;

    const paddedTranscript = ` ${normalizedTranscript} `;
    for (const wake of this.normalizedNames) {
      if (paddedTranscript.includes(` ${wake} `)) {
        return true;
      }
      // Also allow prefix/joined Devanagari/Gujarati or ASR variations without spaces (e.g. "जेमिनीजी")
      if (wake.length >= 3 && normalizedTranscript.includes(wake)) {
        return true;
      }
    }
    return false;
  }
}
