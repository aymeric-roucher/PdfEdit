import type { Heard } from "./worker";

export const RATE = 16_000; // of the model, in samples a second
const LONGEST = 29 * RATE, SHORTEST = 18 * RATE, STEP = RATE / 10;
const SILENT = 0.002;

/** The sound of a recording or a video, on one track. */
export async function soundOf(bytes: Uint8Array): Promise<Float32Array> {
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes.slice().buffer);
  const mixed = new Float32Array(decoded.length);
  for (let track = 0; track < decoded.numberOfChannels; track++) decoded.getChannelData(track).forEach((value, index) => { mixed[index]! += value / decoded.numberOfChannels; });
  return mixed;
}

const loudness = (sound: Float32Array, from: number, to: number): number => Math.sqrt(sound.subarray(from, to).reduce((sum, value) => sum + value * value, 0) / (to - from || 1));

/** Pieces of less than half a minute, which the model hears at once, cut where nobody speaks. Silent ones are left out, because the model makes words up in them. */
export function cutSound(sound: Float32Array): { start: number; end: number }[] {
  const pieces: { start: number; end: number }[] = [];
  for (let start = 0; start < sound.length;) {
    let end = Math.min(sound.length, start + LONGEST);
    if (end < sound.length) {
      let quietest = Infinity;
      for (let at = start + SHORTEST; at + STEP <= start + LONGEST; at += STEP / 2) {
        const level = loudness(sound, at, at + STEP);
        if (level < quietest) { quietest = level; end = at + STEP / 2; }
      }
    }
    if (end - start > STEP && loudest(sound, start, end) > SILENT) pieces.push({ start, end });
    start = end;
  }
  return pieces;
}

function loudest(sound: Float32Array, from: number, to: number): number {
  let most = 0;
  for (let at = from; at < to; at += RATE) most = Math.max(most, loudness(sound, at, Math.min(to, at + RATE)));
  return most;
}

const clock = (seconds: number, point: string): string => {
  const [whole, rest] = [Math.floor(seconds), Math.floor((seconds % 1) * 1000)];
  return `${[whole / 3600, (whole / 60) % 60, whole % 60].map((value) => String(Math.floor(value)).padStart(2, "0")).join(":")}${point}${String(rest).padStart(3, "0")}`;
};
export const shortClock = (seconds: number): string => clock(seconds, ".").replace(/^00:/, "").slice(0, -4);

export const subtitles = (heard: Heard[]): string => heard.map(({ from, to, text }, index) => `${index + 1}\n${clock(from, ",")} --> ${clock(to, ",")}\n${text}\n`).join("\n");

/** Sentences together, with a new paragraph after a silence or when it gets long. */
export function paragraphsFrom(heard: Heard[]): { from: number; text: string }[] {
  const paragraphs: { from: number; to: number; text: string }[] = [];
  for (const { from, to, text } of heard) {
    const last = paragraphs.at(-1);
    if (last && from - last.to < 1.5 && !(last.text.length > 500 && /[.!?。！？]$/.test(last.text))) { last.text += ` ${text}`; last.to = to; }
    else paragraphs.push({ from, to, text });
  }
  return paragraphs;
}
