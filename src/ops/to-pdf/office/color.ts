import { attr, kid, kids, number } from "./dom";

export type Theme = Record<string, string>; // the colors of a document by name, as RRGGBB

/** Those of Office, for the files that do not tell theirs. */
const USUAL: Theme = { dk1: "000000", lt1: "FFFFFF", dk2: "44546A", lt2: "E7E6E6", accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47", hlink: "0563C1", folHlink: "954F72" };

export function themeOf(root: Element | undefined): Theme {
  const theme: Theme = { ...USUAL };
  for (const color of kids(kid(root, "themeElements", "clrScheme"))) theme[color.localName] = attr(color.firstElementChild, "lastClr") ?? attr(color.firstElementChild, "val") ?? "000000";
  return { ...theme, bg1: theme.lt1!, tx1: theme.dk1!, bg2: theme.lt2!, tx2: theme.dk2! };
}

const parts = (hex: string): number[] => [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const hex = (values: number[]): string => values.map((value) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0")).join("");

/** The color of a text that has none of its own, over a background: Word and OpenOffice write it in white on a dark one. */
export function contrast(back: string): string {
  const color = back.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
  const [red, green, blue] = (/^#[\da-f]{6}$/i.test(color) ? parts(color.slice(1)) : (color.match(/\d+/g) ?? [255, 255, 255]).map(Number)) as [number, number, number];
  return 0.3 * red + 0.59 * green + 0.11 * blue < 96 ? "#fff" : "#000";
}

/** Change the lightness of a color, in hue, saturation and lightness. */
export function lighten(color: string, change: (lightness: number) => number): string {
  const [red, green, blue] = parts(color).map((value) => value / 255) as [number, number, number];
  const [high, low] = [Math.max(red, green, blue), Math.min(red, green, blue)];
  const light = (high + low) / 2;
  const range = high - low;
  const saturation = range === 0 ? 0 : range / (1 - Math.abs(2 * light - 1));
  const hue = range === 0 ? 0 : high === red ? ((green - blue) / range + 6) % 6 : high === green ? (blue - red) / range + 2 : (red - green) / range + 4;
  const next = Math.min(1, Math.max(0, change(light)));
  const chroma = (1 - Math.abs(2 * next - 1)) * saturation;
  const second = chroma * (1 - Math.abs((hue % 2) - 1));
  const base = next - chroma / 2;
  return hex([[chroma, second, 0], [second, chroma, 0], [0, chroma, second], [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][Math.floor(hue)]!.map((value) => (value + base) * 255));
}

/** The tint of Excel: lighter when positive, darker when negative. */
export const tinted = (color: string, tint: number): string => lighten(color, (light) => (tint < 0 ? light * (1 + tint) : light * (1 - tint) + tint));

/** The color inside a fill or a line of a drawing, for CSS. */
export function drawnColor(holder: Element | undefined, theme: Theme): string | undefined {
  const color = kids(holder).find(({ localName }) => localName.endsWith("Clr"));
  if (!color) return undefined;
  const value = attr(color, "val") ?? "";
  let found = color.localName === "schemeClr" ? theme[value] ?? "000000" : color.localName === "sysClr" ? attr(color, "lastClr") ?? "000000" : color.localName === "srgbClr" ? value : "808080";
  let opacity = 1;
  for (const change of kids(color)) {
    const amount = number(attr(change, "val")) / 100000;
    if (change.localName === "lumMod") found = lighten(found, (light) => light * amount);
    if (change.localName === "lumOff") found = lighten(found, (light) => light + amount);
    if (change.localName === "shade") found = hex(parts(found).map((part) => part * amount));
    if (change.localName === "tint") found = hex(parts(found).map((part) => 255 - (255 - part) * amount));
    if (change.localName === "alpha") opacity = amount;
  }
  return opacity === 1 ? `#${found}` : `rgba(${parts(found).join(",")},${opacity})`;
}
