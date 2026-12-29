import { readFileSync, statSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { relay } from "./worker";

// The engine of the smart tools works on several threads, which browsers only allow on isolated pages.
const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
/** The preview answers with the headers that every page of the published site has. */
const published = Object.fromEntries(readFileSync("public/_headers", "utf8").split("\n\n")[0]!.split("\n").slice(1).map((line) => line.trim().split(/: (.*)/s, 2) as [string, string]));

/** Cloudflare runs worker.ts for the site. Here, the development server does. */
const relayPlugin: Plugin = {
  name: "relay",
  configureServer: ({ middlewares }) => void middlewares.use("/relay", async (request, response) => {
    const answer = await relay(new Request(`http://localhost/relay${request.url!.slice(1)}`, { headers: { "Sec-Fetch-Site": String(request.headers["sec-fetch-site"]) } }));
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(new Uint8Array(await answer.arrayBuffer()));
  }),
};

/** src/engine/asian-font.ts gives MuPDF its engine. The whole one, which its code also names, stays out of the site. */
const enginePlugin: Plugin = {
  name: "engine",
  transform(code, id) {
    if (!id.split("?")[0]!.endsWith("/mupdf/dist/mupdf-wasm.js")) return;
    const address = 'new URL("mupdf-wasm.wasm",import.meta.url).href';
    if (code.split(address).length !== 2) throw new Error("MuPDF does not name its engine as before: see vite.config.ts");
    return { code: code.replace(address, '""'), map: null };
  },
};

export default defineConfig({
  plugins: [react(), relayPlugin, enginePlugin],
  define: { "import.meta.env.ENGINE_BYTES": statSync("src/engine/mupdf/mupdf-wasm.wasm").size }, // to tell how much of it has come
  resolve: { conditions: ["onnxruntime-web-use-extern-wasm", ...defaultClientConditions] }, // its engine is in public/, packed
  server: { port: 5199, strictPort: true, headers, watch: { ignored: ["**/tmp/**"] } },
  preview: { port: 5198, strictPort: true, headers: published },
  worker: { format: "es", plugins: () => [enginePlugin] },
  build: { target: "es2024" },
  optimizeDeps: { exclude: ["mupdf", "harfbuzzjs"] },
  test: { include: ["tests/**/*.test.ts"], setupFiles: ["src/engine/asian-font.ts"], testTimeout: 60000 },
});
