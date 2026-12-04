import { expect, test } from "bun:test";
import { DoneCloser, type CloseDoneResult } from "./done-closer";

const quiet = () => {
  const lines: unknown[][] = [];
  return { lines, log: { log: (...args: unknown[]) => void lines.push(args), warn: (...args: unknown[]) => void lines.push(args) } };
};

test("a slow sweep is not started twice", async () => {
  let finish!: (value: CloseDoneResult) => void;
  let calls = 0;
  const { log } = quiet();
  const closer = new DoneCloser(() => ++calls === 1 ? new Promise((resolve) => { finish = resolve; })
    : Promise.resolve({ closed: [], due: 0, waiting: 0 }), 60_000, log);
  const first = closer.run();
  expect(closer.run()).toBe(first);
  finish({ closed: [], due: 0, waiting: 0 });
  await first;
  await closer.run();
  expect(calls).toBe(2);
});

test("closings are logged and a failed sweep does not stop later ones", async () => {
  const { lines, log } = quiet();
  const results = [Promise.reject(new Error("hc unavailable")), Promise.resolve({ closed: ["a", "b"], due: 5, waiting: 1 })];
  const closer = new DoneCloser(() => results.shift()!, 60_000, log);
  await closer.run();
  await closer.run();
  expect(lines).toEqual([
    ["Could not close done conversations:", "hc unavailable"],
    ["Closed 2 idle terminal(s) of done conversations (3 left)."],
  ]);
});
