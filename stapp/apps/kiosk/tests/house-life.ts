import assert from "node:assert/strict";
import { Group, Vector3 } from "three";
import { readJob } from "../src/propertyProtocol";
import {
  createHouseWorld,
  createLife,
  cropPhases,
  fallbackStages,
  lifeCycleSeconds,
  sampleLife,
} from "../src/scenes/house/life";
import { createPossession, possessionPose } from "../src/scenes/house/possessions";
import { cameraPassage } from "../src/scenes/house/passage";
import { createSite } from "../src/scenes/house/site";
import { createShell } from "../src/scenes/house/shell";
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
// Every route crosses one physical assembly, at the same position from either room.
const building = new Group();
const shells = property.rooms.map(({id}) => {
  const shell = createShell(id), origin = center(id);
  shell.model.position.set(origin.x, 0, origin.z);
  building.add(shell.model);
  return shell;
});
for (const [a, b] of doors) {
  const matches = building.getObjectsByProperty("name", "door:" + edge(a, b));
  assert.equal(matches.length, 1, "Shared doorway " + edge(a, b));
  const threshold = matches[0].getWorldPosition(new Vector3());
  for (const [from, to] of [[a, b], [b, a]]) {
    const door = doorTo(from, to), origin = center(from);
    near(threshold.x, origin.x + door.x);
    near(threshold.z, origin.z + door.z);
  }
}
for (const shell of shells) shell.dispose();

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
    for (const [time, room, neighbor] of [
      [lo, before.room, now.room],
      [hi, now.room, before.room],
    ] as const) {
      const frame = sampleLife(time);
      const threshold = doorTo(room, neighbor);
      const passage = cameraPassage(property, time, frame, sampleLife);
      assert.equal(passage?.other, neighbor);
      // A seek from either side must put the camera over the very same physical threshold.
      near(passage!.dx * passage!.blend, threshold.x, .002);
      near(passage!.dz * passage!.blend, threshold.z, .002);
      near(frame.x, threshold.x);
      near(frame.z, threshold.z);
    }
  }
  before = now;
}
assert.deepEqual(
  [...activities].sort(),
  Object.keys(activityLabel)
    .filter((activity) => !["building", "fetching", "returning", "watering"].includes(activity))
    .sort(),
);
assert.deepEqual([...crossings].sort(), doors.map(([a, b]) => edge(a, b)).sort());
assert.ok(lifeCycleSeconds >= 45 * 60);
assert.equal(sampleLife(301).activity, "reading");
assert.equal(sampleLife(830).activity, "reading");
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
const drive = createPlan({
  version: 1,
  rooms: [...property.rooms, { ...shed, id: "front-yard", col: 0, row: 2 }],
  doors: [...property.doors, ["kitchen", "front-yard"]],
});
const receipt = {
  id: "receipt", name: "Kettle", item: "enamel-kettle", startedAt: 12340,
  arrivesAt: 12400, unloadedAt: 12411, clearAt: 12480,
};
const dispatch = createHouseWorld({}, drive, [receipt]).life;
const unoccupied = createLife(drive);
assert.deepEqual(dispatch.sample(receipt.startedAt - 1), unoccupied.sample(receipt.startedAt - 1));
assert.equal(dispatch.sample(receipt.arrivesAt - 10).room, "front-yard");
assert.equal(dispatch.sample(receipt.unloadedAt).parcel?.lift, 1);
assert.equal(dispatch.sample(receipt.unloadedAt + 17).parcel?.drop, 1);
assert.deepEqual(dispatch.sample(receipt.clearAt), unoccupied.sample(receipt.clearAt));
for (let t = receipt.startedAt; t < receipt.clearAt; t += 0.125) {
  const a = dispatch.sample(t), b = dispatch.sample(t + 0.125);
  if (a.room !== b.room) assert.ok(drive.neighbors(a.room).includes(b.room));
  assert.ok(worldDistance(a, b, drive.center) < 0.55, "Droid jumped during delivery");
}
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
const tool = {
  id: "can",
  name: "Test can",
  home: { room: "shed", position: [-0.98, 1.606, -1.56], yaw: 0, station: { x: -0.4, z: -1.05, yaw: Math.PI } },
  use: {
    room: "greenhouse",
    station: { x: -2, z: 0.65, yaw: 2.64 },
    activity: "watering",
    label: "Watering vegetables",
    seconds: 10,
  },
  outlet: [0.42, 0.14, 0],
  parts: [{ shape: "cylinder", position: [0.12, -0.1, 0], size: [0.3, 0.4, 0.3], color: "#517f77" }],
} satisfies import("../src/scenes/house/plan").Possession;
const furnished = createPlan({ version: 1, rooms: expanded.rooms, doors: expanded.doors, possessions: [tool] });
const errands = createLife(furnished);
const visibleTool = createPossession(tool);
const routeRooms = new Set<string>();
let pickup = 0,
  drop = 0,
  pours = 0;
