// Desktop end-to-end smoke test: drives the real Tauri app (Rust backend +
// webview) over WebDriver, through tauri-driver.
//
// Linux only (tauri-driver needs WebKitWebDriver there). Prerequisites:
//   cargo install tauri-driver --locked
//   apt install webkit2gtk-driver xvfb xdotool xclip
//   bunx tauri build --debug --no-bundle      # → src-tauri/target/debug/oxide
// Run:
//   xvfb-run -a bun e2e/desktop/run.ts        # (bun run e2e:desktop inside a display)
//
// It covers what the browser e2e can't: the IPC commands, notes.json and
// settings.json on disk, global-shortcut clipboard capture, flush-on-quit,
// and loading the notes back on the next launch.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const app = process.env.OXIDE_APP ?? join(root, "src-tauri", "target", "debug", "oxide");
const DRIVER = "http://127.0.0.1:4444";
const ENTER = "";

let failures = 0;
const dataDir = mkdtempSync(join(tmpdir(), "oxide-e2e-"));
const notesFile = join(dataDir, "blobs", "notes.json");

function log(line: string) {
  console.log(`[e2e:desktop] ${line}`);
}

async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    log(`✓ ${name}`);
  } catch (err) {
    failures++;
    log(`✗ ${name}\n    ${(err as Error).message}`);
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${(last as Error).message})` : ""}`);
}

// ---------------------------------------------------------------------------
// Minimal W3C WebDriver client
// ---------------------------------------------------------------------------

async function wd<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(DRIVER + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { value: T & { error?: string; message?: string } };
  if (!res.ok || (json.value && typeof json.value === "object" && "error" in json.value && json.value.error)) {
    throw new Error(`${method} ${path}: ${json.value?.message ?? res.status}`);
  }
  return json.value;
}

class Session {
  constructor(readonly id: string) {}

  static async start(): Promise<Session> {
    const value = await wd<{ sessionId: string }>("POST", "/session", {
      capabilities: { alwaysMatch: { "tauri:options": { application: app } } },
    });
    return new Session(value.sessionId);
  }

  exec<T>(script: string, ...args: unknown[]): Promise<T> {
    return wd<T>("POST", `/session/${this.id}/execute/sync`, { script, args });
  }

  async find(css: string): Promise<string> {
    const el = await wd<Record<string, string>>("POST", `/session/${this.id}/element`, { using: "css selector", value: css });
    return Object.values(el)[0];
  }

  async click(css: string) {
    await wd("POST", `/session/${this.id}/element/${await this.find(css)}/click`, {});
  }

  async type(css: string, text: string) {
    await wd("POST", `/session/${this.id}/element/${await this.find(css)}/value`, { text });
  }

  text(css: string): Promise<string> {
    return this.exec<string>(`return document.querySelector(arguments[0])?.textContent ?? "";`, css);
  }

  /** Dispatch a keydown the way the panel's handlers see it. */
  key(key: string, mods: { ctrl?: boolean; shift?: boolean; code?: string } = {}) {
    return this.exec(
      `const [key, ctrl, shift, code] = arguments;
       const target = document.activeElement || document.body;
       target.dispatchEvent(new KeyboardEvent("keydown", { key, code, ctrlKey: ctrl, shiftKey: shift, bubbles: true, cancelable: true }));`,
      key,
      !!mods.ctrl,
      !!mods.shift,
      mods.code ?? ""
    );
  }

  async end() {
    await wd("DELETE", `/session/${this.id}`).catch(() => {});
  }
}

/** The panel's on-screen position (X11, via xdotool), or null while it isn't mapped. */
function windowPosition(): { x: number; y: number } | null {
  const ids = spawnSync("xdotool", ["search", "--onlyvisible", "--name", "^Oxide$"], { timeout: 5000, encoding: "utf8" });
  const id = ids.stdout?.trim().split("\n")[0];
  if (!id) return null;
  const geo = spawnSync("xdotool", ["getwindowgeometry", "--shell", id], { timeout: 5000, encoding: "utf8" });
  const x = /^X=(-?\d+)$/m.exec(geo.stdout ?? "");
  const y = /^Y=(-?\d+)$/m.exec(geo.stdout ?? "");
  return x && y ? { x: Number(x[1]), y: Number(y[1]) } : null;
}

