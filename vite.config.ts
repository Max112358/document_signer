import { defineConfig } from "vite";
import { viteCommonjs } from "@originjs/vite-plugin-commonjs";
import { resolve } from "path";

export default defineConfig({
  base: "/pdf-signer/",
  plugins: [viteCommonjs()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
  optimizeDeps: {
    include: ["node-forge", "pdf-lib", "pdfjs-dist"],
  },
});
