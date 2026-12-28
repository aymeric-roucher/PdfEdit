import { AutoModelForCausalLM, AutoTokenizer, env, pipeline, StoppingCriteria, Tensor, TextStreamer, type AutomaticSpeechRecognitionPipeline, type PreTrainedModel, type PreTrainedTokenizer, type ProgressInfo, type TranslationPipeline } from "@huggingface/transformers";
import * as Comlink from "comlink";
import type { Model } from "./models";

export interface Message { role: "system" | "user" | "assistant"; content: string }
export interface Heard { from: number; to: number; text: string }
type Report = (loaded: number, total: number) => void;

// The runtime comes from the site. It is packed, because hosts refuse files over 25 MB.
env.allowLocalModels = false;
const runtime = "gpu" in navigator ? "ort-wasm-simd-threaded.asyncify" : "ort-wasm-simd-threaded";
const packed = await fetch(`/engines/smart/${runtime}.wasm.pack`);
if (!packed.ok) throw new Error(`The engine of the smart tools could not be loaded (${packed.status})`);
const wasm = env.backends.onnx.wasm!;
wasm.wasmBinary = await new Response(packed.body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
wasm.wasmPaths = { mjs: new URL(`/engines/smart/${runtime}.mjs`, self.location.origin).href };

const options = ({ revision, parts, webgpu, file }: Model, report: Report) => ({
  revision, ...(file && { model_file_name: file }), dtype: parts as "q4", device: webgpu ? ("webgpu" as const) : ("wasm" as const),
  progress_callback: (info: ProgressInfo) => { if (info.status === "progress_total") report(info.loaded, info.total); },
});

let writer: { tokenizer: PreTrainedTokenizer; model: PreTrainedModel } | undefined;
const translators: { translate: TranslationPipeline; prefix: string }[] = []; // each one takes what the one before wrote
let listener: AutomaticSpeechRecognitionPipeline | undefined;
let stop: Int32Array; // shared with the page, because a worker that computes receives no message
const stopping = new (class extends StoppingCriteria {
  override _call(ids: number[][]): boolean[] {
    return ids.map(() => Atomics.load(stop, 0) === 1);
  }
})();

const api = {
  async loadWriter(model: Model, report: Report, shared: Int32Array): Promise<void> {
    stop = shared;
    const settings = options(model, report);
    const [tokenizer, loaded] = await Promise.all([AutoTokenizer.from_pretrained(model.repository, { revision: model.revision }), AutoModelForCausalLM.from_pretrained(model.repository, settings)]);
    writer = { tokenizer, model: loaded };
  },
  /** Writes an answer, giving each piece as it comes. */
  async write(messages: Message[], longest: number, onText: (text: string) => void): Promise<string> {
    const { tokenizer, model } = writer!;
    Atomics.store(stop, 0, 0);
    const inputs = tokenizer.apply_chat_template(messages as never, { add_generation_prompt: true, return_dict: true, enable_thinking: false } as never) as unknown as { input_ids: Tensor };
    const output = (await model.generate({
      ...inputs, max_new_tokens: longest, do_sample: false, repetition_penalty: 1.05, stopping_criteria: stopping,
      bad_words_ids: ["<think>", "</think>"].map((word) => [tokenizer.get_vocab().get(word)!]), // or the large model reasons aloud before a hard question
      streamer: new TextStreamer(tokenizer, { skip_prompt: true, skip_special_tokens: true, callback_function: onText }),
    } as never)) as Tensor;
    return tokenizer.batch_decode(output.slice(null, [inputs.input_ids.dims[1]!, output.dims[1]!]), { skip_special_tokens: true })[0]!.trim();
  },
  async loadTranslator(model: Model, report: Report): Promise<void> {
    translators.push({ translate: await pipeline("translation", model.repository, options(model, report)), prefix: model.prefix ?? "" });
  },
  /** One sentence at a time: with others beside it, a short one gets padding, and the models then repeat themselves. */
  async translate(text: string): Promise<string> {
    let latest = text;
    for (const { translate: { tokenizer, model }, prefix } of translators) {
      const { input_ids: ids } = tokenizer(latest, { truncation: true }) as { input_ids: Tensor };
      // The library would read the mark of the language as a word, so it is put here in front.
      const marked = [...(prefix ? [BigInt(tokenizer.get_vocab().get(prefix)!)] : []), ...(ids.data as BigInt64Array)], dims = [1, marked.length];
      const written = (await model.generate({ input_ids: new Tensor("int64", marked, dims), attention_mask: new Tensor("int64", marked.map(() => 1n), dims), num_beams: 1, max_new_tokens: 2 * marked.length + 16, no_repeat_ngram_size: 4 } as never)) as Tensor;
      latest = tokenizer.batch_decode(written, { skip_special_tokens: true })[0]!;
    }
    return latest;
  },
  async loadListener(model: Model, report: Report): Promise<void> {
    listener = await pipeline("automatic-speech-recognition", model.repository, options(model, report));
  },
  /** The language of the first half minute, like "fr": it is the first thing that the model writes. */
  async hearLanguage(sound: Float32Array): Promise<string> {
    const { model, processor, tokenizer } = listener! as unknown as { model: PreTrainedModel; processor: (sound: Float32Array) => Promise<object>; tokenizer: PreTrainedTokenizer };
    const start = (model.generation_config as unknown as { decoder_start_token_id: number }).decoder_start_token_id;
    const output = (await model.generate({ ...(await processor(sound)), decoder_input_ids: [start], max_new_tokens: 1 } as never)) as Tensor;
    return /<\|(\w+)\|>$/.exec(tokenizer.batch_decode(output, { skip_special_tokens: false })[0]!)![1]!;
  },
  /** What is said in half a minute of sound, with times in seconds from its start. */
  async hear(sound: Float32Array, language: string): Promise<Heard[]> {
    const found = (await listener!(sound, { return_timestamps: true, language } as never)) as unknown as { chunks: { timestamp: [number, number | null]; text: string }[] };
    return found.chunks.map(({ timestamp: [from, to], text }) => ({ from, to: to ?? sound.length / 16_000, text: text.trim() })).filter(({ text }) => text);
  },
};

export type SmartApi = typeof api;
Comlink.expose(api);
postMessage("ready");