let lastItem = possessionPose(tool, errands.sample(0));
let carryingGarden = 0;
const interval = 0.0625;
function itemDistance(a: ReturnType<typeof possessionPose>, b: typeof a) {
  const ca = furnished.center(a.room),
    cb = furnished.center(b.room);
  return Math.hypot(
    ca.x + a.position[0] - cb.x - b.position[0],
    a.position[1] - b.position[1],
    ca.z + a.position[2] - cb.z - b.position[2],
  );
}
for (let t = 0; t < errands.cycleSeconds + interval; t += interval) {
  const frame = errands.sample(t);
  const item = possessionPose(tool, frame);
  if (item.held) {
    routeRooms.add(item.room);
    if (frame.room === "garden" && !carryingGarden) carryingGarden = t;
  } else assert.deepEqual(item.position, tool.home.position);
  if (item.held !== lastItem.held) {
    assert.equal(item.room, "shed");
    assert.equal(frame.activity, item.held ? "fetching" : "returning");
    assert.ok(itemDistance(item, lastItem) < 0.015);
    if (item.held) pickup++;
    else drop++;
  }
  if (frame.activity === "watering") {
    assert.equal(item.room, "greenhouse");
    assert.ok(item.held);
    if (item.flow) pours++;
  }
  visibleTool.draw("shed", frame, Infinity);
  assert.equal(visibleTool.model.visible, item.room === "shed");
  visibleTool.draw("greenhouse", frame, Infinity);
  assert.equal(visibleTool.model.visible, item.room === "greenhouse");
  assert.equal(visibleTool.water.visible, item.flow);
  lastItem = item;
}
visibleTool.dispose();
assert.deepEqual([...routeRooms], ["shed", "garden", "greenhouse"]);
assert.equal(pickup, 1);
assert.equal(drop, 1);
assert.ok(pours > 30);

const interruptedJob: Job = { id: "interrupted", phase: "designing", startedAt: carryingGarden };
const reference = createLife(furnished);
let stowed = false,
  atDesk = false;
for (let t = carryingGarden; t < carryingGarden + budget; t += interval) {
  const f = errands.sample(t, interruptedJob);
  const item = possessionPose(tool, f);
  assert.deepEqual(reference.sample(t, interruptedJob), f);
  if (!item.held) {
    stowed = true;
    assert.equal(item.room, "shed");
  }
  if (f.activity === "working") {
    assert.ok(stowed);
    atDesk = true;
  }
}
assert.ok(atDesk);
const fetchingEpoch = Array.from({ length: Math.ceil(errands.cycleSeconds) }, (_, i) => i).find(
  (t) => errands.sample(t).activity === "fetching",
)!;
for (const t of [fetchingEpoch + 0.13, carryingGarden + 0.31]) {
  const before = possessionPose(tool, errands.sample(t));
  const resumed = possessionPose(tool, createLife(furnished).sample(t, { ...interruptedJob, startedAt: t }));
  near(itemDistance(before, resumed), 0);
}
// The completion timer can land during a normal carrying trip. Before that
// exact frame ST recovers the item from its real shelf and walks to meet the trip.
const clearsWhileCarrying = carryingGarden + 3 * errands.cycleSeconds;
const redepart = clearsWhileCarrying - 2 * budget - duration - 10;
const rejoinJob: Job = {
  id: "return-to-errand",
  phase: "building",
  target: shed.id,
  startedAt: redepart - 95,
  buildAt: redepart,
  clearAt: clearsWhileCarrying,
};
let earlier = possessionPose(tool, errands.sample(redepart, rejoinJob)),
  recovered = false;
