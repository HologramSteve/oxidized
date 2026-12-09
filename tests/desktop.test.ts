import { expect, test } from "bun:test";
import { orderedSender } from "../src/mainview/desktop";

test("window-motion commands reach the backend in order, one at a time", async () => {
  const log: string[] = [];
  const pending: (() => void)[] = [];
  // the first command is slow, as a drag start can be while the backend sets up
  const send = orderedSender(
    (cmd) =>
      new Promise<void>((resolve) => {
        log.push(`start ${cmd}`);
        pending.push(() => {
          log.push(`done ${cmd}`);
          resolve();
        });
      })
  );
  send("drag_start");
  send("drag_end");
  await Bun.sleep(5);
  expect(log).toEqual(["start drag_start"]); // the end waits for the start
  pending.shift()!();
  await Bun.sleep(5);
  pending.shift()!();
  await Bun.sleep(5);
  expect(log).toEqual(["start drag_start", "done drag_start", "start drag_end", "done drag_end"]);
});

test("a failing command doesn't block the ones behind it", async () => {
  const ran: string[] = [];
  const quiet = console.error;
  console.error = () => {};
  try {
    const send = orderedSender(async (cmd) => {
      ran.push(cmd);
      if (cmd === "pill_shrink") throw new Error("no window");
    });
    send("pill_shrink");
    send("pill_restore");
    await Bun.sleep(5);
    expect(ran).toEqual(["pill_shrink", "pill_restore"]);
  } finally {
    console.error = quiet;
  }
});
