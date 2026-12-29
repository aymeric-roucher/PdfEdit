import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

// Makes src/engine/mupdf from the MuPDF of node_modules, for a lighter first visit. This script is the source of the changes:
// 1. The names of the functions and of the compiler go away.
// 2. The font for Chinese, Japanese and Korean leaves the engine for a file of its own. Its place in memory stays, full of zeros.
// 3. The function that opens fonts asks for that file before it reads there: it calls `ask` with 0, 0, 0. src/engine/asian-font.ts answers.
const FROM = "node_modules/mupdf/dist/mupdf-wasm.wasm", TO = "src/engine/mupdf";
const OPENS_FONTS = { name: "FT_New_Memory_Face", type: "7f,7f,7f,7f,7f>7f", bytes: 1 }; // the number of its parameter that says where the font is
const ASKS = { name: "emscripten_asm_const_int", type: "7f,7f,7f>7f" }; // it runs a piece of JavaScript by its address, which is never 0
const TABLES = 14; // of the font
const [CUSTOM, TYPES, IMPORTS, FUNCTIONS, CODE, DATA] = [0, 1, 2, 3, 10, 11];

/** Reads the parts of a WebAssembly file. */
class Reader {
  constructor(readonly bytes: Buffer, public at = 0) {}
  number(signed = false): number {
    let value = 0, scale = 1, byte: number;
    do { byte = this.bytes[this.at++]!; value += (byte & 127) * scale; scale *= 128; } while (byte > 127);
    return signed && byte & 64 ? value - scale : value;
  }
  part(): Buffer {
    const size = this.number();
    return this.bytes.subarray(this.at, this.at += size);
  }
  list<T>(read: () => T): T[] {
    return Array.from({ length: this.number() }, read);
  }
  expect(...bytes: number[]): void {
    for (const byte of bytes) if (this.bytes[this.at++] !== byte) throw new Error(`MuPDF is not built as before (at ${this.at}): see scripts/engine-assets.ts`);
  }
}
function numberBytes(value: number, signed = false): Buffer {
  const bytes: number[] = [];
  for (; value > (signed ? 63 : 127); value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Buffer.from([...bytes, value]);
}
const sized = (bytes: Buffer): Buffer => Buffer.concat([numberBytes(bytes.length), bytes]);

interface Section { id: number; body: Buffer }
function sectionsOf(file: Buffer): Section[] {
  const reader = new Reader(file, 8), sections: Section[] = [];
  while (reader.at < file.length) sections.push({ id: file[reader.at++]!, body: reader.part() });
  return sections;
}
const bodyOf = (sections: Section[], id: number): Buffer => sections.find((section) => section.id === id)!.body;

/** The pieces of data that the engine puts in its memory when it starts. They share the bytes of the file. */
function piecesOf(sections: Section[]): { address: number; bytes: Buffer }[] {
  const reader = new Reader(bodyOf(sections, DATA));
  return reader.list(() => {
    reader.expect(0, 0x41); // at an address that is written here
    const address = reader.number(true);
    reader.expect(0x0b);
    return { address, bytes: reader.part() };
  });
}
function memoryOf(sections: Section[]): Buffer {
  const pieces = piecesOf(sections), memory = Buffer.alloc(Math.max(...pieces.map(({ address, bytes }) => address + bytes.length)));
  for (const { address, bytes } of pieces) bytes.copy(memory, address);
  return memory;
}

function findFont(memory: Buffer): { address: number; size: number } {
  const start = Buffer.from([0, 1, 0, 0, 0, TABLES]), found: { address: number; size: number }[] = [];
  for (let address = memory.indexOf(start); address >= 0; address = memory.indexOf(start, address + 1)) {
    const tables = Array.from({ length: TABLES }, (_, index) => address + 12 + 16 * index);
    if (tables.every((at) => /^[ -~]{4}$/.test(memory.toString("latin1", at, at + 4)))) found.push({ address, size: Math.max(...tables.map((at) => memory.readUInt32BE(at + 8) + memory.readUInt32BE(at + 12))) });
  }
  if (found.length !== 1 || found[0]!.size < 3e6) throw new Error(`The font for Chinese, Japanese and Korean was not found in ${FROM}`);
  return found[0]!;
}

/** The numbers of the two functions, by their names, and the name under which JavaScript gives the second one. */
function findFunctions(sections: Section[]): { opens: number; asks: number; ask: string; imported: number } {
  const types = new Reader(bodyOf(sections, TYPES)), imports = new Reader(bodyOf(sections, IMPORTS)), functions = new Reader(bodyOf(sections, FUNCTIONS));
  const values = () => types.list(() => types.bytes[types.at++]!.toString(16)).join();
  const typeNames = types.list(() => { types.expect(0x60); return `${values()}>${values()}`; });
  const given = imports.list(() => { imports.part(); const name = imports.part().toString(); imports.expect(0); return { name, type: imports.number() }; });
  const all = [...given.map(({ type }) => type), ...functions.list(() => functions.number())].map((type) => typeNames[type]);

  const names = new Map<string, number>();
  for (const { id, body } of sections) {
    const custom = new Reader(body);
    if (id !== CUSTOM || custom.part().toString() !== "name") continue;
    while (custom.at < body.length) {
      const kind = body[custom.at++]!, part = new Reader(custom.part());
      if (kind === 1) part.list(() => { const index = part.number(); names.set(part.part().toString(), index); });
    }
  }
  const [opens, asks] = [OPENS_FONTS, ASKS].map(({ name, type }) => {
    const index = names.get(name);
    if (index === undefined || all[index] !== type) throw new Error(`${name} of MuPDF is not as before: see scripts/engine-assets.ts`);
    return index;
  }) as [number, number];
  return { opens, asks, ask: given[asks]!.name, imported: given.length };
}

const original = readFileSync(FROM), sections = sectionsOf(original), memory = memoryOf(sections);
const { address, size } = findFont(memory), font = Buffer.from(memory.subarray(address, address + size));
const { opens, asks, ask, imported } = findFunctions(sections);

for (const { address: from, bytes } of piecesOf(sections)) bytes.fill(0, Math.min(bytes.length, Math.max(0, address - from)), Math.min(bytes.length, Math.max(0, address + size - from)));

const code = new Reader(bodyOf(sections, CODE));
const bodies = code.list(() => code.part()), opening = new Reader(bodies[opens - imported]!);
opening.list(() => { opening.number(); opening.at++; }); // its variables
const zero = [0x41, 0], call = Buffer.concat([
  Buffer.from([0x20, OPENS_FONTS.bytes, 0x41]), numberBytes(address, true), Buffer.from([0x46, 0x04, 0x40]), // if the font is the one at this address
  Buffer.from([...zero, ...zero, ...zero, 0x10]), numberBytes(asks), Buffer.from([0x1a, 0x0b]), // ask(0, 0, 0)
]);
bodies[opens - imported] = Buffer.concat([opening.bytes.subarray(0, opening.at), call, opening.bytes.subarray(opening.at)]);

const light = Buffer.concat([original.subarray(0, 8), ...sections.filter(({ id }) => id !== CUSTOM).map(({ id, body }) =>
  Buffer.concat([Buffer.from([id]), sized(id === CODE ? Buffer.concat([numberBytes(bodies.length), ...bodies.map(sized)]) : body)]))]);

const again = memoryOf(sectionsOf(light));
font.copy(again, address);
if (!again.equals(memory) || !WebAssembly.validate(light)) throw new Error("The light engine with its font is not the engine of MuPDF");

const files: Record<string, Buffer> = {
  "mupdf-wasm.wasm": light,
  "asian-font.ttf": font,
  "place.ts": Buffer.from(`export default { address: ${address}, size: ${size}, ask: "${ask}" };\n`),
};
mkdirSync(TO, { recursive: true });
for (const [name, bytes] of Object.entries(files)) if (!existsSync(`${TO}/${name}`) || !readFileSync(`${TO}/${name}`).equals(bytes)) writeFileSync(`${TO}/${name}`, bytes);