function savedFrame(): { x?: number; y?: number } {
  try {
    return JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")).window ?? {};
  } catch {
    return {};
  }
}

function notesOnDisk(): string {
  return existsSync(notesFile) ? readFileSync(notesFile, "utf8") : "";
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

if (!existsSync(app)) {
  console.error(`[e2e:desktop] app binary not found: ${app}\nBuild it with: bunx tauri build --debug --no-bundle`);
  process.exit(1);
}

log(`app: ${app}`);
log(`data dir: ${dataDir}`);

const driver: ChildProcess = spawn("tauri-driver", [], {
  stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, OXIDE_DATA_DIR: dataDir },
});

const cleanup = () => {
  driver.kill();
  rmSync(dataDir, { recursive: true, force: true });
};
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});

try {
  await waitFor("tauri-driver", async () => (await fetch(DRIVER + "/status")).ok);

  // ---- first launch -------------------------------------------------------
  let s = await Session.start();

  await check("the panel loads as the desktop app (not web mode)", async () => {
    await waitFor("panel", () => s.exec<boolean>(`return !!document.querySelector(".panel .card")`));
    const webMode = await s.exec<boolean>(`return document.body.classList.contains("web-mode")`);
    assert(!webMode, "body has .web-mode — the Tauri bridge was not detected");
    const os = await waitFor("app info", () => s.exec<string>(`return document.body.dataset.os || ""`));
    assert(os === "linux", `expected data-os=linux, got ${os}`);
  });

  await check("first run is saved to notes.json by the backend", async () => {
    await waitFor("notes.json", async () => notesOnDisk().includes("This is Oxide"));
  });

  await check("a note typed in the composer reaches the disk", async () => {
    await s.click("#composer-input");
    await s.type("#composer-input", "Typed in the desktop app" + ENTER);
    await waitFor("card", () => s.exec<boolean>(`return document.body.innerText.includes("Typed in the desktop app")`));
    await waitFor("save", async () => notesOnDisk().includes("Typed in the desktop app"));
  });

  await check("the global capture shortcut adds the clipboard as a note", async () => {
    const xclip = spawnSync("sh", ["-c", "printf 'Captured from the clipboard' | xclip -selection clipboard"], { timeout: 5000 });
    assert(xclip.status === 0, "xclip failed");
    // focus somewhere else first: the shortcut is global
    await s.exec(`document.activeElement?.blur()`);
    await sleep(300);
    const key = spawnSync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+c"], { timeout: 5000 });
    assert(key.status === 0, "xdotool failed");
    await waitFor(
      "captured card",
      () => s.exec<boolean>(`return document.body.innerText.includes("Captured from the clipboard")`),
      8000
    );
    await waitFor("captured note saved", async () => notesOnDisk().includes("Captured from the clipboard"));
  });

  await check("Settings shows the desktop-only Shortcuts tab and the data folder", async () => {
    await s.key(",", { ctrl: true });
    await waitFor("settings", () => s.exec<boolean>(`return !!document.querySelector(".settings")`));
    const tabs = await s.exec<string[]>(`return [...document.querySelectorAll(".settings-tabs .seg-btn")].map(b => b.textContent)`);
    assert(tabs.join(",") === "General,Shortcuts,Data,About", `tabs were ${tabs.join(",")}`);
    await s.exec(`[...document.querySelectorAll(".settings-tabs .seg-btn")].find(b => b.textContent === "Data").click()`);
    const path = await waitFor("data path", async () => {
      const text = await s.text(".storage-path");
      return text && text !== "…" ? text : null;
    });
    assert(path === dataDir, `storage path shows ${path}`);
  });

  await check("a settings change is written to settings.json", async () => {
    await s.exec(`[...document.querySelectorAll(".settings-tabs .seg-btn")].find(b => b.textContent === "General").click()`);
    await s.exec(
      `[...document.querySelectorAll(".set-row")].find(r => r.textContent.includes("Esc hides the panel")).querySelector(".switch").click()`
    );
    await waitFor("settings.json", async () => {
      const raw = readFileSync(join(dataDir, "settings.json"), "utf8");
      return JSON.parse(raw).hideOnEscape === true;
    });
    await s.key("Escape");
  });

  await check("the snap shortcut moves the window and the spot is saved", async () => {
    const before = await waitFor("window on screen", async () => windowPosition());
    const key = spawnSync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+m"], { timeout: 5000 });
    assert(key.status === 0, "xdotool failed");
    // snap position "left": 12px in from the left edge of the work area
    const after = await waitFor("snapped", async () => {
      const pos = windowPosition();
      return pos && pos.x === 12 ? pos : null;
    });
    assert(after.x !== before.x || after.y !== before.y, `window didn't move from ${JSON.stringify(before)}`);
    await waitFor("saved frame", async () => savedFrame().x === after.x && savedFrame().y === after.y);
  });

  await check("hiding the panel mid-edit saves the open draft", async () => {
    // open the editor on a note and type, without leaving the field
    await s.exec(`
      const card = [...document.querySelectorAll(".card")].find(c => c.textContent.includes("Typed in the desktop app"));
      card.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    `);
    await waitFor("editor", () => s.exec<boolean>(`return !!document.querySelector(".card-edit")`));
    await s.exec(`
      const ta = document.querySelector(".card-edit");
      ta.value = "Typed in the desktop app, then edited";
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    `);
    const hide = spawnSync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+space"], { timeout: 5000 });
    assert(hide.status === 0, "xdotool failed");
    await waitFor("draft saved on hide", async () => notesOnDisk().includes("then edited"), 6000);
    // bring it back for the checks below
    spawnSync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+space"], { timeout: 5000 });
    await waitFor("panel shown again", async () => windowPosition());
    await s.exec(`document.querySelector(".card-edit")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  });
  await check("an edit right before quitting is flushed to disk", async () => {
    await waitFor("list", () => s.exec<boolean>(`return !!document.querySelector("#composer-input")`));
    // add a note and quit before the 350ms save debounce fires
    await s.exec(`
      const ta = document.querySelector("#composer-input");
      ta.value = "Written just before quit";
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    `);
    await s.exec(`
      document.querySelector('[title="Menu"]').click();
    `);
    await s.exec(`[...document.querySelectorAll(".ctxmenu-item")].find(i => i.textContent.includes("Quit Oxide")).click()`);
    await waitFor("quit flush", async () => notesOnDisk().includes("Written just before quit"), 6000);
  });
  await s.end();
  await sleep(500);

  // ---- second launch ------------------------------------------------------
  s = await Session.start();
  await check("notes load back on the next launch", async () => {
    await waitFor("restored notes", () =>
      s.exec<boolean>(`const t = document.body.innerText; return t.includes("then edited") && t.includes("Written just before quit")`)
    );
    assert(existsSync(notesFile + ".bak"), "no launch backup (notes.json.bak)");
  });
  await check("the window reopens where it was saved", async () => {
    const saved = savedFrame();
    assert(typeof saved.x === "number" && typeof saved.y === "number", `no saved position: ${JSON.stringify(saved)}`);
    const pos = await waitFor("window on screen", async () => windowPosition());
    await sleep(500); // nothing may move it after it shows
    const settled = windowPosition() ?? pos;
    assert(
      settled.x === saved.x && settled.y === saved.y,
      `opened at ${settled.x},${settled.y}, saved ${saved.x},${saved.y}`
    );
  });
  await s.end();
} catch (err) {
  failures++;
  log(`✗ aborted: ${(err as Error).message}`);
} finally {
  cleanup();
}

log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
