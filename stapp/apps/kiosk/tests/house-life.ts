import assert from "node:assert/strict";
import { createLife, cropPhases, fallbackStages, lifeCycleSeconds, sampleLife } from "../src/scenes/house/life";
import { createSite } from "../src/scenes/house/site";
import {
  activityLabel,
  createPlan,
  property,
  type Job,
  type Room,
  center,
  doors,
  doorTo,
  readingSeat,
  roomDepth,
  roomWidth,
  type DroidActivity,
  type RoomId,
} from "../src/scenes/house/plan";

type Frame = ReturnType<typeof sampleLife>;
const near = (a: number, b: number, margin = 1e-6) =>
  assert.ok(Math.abs(a - b) <= margin, `${a} differs from ${b}`);
const angleDistance = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const edge = (a: RoomId, b: RoomId) => [a, b].sort().join("/");
function worldDistance(a: Frame, b: Frame, locate = center) {
  const ca = locate(a.room),
    cb = locate(b.room);
  return Math.hypot(ca.x + a.x - cb.x - b.x, ca.z + a.z - cb.z - b.z);
}
const destinations: Partial<Record<DroidActivity, [RoomId, number, number, number]>> = {
  sitting: ["reading", readingSeat.x, readingSeat.z, -0.32],
  reading: ["reading", readingSeat.x, readingSeat.z, -0.32],
  working: ["workroom", 1.7, -0.45, 2.18],
  drinking: ["kitchen", -1.9, 0.6, 0.18],
  chilling: ["patio", 1.95, -0.65, 0.03],
  charging: ["charging", -1.7, -0.8, 0],
  planting: ["greenhouse", -2, 0.65, 2.64],
  harvesting: ["greenhouse", -2, 0.65, 2.64],
};
// Solid floor footprints next to the aisles, in [left, right, back, front] order.
// Seating and the open dock are intentionally accessible to the droid.
const fixtures: Partial<Record<RoomId, [number, number, number, number][]>> = {
  greenhouse: [
    [-3.32, -0.8, -2.03, -0.25],
    [1.05, 3.49, -2.13, -1.15],
    [-3.45, -2.09, 1.48, 2.16],
  ],
  patio: [[-2.65, -1.67, -0.31, 0.67]],
  kitchen: [
    [-3.83, -0.99, -2.73, -1.53],
    [2.12, 3.84, -2.74, -1.47],
    [1.76, 3.1, 0.85, 1.59],
  ],
  workroom: [
    [-3.6, -1.21, -2.68, -1.53],
    [0.78, 3.58, -2.12, -0.88],
  ],
  charging: [[1.12, 3.38, -2.8, -1.92]],
  reading: [[-3.43, -1.45, -2.65, -1.96]],
};

const activities = new Set<DroidActivity>();
const crossings = new Set<string>();
const step = 0.025;
let before = sampleLife(0);
for (let t = step; t <= lifeCycleSeconds + step; t += step) {
  const now = sampleLife(t);
  activities.add(now.activity);
  assert.ok(Math.abs(now.x) <= roomWidth / 2 && Math.abs(now.z) <= roomDepth / 2);
  assert.ok(now.progress >= 0 && now.progress < 1);
  assert.ok(now.seconds >= 0);
  for (const [left, right, back, front] of fixtures[now.room] ?? []) {
    assert.ok(
      now.x < left || now.x > right || now.z < back || now.z > front,
      `Path enters a fixture in ${now.room} at ${t}`,
    );
  }
  // The maximum running speed is 2.65 units per second, including through doorways.
  assert.ok(worldDistance(before, now) <= 2.651 * step, `Position jumped at ${t}`);
  assert.ok(angleDistance(before.yaw, now.yaw) < 0.32, `Heading jumped at ${t}`);
  if (before.activity === now.activity) {
    near(now.seconds - before.seconds, step);
    assert.ok(now.progress > before.progress);
  }
  const station = destinations[now.activity];
  if (station) {
    assert.equal(now.room, station[0]);
    near(now.x, station[1]);
    near(now.z, station[2]);
    near(angleDistance(now.yaw, station[3]), 0);
  }
  if (before.room !== now.room) {
    const crossing = edge(before.room, now.room);
    assert.ok(
      doors.some(([a, b]) => edge(a, b) === crossing),
      crossing,
    );
    crossings.add(crossing);
    let lo = t - step,
      hi = t;
    for (let pass = 0; pass < 30; pass++) {
      const mid = (lo + hi) / 2;
      if (sampleLife(mid).room === before.room) lo = mid;
      else hi = mid;
    }
    for (const [frame, room, neighbor] of [
      [sampleLife(lo), before.room, now.room],
      [sampleLife(hi), now.room, before.room],
    ] as const) {
      const threshold = doorTo(room, neighbor);
      near(frame.x, threshold.x);
      near(frame.z, threshold.z);
    }
  }
  before = now;
}
assert.deepEqual(
  [...activities].sort(),
  Object.keys(activityLabel)
    .filter((activity) => activity !== "building")
    .sort(),
);
assert.deepEqual([...crossings].sort(), doors.map(([a, b]) => edge(a, b)).sort());
assert.ok(lifeCycleSeconds < 4 * 60);
const start = sampleLife(0),
  last = sampleLife(lifeCycleSeconds - 1e-8);