for (let t = redepart + interval; t <= clearsWhileCarrying + interval; t += interval) {
  const f = errands.sample(t, t < clearsWhileCarrying ? rejoinJob : null);
  const position = possessionPose(tool, f);
  if (position.held !== earlier.held) {
    assert.equal(position.room, tool.home.room);
    assert.ok(itemDistance(position, earlier) < 0.02);
    recovered ||= position.held;
  }
  assert.ok(itemDistance(position, earlier) < 0.6, "The can jumped during the job's final handoff");
  earlier = position;
}
assert.ok(recovered);
assert.deepEqual(errands.sample(clearsWhileCarrying, rejoinJob), errands.sample(clearsWhileCarrying));
const returnWindow = 2 * budget + 10;
const requirement = {
  id: "abandoned",
  phase: "returning",
  startedAt: 120,
  returnAt: 122,
  clearAt: 122 + returnWindow,
} as const;
assert.deepEqual(readJob(requirement), requirement);
for (const patch of [
  { returnAt: undefined },
  { returnAt: NaN },
  { returnAt: 119 },
  { clearAt: undefined },
  { clearAt: 121 },
])
  assert.equal(readJob({ ...requirement, ...patch }), null);
function firstAfter(start: number, job: Job, match: (f: Frame) => boolean) {
  for (let t = start; t < start + errands.cycleSeconds; t += interval) if (match(errands.sample(t, job))) return t;
  throw new Error("Missing return test stage");
}
const stowing = firstAfter(carryingGarden, interruptedJob, (f) => f.handling?.action === "return");
const normalFetch = fetchingEpoch;
const normalPour = firstAfter(
  0,
  { id: "future", phase: "designing", startedAt: 1e6 },
  (f) => f.activity === "watering",
);
const joinWhileHolding = carryingGarden + 3 * errands.cycleSeconds;
for (const [start, fail] of [
  [carryingGarden, carryingGarden + 0.625], // interrupted on the path back with the can
  [carryingGarden, stowing + 0.75],
  [carryingGarden, stowing + 2.25], // both sides of the physical release
  [normalFetch, normalFetch + 0.375],
  [normalPour, normalPour + 0.625], // routine gesture still in progress
  [2, 3],
  [4, 80], // walking to the desk, then fully at the desk
  [joinWhileHolding - returnWindow - 40, joinWhileHolding - returnWindow], // must reacquire before rejoin
  [
    normalFetch + 2 * errands.cycleSeconds - returnWindow - 40,
    normalFetch + 2 * errands.cycleSeconds - returnWindow + 2.125,
  ],
]) {
  const design: Job = { id: "interrupted", phase: "designing", startedAt: start };
  const recovery: Job = { ...design, phase: "returning", returnAt: fail, clearAt: fail + returnWindow };
  assert.deepEqual(errands.sample(fail - 0.001, recovery), errands.sample(fail - 0.001, design));
  let prev = errands.sample(fail - interval, design),
    prevItem = possessionPose(tool, prev);
  for (let t = fail; t <= recovery.clearAt! + interval; t += interval) {
    const f = errands.sample(t, t < recovery.clearAt! ? recovery : null);
    const item = possessionPose(tool, f);
    assert.ok(
      worldDistance(prev, f, furnished.center) <= 2.651 * interval,
      `Resident jumped after failure at ${t - fail}`,
    );
    assert.ok(
      itemDistance(prevItem, item) < 0.35 + angleDistance(prev.yaw, f.yaw) * 0.85,
      `Item jumped on the return route at ${t - fail}`,
    );
    if (prev.room !== f.room) assert.ok(furnished.neighbors(prev.room).includes(f.room));
    if (item.held !== prevItem.held) {
      assert.equal(item.room, tool.home.room);
      assert.ok(itemDistance(prevItem, item) < 0.015);
    }
    prev = f;
    prevItem = item;
  }
  for (const t of [fail, fail + 0.25, fail + returnWindow / 2, recovery.clearAt! - 0.005, recovery.clearAt!])
    assert.deepEqual(createLife(furnished).sample(t, { ...recovery }), errands.sample(t, recovery));
  assert.deepEqual(errands.sample(recovery.clearAt!, recovery), errands.sample(recovery.clearAt!));
}
// Saved state selects one authored storage station and goes through the same
// routine, render model and job navigation on every new display session.
const movable = {
  ...tool,
  states: ["full", "empty"],
  placements: {
    patio: { room: "patio", position: [2.34, 0.957, 2.2] as [number, number, number], yaw: 0,
      station: { x: 1.87, z: 1.60, yaw: -0.30 } },
  },
};
const savedPlan = createPlan({
  version: 1, rooms: expanded.rooms, doors: expanded.doors, possessions: [movable],
  fixtures: [
    { id: "window", name: "Vent", room: "greenhouse", states: ["closed", "open"] },
    { id: "stand", name: "Plant stand", room: "patio" },
  ],
});
const context = { window: { state: "open" }, can: { state: "empty", placement: "patio" } };
const relocated = createHouseWorld(context, savedPlan);
const reloaded = createHouseWorld(JSON.parse(JSON.stringify(context)), savedPlan);
const refilled = createHouseWorld({ window: { state: "closed" }, can: { placement: "patio", state: "full" } }, savedPlan);
const untouched = createHouseWorld({ can: { placement: "unknown", state: "leaking" }, window: { state: "missing" } }, savedPlan);
assert.equal(relocated.plan.fixtures[0].state, "open");
assert.equal(untouched.plan.fixtures[0].state, "closed");
assert.equal(untouched.plan.fixtures[1].state, undefined);
assert.equal(untouched.plan.possessions[0].state, "full");
assert.equal(untouched.plan.possessions[0].home.room, "shed");
assert.equal(savedPlan.possessions[0].home, tool.home);
assert.equal(relocated.life.cycleSeconds, refilled.life.cycleSeconds);
assert.equal(relocated.life.cycleSeconds, untouched.life.cycleSeconds);
const relocatedCan = relocated.plan.possessions[0], fullCan = refilled.plan.possessions[0];
assert.equal(relocatedCan.home.room, "patio");
const phases = new Set<string>();
let withWater = false;
for (let t = 0; t < relocated.life.cycleSeconds; t += 0.25) {
  const sample = relocated.life.sample(t);
  assert.deepEqual(reloaded.life.sample(t), sample);
  assert.deepEqual(refilled.life.sample(t), sample);
  const position = possessionPose(relocatedCan, sample);
  assert.equal(position.flow, false);
  if (!position.held) {
    assert.equal(position.room, "patio");
    assert.deepEqual(position.position, movable.placements.patio.position);
  }
  if (sample.handling?.item === "can") {
    phases.add(sample.handling.action);
    assert.equal(sample.room, sample.handling.action === "use" ? "greenhouse" : "patio");
  }
  withWater ||= possessionPose(fullCan, sample).flow;
}
assert.ok(withWater);
assert.deepEqual([...phases], ["take", "use", "return"]);
// The duration and global phase of every unrelated activity survive a change
// to the stored location, even after millions of cycles at a real Unix epoch.
const largeEpoch = 1_798_500_000;
const unchangedActivities = new Set(["reading", "charging", "working", "drinking", "chilling", "planting", "harvesting"]);
const observedActivities = new Set<string>();
for (let t = largeEpoch; t < largeEpoch + relocated.life.cycleSeconds; t += 0.25) {
  const shed = untouched.life.sample(t);
  if (unchangedActivities.has(shed.activity)) {
    assert.deepEqual(relocated.life.sample(t), shed);
    observedActivities.add(shed.activity);
  }
}
assert.deepEqual(observedActivities, unchangedActivities);
console.log(
  "House routes, construction stages, carried possessions, physical watering and reload continuity passed.",
);

// Real activity follows the same doors as the clock routine and rejoins it
// without interrupting a build or depending on the time a browser opened.
for (const [kind, room] of [
  ["washer","kitchen"], ["printer","workroom"], ["game","reading"],
  ["movie","reading"], ["agents","workroom"], ["purifier","greenhouse"],
] as const) {
  const start = 700, end = 830;
  const live = createHouseWorld({}, property, [], {signals: {}, trip: {kind, start, end}});
  assert.equal(live.life.sample(765).room, room);
  assert.deepEqual(live.life.sample(start - 1), sampleLife(start - 1));
  assert.deepEqual(live.life.sample(end), sampleLife(end));
  for (let t=start; t<=end; t+=.125)
    assert.ok(worldDistance(live.life.sample(t), live.life.sample(t-.125)) < .4, kind+" crossed a wall at "+t);
  const job: Job = {id:"test",phase:"designing",startedAt:600};
  assert.deepEqual(live.life.sample(765, job), sampleLife(765, job));
}
