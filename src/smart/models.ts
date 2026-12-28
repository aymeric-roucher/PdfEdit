export interface Model {
  repository: string; // on Hugging Face
  revision: string;
  parts: Record<string, string> | string; // how its numbers are packed
  files: string[]; // the large ones
  bytes: number; // to download, once
  webgpu: boolean; // runs on the graphics card
  file?: string; // when the library has no name for this packing
  prefix?: string; // what tells a translator which language to write
}

const writer = (repository: string, revision: string, parts: string, bytes: number, webgpu = true): Model => ({ repository, revision, parts, files: [`onnx/model_${parts}.onnx_data`], bytes, webgpu });
/** A model in two parts, one that reads and one that writes. The library calls "q8" the files named "quantized". */
const pair = (repository: string, revision: string, parts: "q8" | "q4f16", bytes: number): Model => {
  const name = parts === "q8" ? "quantized" : parts;
  return { repository, revision, parts: { encoder_model: parts, decoder_model_merged: parts }, files: [`onnx/encoder_model_${name}.onnx`, `onnx/decoder_model_merged_${name}.onnx`], bytes, webgpu: parts !== "q8" };
};

/** For computers, for phones, and the one for phones packed for browsers that cannot use the graphics card. */
export type Size = "large" | "small" | "plain";
export const WRITERS: Record<Size, Model> = {
  large: writer("onnx-community/LFM3-1.7B-ONNX", "65693412fd6c53fe9bddcebf5e0a99fa08f2a870", "q4f16", 1.1e9),
  small: writer("onnx-community/LFM2.5-350M-ONNX", "7dd4999565b0342c381ba90a3d8fc467d6df19c4", "q4", 298e6),
  plain: { ...writer("LiquidAI/LFM2.5-350M-ONNX", "d11593fd9eb408e322667926656598896c2d5ff9", "q4f32", 486e6, false), parts: "fp32", file: "model_q4f32" }, // the others need an operation that the processor engine lacks
};
const lightListener = pair("onnx-community/whisper-base", "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c", "q8", 80e6);
export const LISTENERS: Record<Size, Model> = {
  large: pair("onnx-community/whisper-large-v3-turbo", "20ccdf3fb3c2a33b7f66a4da0ce50b4b1c2db0c0", "q4f16", 565e6),
  small: lightListener,
  plain: lightListener,
};

/** For the tools that need a single model. */
export const alone = (models: Record<Size, Model>): Record<Size, Model[]> => ({ large: [models.large], small: [models.small], plain: [models.plain] });

// The Opus translators, of the University of Helsinki: one for each pair of languages, free for any use.
const ROMANCE = "ROMANCE";
const TRANSLATORS: Record<string, [revision: string, megabytes: number]> = {
  "fr-en": ["6b166a182780e118c997879d0ad5be4b53671644", 107], "es-en": ["eadfd7c658a9d8929ac3b8e996b68a68e2c7d480", 112], "de-en": ["399dfd68706739fffd503f876093e455ae268a06", 105],
  "it-en": ["fd0b89b9c052adc1f2f64152f555aa17353728be", 128], "nl-en": ["82c42d95d1508037cbe7172d85fd4e940a2f3584", 114], "sv-en": ["63a40256869b6a2b29a84e47aa7f03524fa5f3a2", 103],
  "pl-en": ["aeaf0e003b045248c28a559a5ce6027b54ebdaba", 111], "cs-en": ["c9f7336d1cf49ba5b7a412cba3b86999fa781716", 109], "ru-en": ["afe8c6c738ec81b6d033fd8f44f9678a639a7c67", 109],
  "uk-en": ["b2ad6afa424aaeff8913ff350860b7a7b7c0a607", 109], "ar-en": ["09c7556866400dcc53562ba8d7035119e7d9a2c1", 110], "hi-en": ["99853100ed9d932987a6816e8cf7b1b6742a6116", 108],
  "zh-en": ["39d480d52a9ea3065a1f117adfe4dbc55de10e6f", 112], "ja-en": ["1a906cfaaf7c8f4193f67f5885c082aa6dbd9d16", 108], "ko-en": ["d9fa1ac6008242100fecb4fff9b0a5917a1be81f", 112],
  "tr-en": ["78247f41f354af036d24e6f0f8a3d02c6806f96e", 109], "ROMANCE-en": ["f60feaabe8bb435a5871e7702b25f53a01e770f8", 112],
  "en-fr": ["28726206f80896b90035bd99cccd5cc1e151f916", 107], "en-es": ["4b002a4c7edd54a7ced58877258b87f7efd3f892", 112], "en-de": ["1ca130c44c4c5441ef16d48aae521a424ab644f7", 105],
  "en-it": ["075406e3c8c2c30634d4a1bd8f00c21d9e162011", 127], "en-nl": ["c3a0541231a7329b4492809fc2bd7ab7d2ceb0bc", 114], "en-sv": ["33d522d806c041cdebecd549c558d22a2b9b4ea4", 103],
  "en-cs": ["ed163ca109a93297e2f055eb3397bd33230141ad", 109], "en-ru": ["e050376e960175e8ddc5cff85025dc8436cddd68", 109], "en-uk": ["e6ca587292984b343fd829b6430ed55858496525", 109],
  "en-ROMANCE": ["9d2ba69ac80c8e8453c3d9a1e2323a0e7b8ca3cd", 112],
  "fr-es": ["962338be51033b548c13dbb6f4da3ddb8c8aba0e", 122], "es-fr": ["3bef5f612825d503f6fb85e0527a1fe30f2578c2", 122], "fr-de": ["7eea1996b4480d073cf560fcba6d4480aaf9a2bb", 108], "de-fr": ["e783da03d247c4d16778e938530e9b5d7bd1523d", 108],
};
/** Portuguese is only in the model of the languages that come from Latin. */
const PREFIXES: Record<string, string> = { pt: ">>pt<<" };

export const READ = ["en", "fr", "es", "de", "it", "pt", "nl", "sv", "pl", "cs", "ru", "uk", "tr", "ar", "hi", "zh", "ja", "ko"];
/** No good and light model writes Polish, Turkish, Chinese, Japanese or Korean, and the letters of Arabic and Hindi, which join, cannot be put back on a page. */
export const WRITTEN = ["en", "fr", "es", "de", "it", "pt", "nl", "sv", "cs", "ru", "uk"];

/** One model when it knows both languages, or two that go through English. */
export function translatorsFor(from: string, to: string): Model[] {
  const name = [from, to].map((code) => (code === "pt" ? ROMANCE : code)).join("-");
  const known = TRANSLATORS[name];
  if (!known) return [...translatorsFor(from, "en"), ...translatorsFor("en", to)];
  return [{ ...pair(`Xenova/opus-mt-${name}`, known[0], "q8", known[1] * 1e6), prefix: PREFIXES[to] }];
}

/** Whether the browser already has the model, from an earlier visit. */
export async function isHere({ repository, revision, files }: Model): Promise<boolean> {
  const cache = await caches.open("transformers-cache");
  const found = await Promise.all(files.map((file) => cache.match(`https://huggingface.co/${repository}/resolve/${revision}/${file}`)));
  return found.every(Boolean);
}

/** The largest models that this device can run. The large ones need a graphics card that works with half precision, and memory that phones do not give. */
export async function sizeForDevice(): Promise<Size> {
  const card = await (navigator as { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu?.requestAdapter();
  if (!card) return "plain";
  const phone = matchMedia("(pointer: coarse) and (max-width: 900px), (pointer: coarse) and (max-height: 500px)").matches;
  return card.features.has("shader-f16") && !phone ? "large" : "small";
}
