import { afterAll, expect, test } from "bun:test";

// The planner frame's addresses are resolved against the console's own origin.
const original = Object.getOwnPropertyDescriptor(globalThis, "location");
Object.defineProperty(globalThis, "location", {
  configurable: true,
  writable: true,
  value: new URL("https://st.invalid/planner/tasks"),
});
const { agentsComposePath } = await import("./Planner");
afterAll(() => {
  if (original) Object.defineProperty(globalThis, "location", original);
  else Reflect.deleteProperty(globalThis, "location");
});

test("a planner task opens only S.T.'s New conversation page with its project and message", () => {
  const prompt = "Planner task: Fix it\nTask ID: a&b=c";
  const query = new URLSearchParams({ compose: "1", project: "p1", prompt, other: "x" });
  const path = agentsComposePath("/agents?" + query);
  const url = new URL(path!, "https://st.invalid");
  expect(url.pathname).toBe("/agents");
  expect([...url.searchParams]).toEqual([["compose", "1"], ["project", "p1"], ["prompt", prompt]]);
  expect(agentsComposePath("/agents?compose=1")).toBe("/agents?compose=1");
  for (const value of [
    "/agents",
    "/agents?project=p1",
    "/agents/x?compose=1",
    "//evil.invalid/agents?compose=1",
    "https://evil.invalid/agents?compose=1",
    "/planner/tasks?compose=1",
    42,
    null,
  ])
    expect(agentsComposePath(value)).toBeNull();
});
