import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// LibreOffice needs shared memory, which browsers only allow on isolated pages.
const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };

export default defineConfig({
  plugins: [react()],
  server: { port: 5199, strictPort: true, headers },
  preview: { port: 5198, strictPort: true, headers },
  worker: { format: "es" },
  build: { target: "es2024" },
  optimizeDeps: { exclude: ["mupdf"] },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60000 },
});