assert.equal(start.activity, "sitting");
near(worldDistance(start, last), 0);
near(angleDistance(start.yaw, last.yaw), 0);
// Reloads, clock jumps and pre-epoch samples resolve to the same position in the cycle.
for (const seconds of [-27.42, 0, 3.065, 91.25, 1_800_000_000.75]) {
  const original = sampleLife(seconds);
  const later = sampleLife(seconds + 9 * lifeCycleSeconds);
  assert.equal(later.activity, original.activity);
  assert.equal(later.room, original.room);
  near(worldDistance(original, later), 0);
  near(later.seconds, original.seconds);
  near(later.cropSize, original.cropSize);
  assert.equal(later.carryingHarvest, original.carryingHarvest);
  assert.equal(later.harvestOnDish, original.harvestOnDish);
}

// Discover the actual transfer times from the rendered schedule, without fixing their Unix offsets.
function timeIn(activity: DroidActivity, phase: number) {
  for (let t = 0; t < lifeCycleSeconds; t += 0.125) {
    const frame = sampleLife(t);
    if (frame.activity === activity && frame.seconds > 0) {
      return t - frame.seconds + (frame.seconds / frame.progress) * phase;
    }
  }
  throw new Error(`Missing stage ${activity}`);
}
const planted = timeIn("planting", cropPhases.plant);
const picked = timeIn("harvesting", cropPhases.pick);
const deposited = timeIn("idle", cropPhases.deposit);
const meal = timeIn("drinking", cropPhases.meal);
let size = 0;
const carryRooms = new Set<RoomId>();
for (let t = 0; t < 2 * lifeCycleSeconds; t += 0.125) {
  const frame = sampleLife(t);
  const phase = t % lifeCycleSeconds;
  assert.equal(frame.carryingHarvest, phase >= picked && phase < deposited);
  assert.equal(frame.harvestOnDish, phase >= deposited || phase < meal);
  if (frame.carryingHarvest && frame.activity === "walking") carryRooms.add(frame.room);
  if (phase < planted || phase >= picked) assert.equal(frame.cropSize, 0);
  else assert.ok(frame.cropSize >= size && frame.cropSize > 0 && frame.cropSize <= 1);
  size = frame.cropSize;
}
assert.deepEqual([...carryRooms], ["greenhouse", "kitchen"]);
assert.ok(sampleLife(timeIn("working", 0.5)).cropSize > sampleLife(timeIn("drinking", 0.5)).cropSize);
assert.equal(sampleLife(picked - 0.001).cropSize, 1);

const shed: Room = {
  id: "shed",
  name: "Potting shed",
  col: -2,
  row: 0,
  kind: "extension",
  openAir: true,
  ink: "#2c573e",
  paper: "#d3e2be",
  floor: "#846341",
  wall: "#957441",
  purpose: { x: 1.55, z: -0.8, yaw: 0.4, activity: "using", label: "Sorting garden tools" },
  stages: [
    { label: "Pouring footings", seconds: 4 },
    { label: "Fitting the roof", seconds: 5 },
    { label: "Hanging tools", seconds: 6 },
  ],
  parts: [
    { shape: "box", position: [-2, 0.2, -2], size: [1, 0.4, 1], color: "#886644", stage: 0 },
    { shape: "cylinder", position: [-2, 1.3, -2], size: [0.3, 1.8, 0.3], color: "#555544", stage: 1 },
    { shape: "sphere", position: [-2, 2.4, -2], size: [0.4, 0.4, 0.4], color: "#ffeedd", stage: 2, emissive: true },
  ],
};
const expanded = createPlan({
  version: 1,
  rooms: [...property.rooms, shed],
  doors: [...property.doors, ["garden", "shed"]],
});
const newLife = createLife(expanded);
const budget = 12 + 6 * expanded.rooms.length;
const duration = shed.stages!.reduce((sum, s) => sum + s.seconds, 0);

