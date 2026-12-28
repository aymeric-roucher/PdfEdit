import wasmUrl from "harfbuzzjs/dist/harfbuzz-subset.wasm?url";

interface Subsetter {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  hb_blob_create(data: number, length: number, mode: number, user: number, destroy: number): number;
  hb_blob_get_data(blob: number, length: number): number;
  hb_blob_get_length(blob: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_reference_blob(face: number): number;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_glyph_set(input: number): number;
  hb_subset_input_set(input: number, kind: number): number;
  hb_subset_input_set_flags(input: number, flags: number): void;
  hb_set_add(set: number, value: number): void;
  hb_subset_or_fail(face: number, input: number): number;
}
const tag = (name: string): number => [...name].reduce((sum, letter) => sum * 256 + letter.charCodeAt(0), 0);
const [NO_HINTING, RETAIN_GIDS, NOTDEF_OUTLINE, DROPPED_TABLES] = [1, 2, 0x40, 3];

/** Keep in each font only the letters used, at the same places. */
export async function subsetFonts(fonts: { bytes: Uint8Array; glyphs: Iterable<number> }[]): Promise<Uint8Array[]> {
  const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
  return fonts.map(({ bytes, glyphs }) => {
    const wasm = new WebAssembly.Instance(module).exports as unknown as Subsetter;
    wasm._initialize();
    const data = wasm.malloc(bytes.length);
    new Uint8Array(wasm.memory.buffer).set(bytes, data);
    const face = wasm.hb_face_create(wasm.hb_blob_create(data, bytes.length, 2, 0, 0), 0);
    const input = wasm.hb_subset_input_create_or_fail();
    for (const glyph of glyphs) wasm.hb_set_add(wasm.hb_subset_input_glyph_set(input), glyph);
    for (const table of ["GSUB", "GPOS", "GDEF", "kern"]) wasm.hb_set_add(wasm.hb_subset_input_set(input, DROPPED_TABLES), tag(table));
    wasm.hb_subset_input_set_flags(input, NO_HINTING | RETAIN_GIDS | NOTDEF_OUTLINE);
    const small = wasm.hb_subset_or_fail(face, input);
    if (!small) throw new Error("A font could not be made smaller.");
    const blob = wasm.hb_face_reference_blob(small);
    const start = wasm.hb_blob_get_data(blob, 0);
    return new Uint8Array(wasm.memory.buffer).slice(start, start + wasm.hb_blob_get_length(blob));
  });
}
