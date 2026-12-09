// Keyboard navigation and shortcuts inside the panel.

import {
  archiveNotes,
  copyNotes,
  deleteNotes,
  duplicateNotes,
  jumpToSection,
  mergeNotes,
  moveNotesBy,
  navigateTo,
  openSettings,
  startEditing,
  toggleDone,
  toggleImportant,
  undo,
} from "./actions";
import { closeCheatSheet, isCheatSheetOpen, toggleCheatSheet } from "./cheatsheet";
import { isComposing, isTextField } from "./dom";
import { isConfirmOpen } from "./confirm";
import { handleMenuKey } from "./menu";
import { isDesktop, platform } from "./platform";
import { flushState, store } from "./store";
import { invalidate } from "./render";
import {
  clearSelection,
  focusFirstVisible,
  moveFocus,
  selectAllVisible,
  targetIds,
} from "./selection";
import { ui } from "./ui";

function focusField(id: string): void {
  document.getElementById(id)?.focus();
}

function onKeyDown(e: KeyboardEvent): void {
  // autofill and some IMEs dispatch keydown events without a key
  if (ui.pill || !e.key || isComposing(e)) return;
  // an open menu owns the keyboard: nothing may act on the list behind it
  if (handleMenuKey(e)) return;

  const inField = isTextField(e.target);
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  if (mod && !e.shiftKey && key === "z") {
    if (inField) return; // text fields keep their own undo
    e.preventDefault();
    undo();
    return;
  }

  // Esc dismisses the cheat sheet before it does anything else
  if (isCheatSheetOpen()) {
    if (e.key === "Escape" || e.key === "?") {
      e.preventDefault();
      closeCheatSheet();
    }
    return;
  }

  if (ui.view !== "list") {
    if (e.key === "Escape") navigateTo("list");
    return;
  }

  // global-ish shortcuts that work anywhere in the panel
  if (mod && key === "f") {
    e.preventDefault();
    focusField("search");
    return;
  }

  if (inField) return;

  if (e.key === "/") {
    e.preventDefault();
    focusField("search");
    return;
  }

  if (e.key === "?") {
    e.preventDefault();
    toggleCheatSheet();
    return;
  }

  // Ctrl+1…9 jumps to a section (by physical key, so Shift layouts still work)
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (mod && !e.altKey && digit) {
    e.preventDefault();
    jumpToSection(Number(digit[1]) - 1);
    return;
  }

  if (e.key === "Escape") {
    if (ui.selected.size === 0 && ui.focusedId === null) {
      // nothing left to dismiss: optionally tuck the panel away
      if (isDesktop && store.settings.hideOnEscape) {
        void flushState();
        platform.hide();
      }
      return;
    }
    clearSelection();
    invalidate("selection");
    return;
  }

  if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    moveNotesBy(e.key === "ArrowUp" ? -1 : 1);
    return;
  }

  if (e.key === "ArrowDown") {
    e.preventDefault();
    if (!ui.focusedId) focusFirstVisible();
    else moveFocus(1, e.shiftKey);
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    moveFocus(-1, e.shiftKey);
    return;
  }

  const ids = targetIds();
  if (ids.length === 0) {
    // typing with nothing selected: jump to composer
    if (e.key.length === 1 && !mod && !e.altKey) focusField("composer-input");
    return;
  }

  if (e.key === " ") {
    e.preventDefault();
    toggleDone(ids);
  } else if (e.key === "Enter") {
    e.preventDefault();
    startEditing(ids[0]);
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    deleteNotes(ids);
  } else if (mod && e.altKey && key === "c") {
    e.preventDefault();
    void copyNotes(ids, "numbered");
  } else if (mod && key === "c") {
    e.preventDefault();
    void copyNotes(ids, "plain");
  } else if (mod && key === "a") {
    e.preventDefault();
    selectAllVisible();
  } else if (mod && key === "m") {
    e.preventDefault();
    mergeNotes(ids);
  } else if (mod && key === "d") {
    e.preventDefault();
    duplicateNotes(ids);
  } else if (mod && key === "i") {
    e.preventDefault();
    toggleImportant(ids);
  } else if (mod && key === "e") {
    e.preventDefault();
    archiveNotes(ids);
  }
}

/**
 * Browser accelerators that make no sense in the desktop panel (reload,
 * print, find-in-page, view source, …). The webview would otherwise act on
 * them and e.g. reload the panel mid-edit.
 */
function isBrowserAccelerator(e: KeyboardEvent): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (e.key === "F5" || e.key === "F3" || e.key === "F7" || e.key === "F12") return true;
  if (mod && (key === "r" || key === "p" || key === "g" || key === "j" || key === "u" || key === "s")) {
    return true;
  }
  if (mod && e.shiftKey && (key === "i" || key === "c" || key === "j")) return !isTextField(e.target);
  return false;
}

export function initKeyboard(): void {
  document.addEventListener("keydown", onKeyDown);
  // Settings opens from anywhere — even inside the composer or an editor,
  // whose own key handlers stop propagation
  window.addEventListener(
    "keydown",
    (e) => {
      if (!ui.pill && !isConfirmOpen() && (e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        e.stopPropagation();
        openSettings();
      }
    },
    true
  );
  if (isDesktop) {
    window.addEventListener(
      "keydown",
      (e) => {
        if (isBrowserAccelerator(e)) e.preventDefault();
      },
      true
    );
  }
}
