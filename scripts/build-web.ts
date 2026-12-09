// Build the view into dist-renderer/ — the static files the desktop app
// (src-tauri, `frontendDist`) loads, and that can be hosted as the web app:
//   dist-renderer/index.html, style.css, index.js
// Run with `bun run build:web`; `bun run build` (tauri build) runs it first.

import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "dist-renderer");

export async function buildWeb(): Promise<void> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const result = await Bun.build({
    entrypoints: [join(root, "src/mainview/index.ts")],
    target: "browser",
    minify: true,
    outdir: out,
    naming: "index.js",
  });
  if (!result.success) {
    console.error(...result.logs);
    throw new Error("bundle failed");
  }
  cpSync(join(root, "src/mainview/index.html"), join(out, "index.html"));
  cpSync(join(root, "src/mainview/style.css"), join(out, "style.css"));
  console.log("[build-web] dist-renderer/ written");
}

if (import.meta.main) {
  await buildWeb();
}
