// Transient status message at the bottom of the panel. A toast can carry
// one action ("Undo"), which keeps it up a little longer and makes it clickable.

import { h } from "./dom";

const TOAST_MS = 1600;
const ACTION_TOAST_MS = 4500;

export interface ToastAction {
  label: string;
  run(): void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function toastEl(): HTMLElement {
  let el = document.querySelector<HTMLElement>(".toast");
  if (!el) {
    el = h("div", "toast");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  return el;
}

const TOAST_GAP = 10;

/** Sit just above the composer (it grows with multi-line input), or near the
 *  bottom of the panel when the composer is hidden (Settings). In web mode the
 *  panel doesn't fill the window, so the window bottom is no anchor. */
function placeToast(el: HTMLElement): void {
  const composer = document.querySelector(".composer")?.getBoundingClientRect();
  const panel = document.querySelector(".panel")?.getBoundingClientRect();
  let bottom: number | null = null;
  if (composer && composer.height > 0) bottom = window.innerHeight - composer.top + TOAST_GAP;
  else if (panel && panel.height > 0) bottom = window.innerHeight - panel.bottom + 2 * TOAST_GAP;
  el.style.bottom = bottom === null ? "" : Math.max(TOAST_GAP, Math.round(bottom)) + "px";
  if (panel && panel.width > 0) el.style.left = Math.round(panel.left + panel.width / 2) + "px";
}

// keep a showing toast above the composer when it grows (multi-line draft)
// or the window is resized
let follower: ResizeObserver | null = null;
function followLayout(el: HTMLElement): void {
  if (typeof ResizeObserver === "undefined") return;
  follower ??= new ResizeObserver(() => {
    if (el.classList.contains("show")) placeToast(el);
  });
  // re-attach every time: the composer is rebuilt when the list view mounts
  follower.disconnect();
  for (const sel of [".composer", ".panel"]) {
    const target = document.querySelector(sel);
    if (target) follower.observe(target);
  }
}

export function hideToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  document.querySelector(".toast")?.classList.remove("show");
}

export function toast(message: string, action?: ToastAction): void {
  const shown = toastEl();
  shown.replaceChildren(h("span", "toast-text", message));
  shown.classList.toggle("has-action", !!action);
  if (action) {
    const btn = h("button", "toast-action", action.label);
    btn.addEventListener("mousedown", (e) => e.stopPropagation(), true);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideToast();
      action.run();
    });
    shown.appendChild(btn);
  }
  placeToast(shown);
  followLayout(shown);
  // restart animation
  shown.classList.remove("show");
  void shown.offsetWidth;
  shown.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => shown.classList.remove("show"), action ? ACTION_TOAST_MS : TOAST_MS);
}
