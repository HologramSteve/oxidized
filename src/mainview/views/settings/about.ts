// Settings → About: what this is, which version, where to find more.

import { h } from "../../dom";
import { LOGO_DARK, LOGO_LIGHT } from "../../logo";
import { platform } from "../../platform";
import { env } from "../../store";
import { isNewerVersion } from "../../version";
import { actionRow } from "../controls";

const GITHUB_URL = "https://github.com/HologramSteve/oxidized";
const RELEASES_URL = `${GITHUB_URL}/releases/latest`;
const LATEST_API = "https://api.github.com/repos/HologramSteve/oxidized/releases/latest";

/**
 * "Check for updates": one request to GitHub, only when clicked — Oxide never
 * phones home on its own.
 */
function updateRow(): HTMLElement {
  let latestUrl = RELEASES_URL;
  let state: "idle" | "checking" | "newer" = "idle";
  const row = actionRow("Updates", `You're on v${env.version}`, "Check", () => void check());
  const sub = row.querySelector("small")!;
  const btn = row.querySelector("button")!;
  const check = async () => {
    if (state === "checking") return;
    if (state === "newer") {
      platform.openExternal(latestUrl);
      return;
    }
    state = "checking";
    btn.textContent = "Checking…";
    try {
      const res = await fetch(LATEST_API, { headers: { Accept: "application/vnd.github+json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const release = (await res.json()) as { tag_name?: string; html_url?: string };
      const tag = release.tag_name ?? "";
      if (isNewerVersion(tag, env.version)) {
        state = "newer";
        latestUrl = release.html_url || RELEASES_URL;
        sub.textContent = `${tag} is available (you have v${env.version})`;
        btn.textContent = "Download";
        btn.classList.add("primary");
        return;
      }
      sub.textContent = `v${env.version} is the latest version`;
    } catch (err) {
      console.error("[oxide] update check failed", err);
      sub.textContent = "Couldn't reach GitHub — try again later";
    }
    state = "idle";
    btn.textContent = "Check";
  };
  return row;
}
const X_URL = "https://x.com/deepseekailover";

export function aboutRows(): HTMLElement[] {
  const hero = h("div", "info-hero");
  const mark = h("div", "info-mark");
  for (const [src, cls] of [
    [LOGO_LIGHT, "logo-light"],
    [LOGO_DARK, "logo-dark"],
  ] as const) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "oxidized logo";
    img.className = cls;
    img.draggable = false;
    mark.appendChild(img);
  }
  hero.appendChild(mark);
  hero.appendChild(h("div", "info-logo", "oxidized"));
  hero.appendChild(h("div", "info-version", `v${env.version} · open source`));
  hero.appendChild(
    h(
      "div",
      "info-desc",
      "A floating, keyboard-first scratchpad for scattered AI work. Double-tap to capture text from anywhere, stage prompts, copy batches as lists."
    )
  );

  const linkRow = (title: string, sub: string, url: string) =>
    actionRow(title, sub, "Open", () => platform.openExternal(url));

  return [
    hero,
    updateRow(),
    h("div", "set-group", "Links"),
    linkRow("GitHub", "Source code, issues and releases", GITHUB_URL),
    linkRow("X / Twitter", "Follow the developer", X_URL),
    h(
      "div",
      "set-note",
      "Built with Rust + Tauri. Inspired by Copper by shadcn. Everything stays on your machine."
    ),
  ];
}
