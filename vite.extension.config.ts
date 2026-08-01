import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

function extensionFiles(): Plugin {
  return {
    name: "decimen-extension-files",
    generateBundle() {
      for (const fileName of ["manifest.json", "background.js"]) {
        this.emitFile({
          type: "asset",
          fileName,
          source: readFileSync(resolve(__dirname, "extension", fileName), "utf8"),
        });
      }
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [extensionFiles()],
  build: {
    outDir: "dist-extension",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        send: resolve(__dirname, "send/index.html"),
      },
    },
  },
});
