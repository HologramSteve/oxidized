// Builds the view once (dist-renderer/) and serves it for the e2e tests.
// Usage: bun e2e/serve.ts [port]

import { join } from "node:path";
import { buildWeb } from "../scripts/build-web";

const port = Number(process.argv[2] ?? 4831);
const root = join(import.meta.dir, "..", "dist-renderer");

await buildWeb();

Bun.serve({
  port,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    const file = Bun.file(join(root, pathname === "/" ? "index.html" : pathname));
    return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
  },
});

console.log(`[e2e] serving dist-renderer on http://localhost:${port}`);
