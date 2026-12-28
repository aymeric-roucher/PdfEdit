import type { InputFile } from "../types";
import { pack } from "./pack";

self.onmessage = ({ data }: MessageEvent<InputFile[]>) => {
  const bytes = pack(data);
  self.postMessage(bytes, { transfer: [bytes.buffer] });
};
