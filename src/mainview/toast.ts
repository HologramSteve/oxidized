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
  // restart animation
  shown.classList.remove("show");
  void shown.offsetWidth;
  shown.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => shown.classList.remove("show"), action ? ACTION_TOAST_MS : TOAST_MS);
}
