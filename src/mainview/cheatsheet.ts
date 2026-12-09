// Keyboard cheat sheet: press ? (or ⋯ → Keyboard shortcuts) for an overlay
// listing every key. Esc, ?, or a click outside the card closes it.

import { displayAccelerator } from "./accelerator";
import { h, panelEl } from "./dom";
import { isDesktop } from "./platform";
import { store } from "./store";

const PANEL_KEYS: [string, string][] = [
  ["↑ ↓", "Move between notes · Shift extends"],
  ["Alt ↑ ↓", "Move the selected notes"],
  ["Space", "Mark done / not done"],
  ["Enter", "Edit the selected note"],
  ["Ctrl C", "Copy · Ctrl Alt C copies as a list"],
  ["Ctrl A", "Select all visible notes"],
  ["Ctrl D", "Duplicate"],
  ["Ctrl I", "Mark important"],
  ["Ctrl M", "Merge selected notes"],
  ["Ctrl E", "Archive"],
  ["Del", "Move to Trash"],
  ["Ctrl Z", "Undo delete or archive"],
  ["Ctrl 1–9", "Jump to a section"],
  ["/ or Ctrl F", "Search"],
  ["Ctrl ,", "Settings"],
  ["?", "This cheat sheet"],
];

const COMPOSER_KEYS: [string, string][] = [
  ["Enter", "Add the note"],
  ["Shift Enter", "New line"],
  ["Ctrl Shift Enter", "Add one note per line"],
];

let overlay: HTMLElement | null = null;

export function isCheatSheetOpen(): boolean {
  return overlay !== null;
}

export function closeCheatSheet(): void {
  if (!overlay) return;
  const leaving = overlay;
  overlay = null;
  leaving.classList.remove("show");
  setTimeout(() => leaving.remove(), 180);
}

function group(title: string, rows: [string, string][]): HTMLElement[] {
  const nodes: HTMLElement[] = [h("div", "keys-group", title)];
  for (const [keys, what] of rows) {
    const row = h("div", "keys-row");
    const kbd = h("span", "keys-kbd");
    for (const part of keys.split(" ")) kbd.appendChild(h("kbd", undefined, part));
    row.appendChild(kbd);
    row.appendChild(h("span", "keys-what", what));
    nodes.push(row);
  }
  return nodes;
}

function globalKeys(): [string, string][] {
  const s = store.settings.shortcuts;
  const rows: [string, string][] = [];
  const add = (acc: string, what: string) => {
    if (acc) rows.push([displayAccelerator(acc).replace(/\+/g, " "), what]);
  };
  add(s.togglePanel, "Show / hide Oxide");
  add(s.captureClipboard, "Capture the clipboard");
  add(s.snapWindow, "Snap to position");
  if (s.doubleShiftCapture) {
    const key = s.doubleTapKey === "ctrl" ? "Ctrl" : s.doubleTapKey === "alt" ? "Alt" : "Shift";
    rows.push([`${key} ${key}`, "Capture the selection (Windows)"]);
  }
  return rows;
}

export function toggleCheatSheet(): void {
  if (overlay) {
    closeCheatSheet();
    return;
  }
  const panel = panelEl();
  if (!panel) return;
  const backdrop = h("div", "keys-overlay");
  const card = h("div", "keys-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Keyboard shortcuts");
  const head = h("div", "keys-head");
  head.appendChild(h("div", "keys-title", "Keyboard shortcuts"));
  const close = h("button", "iconbtn keys-close", "×");
  close.title = "Close (Esc)";
  close.addEventListener("click", closeCheatSheet);
  head.appendChild(close);
  card.appendChild(head);
  const body = h("div", "keys-body");
  body.append(...group("In the list", PANEL_KEYS), ...group("In the composer", COMPOSER_KEYS));
  if (isDesktop) body.append(...group("Anywhere", globalKeys()));
  card.appendChild(body);
  backdrop.appendChild(card);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) closeCheatSheet();
  });
  panel.appendChild(backdrop);
  overlay = backdrop;
  requestAnimationFrame(() => backdrop.classList.add("show"));
}
