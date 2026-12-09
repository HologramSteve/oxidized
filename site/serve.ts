// Local preview of the landing page, with the web app built into /app/ just
// like the GitHub Pages deploy (.github/workflows/site.yml).
// bun run site  →  http://localhost:5173

import { join } from "node:path";
import { buildWeb } from "../scripts/build-web";

const PORT = 5173;
const root = import.meta.dir;
const app = join(root, "..", "dist-renderer");

await buildWeb();

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    let file;
    if (url.pathname === "/app") return Response.redirect("/app/", 301);
    if (url.pathname.startsWith("/app/")) {
      const rest = url.pathname.slice("/app/".length) || "index.html";
      file = Bun.file(join(app, rest));
    } else {
      file = Bun.file(join(root, url.pathname === "/" ? "index.html" : url.pathname));
    }
    if (await file.exists()) return new Response(file);
    return new Response("not found", { status: 404 });
  },
});

console.log(`Oxide (local site) → http://localhost:${PORT}  ·  web app → http://localhost:${PORT}/app/`);