// Check requests made at a station, during a walk and around the routine's seam.
for (const startedAt of [1, 28.125, 79.25, 131.375, lifeCycleSeconds - 0.125]) {
  const designing: Job = { id: "test-build", phase: "designing", startedAt };
  const buildAt = startedAt + 95,
    clearAt = buildAt + 2 * budget + duration + 10;
  const building: Job = {
    ...designing,
    phase: "building",
    target: "shed",
    buildAt,
    clearAt,
    newRooms: ["shed"],
    newRoom: true,
  };
  const origin = sampleLife(startedAt);
  near(worldDistance(origin, sampleLife(startedAt, designing)), 0);
  const design = sampleLife(buildAt - 0.01, designing);
  assert.equal(design.room, "workroom");
  assert.equal(design.activity, "working");
  assert.match(design.label!, /Designing/);
  const switchFrame = newLife.sample(buildAt, building);
  near(worldDistance(design, switchFrame, expanded.center), 0);
  const stages = new Set<string>();
  let reachedGarden = false,
    firstUse = false;
  const step = 0.125;
  let previous = sampleLife(startedAt, designing);
  for (let t = startedAt + step; t <= clearAt + 0.25; t += step) {
    const frame = t < buildAt ? sampleLife(t, designing) : newLife.sample(t, t < clearAt ? building : null);
    assert.ok(
      worldDistance(frame, previous, expanded.center) <= 2.651 * step,
      `Job teleported at ${t - startedAt}`,
    );
    if (frame.room !== previous.room) assert.ok(expanded.neighbors(previous.room).includes(frame.room));
    if (t >= buildAt && frame.room === "garden") reachedGarden = true;
    if (frame.activity === "building") {
      assert.equal(frame.room, "shed");
      assert.ok(reachedGarden);
      stages.add(frame.label!);
    }
    if (frame.construction) {
      assert.equal(frame.construction.target, "shed");
      assert.ok(frame.construction.stage >= 0 && frame.construction.stage < 3);
    }
    if (frame.room === shed.id && frame.label === shed.purpose!.label) firstUse = true;
    previous = frame;
  }
  assert.ok(firstUse);
  for (const stage of shed.stages!) assert.ok(stages.has(stage.label));
  for (const t of [buildAt, buildAt + budget + 3.25, clearAt - 0.5, clearAt]) {
    const fresh = createLife(expanded);
    assert.deepEqual(fresh.sample(t, { ...building }), newLife.sample(t, building));
  }
  assert.deepEqual(newLife.sample(clearAt, building), newLife.sample(clearAt));
}
let visits = 0;
for (let t = 0; t < newLife.cycleSeconds; t += 0.125) {
  const f = newLife.sample(t);
  if (f.room === "shed" && f.label === shed.purpose!.label) visits++;
}
assert.ok(visits >= 80, "ST keeps using the completed addition on later days");

// Existing model revisions without declared stages also receive staged work.
const renovate: Job = {
  id: "repair",
  phase: "building",
  target: "workroom",
  startedAt: 1,
  buildAt: 100,
  newRooms: [],
};
const stageStart = renovate.buildAt! + 12 + 6 * property.rooms.length;
assert.equal(sampleLife(stageStart + 4.5, renovate).label, fallbackStages[1].label);
assert.equal(sampleLife(stageStart + 16.01, renovate).activity, "using");

const site = createSite(shed);
const components = site.model.children[0].children.filter((part) => part.type === "Mesh");
site.setConstruction(0);
assert.ok(components.every((part) => !part.visible));
site.setConstruction(1.5);
assert.ok(components[0].visible && components[1].visible && !components[2].visible);
near(components[1].scale.y, 1.8 * 0.5);
site.setConstruction(Infinity);
assert.ok(components.every((part) => part.visible));
assert.ok(!site.model.children[1].visible, "Temporary trestles clear after assembly");
site.dispose();
console.log(
  "House routine, crop delivery, connected expansion, staged assembly and job/refresh continuity passed.",
);
