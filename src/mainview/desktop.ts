// The desktop bridge: OxideDesktopApi on top of Tauri's IPC. The commands
// and events live in src-tauri/src/commands.rs and lib.rs; their names are
// pinned in src/shared/ipc.ts.
//
// Only loaded behaviour-wise inside the desktop app (isTauri()); the plain
// website never calls into it.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CMD,
  EVT,
  type AppInfo,
  type CapturePayload,
  type DesktopEvent,
  type DisplayInfo,
  type OxideDesktopApi,
  type SaveSettingsResult,
} from "../shared/ipc";
import type { OxideSettings } from "../shared/types";

/** One-way call: errors are logged, never thrown at the caller. */
function send(cmd: string, args?: Record<string, unknown>): void {
  invoke(cmd, args).catch((err: unknown) => console.error(`[oxide] ${cmd} failed`, err));
}

function subscribe<T>(event: string, cb: (payload: T) => void): void {
  listen<T>(event, (e) => cb(e.payload)).catch((err: unknown) =>
    console.error(`[oxide] listen ${event} failed`, err)
  );
}

function createDesktopApi(): OxideDesktopApi {
  return {
    loadState: () => invoke<string | null>(CMD.loadState),
    saveState: (json) => invoke<boolean>(CMD.saveState, { json }),
    copyText: (text) => invoke<boolean>(CMD.copyText, { text }),
    loadSettings: () => invoke<OxideSettings>(CMD.loadSettings),
    saveSettings: (settings) => invoke<SaveSettingsResult>(CMD.saveSettings, { settings }),
    exportNotes: (json) => invoke<boolean>(CMD.exportNotes, { json }),
    importNotes: () => invoke<string | null>(CMD.importNotes),
    listDisplays: () => invoke<DisplayInfo[]>(CMD.listDisplays),
    appInfo: () => invoke<AppInfo>(CMD.appInfo),
    hideWindow: () => send(CMD.hideWindow),
    quitApp: () => send(CMD.quitApp),
    flushDone: () => send(CMD.flushDone),
    openExternal: (url) => send(CMD.openExternal, { url }),
    openDataDir: () => send(CMD.openDataDir),
    pillShrink: (width, height) => send(CMD.pillShrink, { width, height }),
    pillRestore: () => send(CMD.pillRestore),
    windowDragStart: () => send(CMD.windowDragStart),
    windowDragEnd: () => send(CMD.windowDragEnd),
    windowResizeStart: () => send(CMD.windowResizeStart),
    windowResizeEnd: () => send(CMD.windowResizeEnd),
    debug: (text) => send(CMD.debugLog, { text }),
    onCapture: (cb) => subscribe<CapturePayload>(EVT.capture, cb),
    on: (event: DesktopEvent, cb) => subscribe<unknown>(EVT[event], () => cb()),
  };
}

/** The desktop API, or null when running as a plain website. */
export const desktopApi: OxideDesktopApi | null = isTauri() ? createDesktopApi() : null;
