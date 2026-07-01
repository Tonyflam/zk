import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// snarkjs and @stellar/stellar-sdk expect a few Node globals (Buffer, process)
// in the browser. The polyfill plugin shims them so the bundle runs standalone.
export default defineConfig({
  base: "./",
  plugins: [
    nodePolyfills({
      globals: { Buffer: true, global: true, process: true },
    }),
  ],
  optimizeDeps: {
    // snarkjs ships a large ESM bundle; let esbuild pre-bundle it once.
    include: ["snarkjs", "circomlibjs", "@stellar/stellar-sdk"],
  },
  build: {
    target: "esnext",
    chunkSizeWarningLimit: 4096,
  },
  server: {
    host: true,
    fs: { allow: [".."] },
  },
});
