import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

const resolve = createRequire(import.meta.url).resolve;
const core = dirname(resolve("tesseract.js-core/package.json"));
const assets = new Map([
  ["worker.min.js", resolve("tesseract.js/dist/worker.min.js")],
  ["spa.traineddata.gz", resolve("@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz")],
  ...["", "simd-", "relaxedsimd-"].map(variant => {
    const name = `tesseract-core-${variant}lstm.wasm.js`;
    return [name, join(core, name)] as const;
  }),
]);
const prefix = "/ocr/v7/";

export function localOcrAssets(): Plugin {
  return {
    name: "hogaria-local-ocr",
    configureServer(server) {
      server.middlewares.use(prefix, (request, response, next) => {
        const path = assets.get((request.url ?? "").split("?")[0]!.replace(/^\//, ""));
        if (!path) return next();
        response.setHeader("Content-Type", path.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        createReadStream(path).on("error", () => response.destroy()).pipe(response);
      });
    },
    async generateBundle() {
      for (const [file, path] of assets) {
        this.emitFile({ type: "asset", fileName: `${prefix.slice(1)}${file}`, source: await readFile(path) });
      }
    },
  };
}
