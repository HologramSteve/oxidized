// Save ordering of the view's persisted state (store.ts), with the platform
// mocked out: saves must never overlap, and a flush must not report done
// while an earlier save is still on its way to disk.

import { beforeEach, describe, expect, mock, test } from "bun:test";

interface Pending {
  json: string;
  resolve(ok: boolean): void;
}
const calls: Pending[] = [];
let inFlight = 0;
let maxInFlight = 0;
const settingsCalls: { settings: unknown; resolve(): void }[] = [];

mock.module("../src/mainview/platform", () => {
  const platform = {
    isDesktop: true,
    saveState(json: string) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<boolean>((resolve) => {
        calls.push({
          json,
          resolve: (ok) => {
            inFlight--;
            resolve(ok);
          },
        });
      });
    },
    saveSettings(settings: unknown) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const snapshot = JSON.parse(JSON.stringify(settings));
      return new Promise((resolve) => {
        settingsCalls.push({
          settings: snapshot,
          resolve: () => {
            inFlight--;
            resolve({ togglePanelOk: true, captureClipboardOk: true, snapWindowOk: true });
          },
        });
      });
    },
  };
  return { platform, isDesktop: true };
});
mock.module("../src/mainview/toast", () => ({ toast() {}, hideToast() {} }));
mock.module("../src/mainview/sounds", () => ({ setSoundsEnabled() {}, sounds: {} }));

const { flushState, persist, store, updateSettings } = await import("../src/mainview/store");

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  // drain anything a previous test left behind
  while (calls.length || settingsCalls.length) {
    calls.splice(0).forEach((c) => c.resolve(true));
    settingsCalls.splice(0).forEach((c) => c.resolve());
    await tick();
  }
  inFlight = 0;
  maxInFlight = 0;
});

describe("notes saving", () => {
  test("a flush waits for the save already in flight, then writes the newest state", async () => {
    store.state = { sections: [], activeSectionId: "first" };
    persist();
    const first = flushState(); // e.g. the debounce timer fired
    await tick();
    expect(calls.length).toBe(1);

    // a newer edit, then a flush (blur / hide / quit) while save #1 is still pending
    store.state = { sections: [], activeSectionId: "second" };
    persist();
    let flushed = false;
    const second = flushState().then(() => (flushed = true));
    await tick();
    // never two saves at once: their order on the backend is not guaranteed
    expect(maxInFlight).toBe(1);
    expect(flushed).toBe(false);

    calls.shift()!.resolve(true);
    await first;
    await tick();
    expect(calls.length).toBe(1);
    expect(JSON.parse(calls[0].json).activeSectionId).toBe("second");
    expect(flushed).toBe(false);
    calls.shift()!.resolve(true);
    await second;
    expect(flushed).toBe(true);
  });

  test("the quit flush does not report done while a save is still pending", async () => {
    store.state = { sections: [], activeSectionId: "a" };
    persist();
    void flushState(); // debounce timer: save in flight
    await tick();
    expect(calls.length).toBe(1);
    // quit: nothing new to save, but the pending write isn't on disk yet
    let done = false;
    const quit = flushState().then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    // and if that write fails, the quit flush retries it
    calls.shift()!.resolve(false);
    await tick();
    await tick();
    expect(calls.length).toBe(1);
    calls.shift()!.resolve(true);
    await quit;
    expect(done).toBe(true);
  });
});

describe("settings saving", () => {
  test("rapid changes are saved one at a time and the last one wins", async () => {
    updateSettings((s) => (s.sounds = false));
    updateSettings((s) => (s.sounds = true));
    updateSettings((s) => (s.sounds = false));
    await tick();
    expect(maxInFlight).toBe(1);
    const sent: unknown[] = [];
    while (settingsCalls.length) {
      const call = settingsCalls.shift()!;
      sent.push(call.settings);
      call.resolve();
      await tick();
      await tick();
    }
    expect(maxInFlight).toBe(1);
    // two saves: the first change, then the two that piled up behind it
    expect(sent.map((s) => (s as { sounds: boolean }).sounds)).toEqual([false, false]);
    expect(store.settings.sounds).toBe(false);
  });
});
