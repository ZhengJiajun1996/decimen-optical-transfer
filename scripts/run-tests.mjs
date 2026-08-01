import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

const tempDirectory = await mkdtemp(join(tmpdir(), "decimen-tests-"));
const outputFile = join(tempDirectory, "protocol.test.mjs");

try {
  await build({
    entryPoints: [resolve("tests/protocol.test.ts")],
    outfile: outputFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    sourcemap: "inline",
  });
  const result = spawnSync(process.execPath, ["--test", outputFile], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(tempDirectory, { recursive: true, force: true });
}
