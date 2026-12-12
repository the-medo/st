import {
  property,
  applyObjectMemory,
  readingSeat,
  type DroidActivity,
  type Job,
  type Plan,
  type Point,
  type Possession,
  type Room,
  type RoomId,
  type Storage,
} from "./plan";

import { emptyMemory, type Delivery, type ObjectMemory } from "../../propertyProtocol";

import type { Household, Visit } from "../../household";

type Gait = "walking" | "running";
type Pose = Point & { room: RoomId; yaw: number };
export type Handling = { item: string; action: "take" | "use" | "return" };
type Frame = Pose & {
  activity: DroidActivity;
  seconds: number;
  duration: number;
  progress: number;
  label?: string;
  heldItem?: string;
  handling?: Handling;
};
type Sample = Frame & {
  parcel?: {lift:number; drop:number};
  /** Radish in the greenhouse bed, from empty (0) to full-grown (1). */
  cropSize: number;
  /** True from pickup in the greenhouse through release at the kitchen dish. */
  carryingHarvest: boolean;
  /** The deposited vegetable stays on the dish until the following kitchen meal. */
  harvestOnDish: boolean;
  /** Index plus fractional completion of the current stage, 0 at the empty site. */
  construction?: { target: RoomId; stage: number; total: number };
};
type Station = { room: RoomId; spot: Point; approach: Point; yaw: number };
const reading: Station = { room: "reading", spot: readingSeat, approach: { x: 1.72, z: 0.63 }, yaw: -0.32 };
const growBed: Station = {
  room: "greenhouse",
  spot: { x: -2, z: 0.65 },
  approach: { x: -1.32, z: 1.0 },
  yaw: 2.64,
};
const oilBar: Station = { room: "kitchen", spot: { x: -1.9, z: 0.6 }, approach: { x: -1.02, z: 0.84 }, yaw: 0.18 };
const desk: Station = { room: "workroom", spot: { x: 1.7, z: -0.45 }, approach: { x: 1.04, z: 0.69 }, yaw: 2.18 };
const deckChair: Station = {
  room: "patio",
  spot: { x: 1.95, z: -0.65 },
  approach: { x: 1.95, z: 1.13 },
  yaw: 0.03,
};
const dock: Station = { room: "charging", spot: { x: -1.7, z: -0.8 }, approach: { x: -1.7, z: 0.68 }, yaw: 0 };
const stations = [reading, growBed, oilBar, desk, deckChair, dock];
const at = (s: Station): Pose => ({ ...s.spot, room: s.room, yaw: s.yaw });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
function station(room: Room): Station {
  const purpose = room.purpose;
  if (purpose) return { room: room.id, spot: purpose, approach: { x: purpose.x, z: 0.72 }, yaw: purpose.yaw };
  return (
    stations.find((s) => s.room === room.id) ?? {
      room: room.id,
      spot: aisle(room.id),
      approach: aisle(room.id),
      yaw: 0,
    }
  );
}

type Segment = {
  room: RoomId;
  activity: DroidActivity;
  from: Point;
  to: Point;
  fromYaw: number;
  toYaw: number;
  start: number;
  end: number;
  activityStart: number;
  activityEnd: number;
  label?: string;
  heldItem?: string;
  handling?: Handling;
};

function route(plan: Plan, from: RoomId, to: RoomId): RoomId[] {
  const queue: RoomId[][] = [[from]];
  const seen = new Set([from]);
  for (const path of queue) {
    const last = path[path.length - 1];
    if (last === to) return path.slice(1);
    for (const next of plan.neighbors(last)) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...path, next]);
    }
  }
  throw new Error(`No doorway route from ${from} to ${to}`);
}

function aisle(room: RoomId): Point {
  return { x: 0, z: room === "patio" ? 1.36 : room === "greenhouse" ? 0.82 : 0.36 };
}
function toThreshold(plan: Plan, room: RoomId, next: RoomId): Point[] {
  const door = plan.doorTo(room, next);
  const side = Math.sign(door.x);
  const inset = { x: door.x * 0.86, z: door.z * 0.86 };
  if (side && (room === "patio" || (room === "workroom" && side > 0) || (room === "charging" && side < 0))) {
    return [{ x: side * 3.27, z: 1.36 }, inset, door];
  }
  // The door into the garden skirts the front of the greenhouse's raised bed.
  if (room === "greenhouse" && side < 0) return [{ x: -3.69, z: 0.82 }, { x: -3.77, z: 0.18 }, door];
  if (room === "charging" && door.z < 0) return [{ x: 0.3, z: -1.38 }, inset, door];
  return [inset, door];
}

// A request can arrive halfway between two waypoints. Trace that same aisle backwards
// to leave for the desk, or forwards to meet the ordinary route at job completion.
function aisleToPoint(plan: Plan, pose: Pose): Point[] {
  const hub = aisle(pose.room);
  const seat = station(plan.roomById[pose.room]);
  const toolStations = plan.toolStations.filter((place) => place.room === pose.room);
  const branches = [
    [seat.approach, seat.spot],
    ...toolStations.map((place) => [
      { x: place.station.x, z: pose.room === "patio" ? aisle("patio").z : 0.72 },
      place.station,
    ]),
    ...plan.neighbors(pose.room).map((id) => toThreshold(plan, pose.room, id)),
  ];
  let bestDistance = Infinity;
  let best: Point[] = [];
  for (const branch of branches) {
    let a = hub;
    for (let i = 0; i < branch.length; i++) {
      const b = branch[i],
        dx = b.x - a.x,
        dz = b.z - a.z;
      const length2 = dx * dx + dz * dz;
      const t = length2 ? Math.max(0, Math.min(1, ((pose.x - a.x) * dx + (pose.z - a.z) * dz) / length2)) : 0;
      const near = { x: a.x + dx * t, z: a.z + dz * t };
      const d = distance(pose, near);
      if (d < bestDistance) {
        bestDistance = d;
        best = [hub, ...branch.slice(0, i), near, pose];
      }
      a = b;
    }
  }
  return best.filter((p, i) => !i || distance(p, best[i - 1]) > 1e-8);
}

function writer(plan: Plan, origin: Pose, heldItem?: string) {
  const segments: Segment[] = [];
  let room = origin.room,
    point: Point = origin,
    yaw = origin.yaw,
    time = 0;
  function add(
    activity: DroidActivity,
    duration: number,
    to = point,
    toYaw = yaw,
    label?: string,
    handling?: Handling,
  ) {
    if (duration <= 0) return;
    const prev = segments[segments.length - 1],
      end = time + duration;
    const activityStart = prev?.activity === activity && prev.label === label ? prev.activityStart : time;
    segments.push({
      room,
      activity,
      from: point,
      to,
      fromYaw: yaw,
      toYaw,
      start: time,
      end,
      activityStart,
      activityEnd: end,
      label,
      heldItem,
      handling,
    });
    point = to;
    yaw = toYaw;
    time = end;
  }
  function move(to: Point, gait: Gait, facing?: number) {
    const dx = to.x - point.x,
      dz = to.z - point.z,
      length = Math.hypot(dx, dz);
    if (length < 1e-8) return;
    const duration = Math.ceil((16 * length) / (gait === "running" ? 2.65 : 1.62)) / 16;
    add(gait, duration, to, facing ?? Math.atan2(dx, dz));
  }
  function visit(next: Pose, gait: Gait = "walking") {
    if (room === next.room && distance(point, next) < 1e-8) return;
    const departure = aisleToPoint(plan, { ...point, room, yaw }).reverse();
    for (const [i, waypoint] of departure.entries()) move(waypoint, "walking", i === 1 ? yaw : undefined);
    for (const neighbor of route(plan, room, next.room)) {
      for (const waypoint of toThreshold(plan, room, neighbor)) move(waypoint, gait);
      const previous = room;
      room = neighbor;
      point = plan.doorTo(room, previous);
      for (const waypoint of toThreshold(plan, room, previous).reverse().slice(1)) move(waypoint, gait);
      move(aisle(room), gait);
    }
    const arrival = aisleToPoint(plan, next);
    for (const [i, waypoint] of arrival.entries())
      move(waypoint, "walking", i === arrival.length - 1 ? next.yaw : undefined);
  }
  function hold(activity: DroidActivity, seconds: number, label?: string) {
    add(activity, seconds, point, yaw, label);
  }
  function handle(item: Possession, action: Handling["action"]) {
    if (action === "use") {
      const use = item.use!;
      add(use.activity, Math.max(300, Math.min(600, use.seconds)), point, yaw, use.label, { item: item.id, action });
      return;
    }
    const take = action === "take";
    const activity = take ? "fetching" : "returning";
    const label = (take ? "Picking up " : "Putting away ") + item.name.toLowerCase();
    // Two halves share one gesture clock. Ownership changes when the hand closes or opens.
    add(activity, 2, point, yaw, label, { item: item.id, action });
    heldItem = take ? item.id : undefined;
    add(activity, 2, point, yaw, label, { item: item.id, action });
  }
  function finish() {
    for (let i = segments.length - 2; i >= 0; i--) {
      if (segments[i].activityStart === segments[i + 1].activityStart)
        segments[i].activityEnd = segments[i + 1].activityEnd;
    }
    return segments;
  }
  return {
    visit,
    hold,
    handle,
    finish,
    get pose(): Pose {
      return { ...point, room, yaw };
    },
    get time() {
      return time;
    },
  };
}

function sampleTrack(track: Segment[], t: number): Frame {
  let lo = 0,
    hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (t < track[mid].end) hi = mid;
    else lo = mid + 1;
  }
  const s = track[lo],
    elapsed = t - s.start;
  const f = elapsed / (s.end - s.start);
  const turn = Math.min(1, elapsed / Math.min(0.42, s.end - s.start));
  const angle = s.toYaw - s.fromYaw;
  return {
    room: s.room,
    activity: s.activity,
    label: s.label,
    heldItem: s.heldItem,
    handling: s.handling,
    x: s.from.x + (s.to.x - s.from.x) * f,
    z: s.from.z + (s.to.z - s.from.z) * f,
    yaw: s.fromYaw + Math.atan2(Math.sin(angle), Math.cos(angle)) * turn * turn * (3 - 2 * turn),
    seconds: t - s.activityStart,
    duration: s.activityEnd - s.activityStart,
    progress: (t - s.activityStart) / (s.activityEnd - s.activityStart),
  };
}

export const cropPhases = { plant: 0.5, pick: 0.5, deposit: 0.55, meal: 0.55 } as const;
export const seedlingSize = 0.24;
function ordinaryLife(plan: Plan) {
  const w = writer(plan, at(reading));
  function stop(s: Station, activity: DroidActivity, seconds: number, gait?: Gait, label?: string) {
    w.visit(at(s), gait);
    w.hold(activity, seconds, label);
  }
  w.hold("sitting", 300);
  w.hold("reading", 540);
  stop(growBed, "planting", 420);
  stop(oilBar, "drinking", 300);
  stop(desk, "working", 600, "running");
  stop(deckChair, "chilling", 480);
  stop(growBed, "harvesting", 360);
  stop(oilBar, "idle", 300);
  stop(dock, "charging", 540, "running");
  w.visit(at(reading));
  for (const r of plan.rooms) {
    if (r.purpose) stop(station(r), r.purpose.activity, 420, "walking", r.purpose.label);
  }
  for (const item of plan.possessions) {
    if (!item.use) continue;
    const use = item.use;
    const stores = Object.values(plan.storageByItem.get(item.id)!);
    function errand(track: ReturnType<typeof writer>, storage: Storage) {
      const shelf = { room: storage.room, ...storage.station };
      track.visit(shelf);
      track.handle(item, "take");
      track.visit({ room: use.room, ...use.station });
      track.handle(item, "use");
      track.visit(shelf);
      track.handle(item, "return");
    }
    if (stores.length === 1) {
      errand(w, item.home);
      continue;
    }
    // A changed storage preference only reschedules this errand. Measure each
    // approved path from the same start through its return to the reading chair.
    const start = w.time;
    const origin = w.pose;
    const budget = Math.max(...stores.map((storage) => {
      const candidate = writer(plan, origin);
      errand(candidate, storage);
      candidate.visit(at(reading));
      return candidate.time;
    }));
    errand(w, item.home);
    w.visit(at(reading));
    w.hold("sitting", budget - (w.time - start), "Resting after putting the tool away");
  }
  if (plan.rooms.some((r) => r.purpose) || plan.possessions.some((item) => item.use)) w.visit(at(reading));
  const track = w.finish();
  function eventTime(activity: DroidActivity, phase: number) {
    const s = track.find((s) => s.activity === activity)!;
    return s.activityStart + (s.activityEnd - s.activityStart) * phase;
  }
  const planted = eventTime("planting", cropPhases.plant),
    mature = eventTime("harvesting", 0);
  const picked = eventTime("harvesting", cropPhases.pick),
    deposited = eventTime("idle", cropPhases.deposit);
  const meal = eventTime("drinking", cropPhases.meal);
  function sample(epoch: number): Sample {
    const t = ((epoch % w.time) + w.time) % w.time;
    const growth = Math.min(1, Math.max(0, (t - planted) / (mature - planted)));
    return {
      ...sampleTrack(track, t),
      cropSize:
        t >= planted && t < picked ? seedlingSize + (1 - seedlingSize) * growth * growth * (3 - 2 * growth) : 0,
      carryingHarvest: t >= picked && t < deposited,
      harvestOnDish: t >= deposited || t < meal,
    };
  }
  return { sample, cycleSeconds: w.time };
}

export const fallbackStages = [
  { label: "Measuring the site", seconds: 4 },
  { label: "Assembling the frame", seconds: 4 },
  { label: "Installing fittings", seconds: 4 },
  { label: "Checking the finished work", seconds: 4 },
];
function designWalk(plan: Plan, ordinary: ReturnType<typeof ordinaryLife>, startedAt: number) {
  // The host keeps the original revision on screen throughout the design walk.
  // The build revision starts from the desk, even after an agent has rerouted an older room.
  const interrupted = ordinary.sample(startedAt);
  // Finish the handoff or pour before rerouting. A carried possession is physically
  // put back at its home before ST leaves to design, even if a screen slept through it.
  const remaining = interrupted.handling && interrupted.handling.action !== "use" ? interrupted.duration - interrupted.seconds : 0;
  const departAt = startedAt + remaining;
  const origin = ordinary.sample(departAt);
  const inbound = writer(plan, origin, origin.heldItem);
  const held = plan.possessions.find((item) => item.id === origin.heldItem);
  if (held) {
    inbound.visit({ room: held.home.room, ...held.home.station }, "running");
    inbound.handle(held, "return");
  }
  inbound.visit(at(desk), "running");
  const walkToDesk = inbound.finish();
  const crop = { cropSize: origin.cropSize, harvestOnDish: origin.harvestOnDish, carryingHarvest: false };
  function sample(epoch: number): Sample {
    if (epoch < departAt) return ordinary.sample(epoch);
    const elapsed = epoch - departAt;
    if (elapsed < inbound.time) return { ...sampleTrack(walkToDesk, elapsed), ...crop };
    const seconds = elapsed - inbound.time;
    return {
      ...at(desk),
      activity: "working",
      label: "Designing at the desk",
      seconds,
      duration: 12,
      progress: (seconds % 12) / 12,
      ...crop,
    };
  }
  return { sample, departAt, crop };
}

function leaveForRoutine(
  plan: Plan,
  w: ReturnType<typeof writer>,
  current: string | undefined,
  target: Pose & { heldItem?: string },
) {
  if (current !== target.heldItem) {
    for (const [id, action] of [
      [current, "return"],
      [target.heldItem, "take"],
    ] as const) {
      const item = plan.possessions.find((i) => i.id === id);
      if (item) {
        w.visit({ room: item.home.room, ...item.home.station }, "running");
        w.handle(item, action);
      }
    }
  }
  w.visit(target, "running");
}

function interruptedReturn(
  plan: Plan,
  ordinary: ReturnType<typeof ordinaryLife>,
  design: ReturnType<typeof designWalk>,
  returnAt: number,
  clearAt: number,
) {
  // A failure before the first diversion can leave the original errand in progress.
  if (returnAt <= design.departAt)
    return (epoch: number) => (epoch < returnAt ? design.sample(epoch) : ordinary.sample(epoch));
  const failure = design.sample(returnAt);
  // Finish opening the hand at the shelf if work failed during the design trip's stowing gesture.
  const resumeAt = returnAt + (failure.handling ? failure.duration - failure.seconds : 0);
  const origin = design.sample(resumeAt);
  const closing = ordinary.sample(clearAt);
  // Intercept the beginning of a normal handoff so its second half is reached with the right grip.
  const handoffStart = clearAt - closing.seconds;
  const joinAt =
    closing.handling && handoffStart > resumeAt + 12 + 6 * plan.rooms.length ? handoffStart - 0.0625 : clearAt;
  const target = ordinary.sample(joinAt);
  let homeward = writer(plan, origin, origin.heldItem);
  // Put any tool away, spend the spare time in the reading room, then fetch the tool
  // needed at the point where the clock-driven ordinary route will be passing.
  leaveForRoutine(plan, homeward, origin.heldItem, at(reading));
  const onward = writer(plan, at(reading));
  leaveForRoutine(plan, onward, undefined, target);
  const blend = joinAt === clearAt && closing.handling?.action === "use" ? 1 : 0;
  let spare = joinAt - resumeAt - homeward.time - onward.time - blend;
  if (spare >= 0) {
    homeward.hold("reading", spare, "Reading a book");
    leaveForRoutine(plan, homeward, undefined, target);
  } else {
    // When the home and use stations are far apart, skip the stop to read.
    homeward = writer(plan, origin, origin.heldItem);
    leaveForRoutine(plan, homeward, origin.heldItem, target);
    spare = joinAt - resumeAt - homeward.time - blend;
    homeward.hold("idle", spare, "Looking around");
  }
  const track = homeward.finish();
  return (epoch: number): Sample => {
    if (epoch < resumeAt) return design.sample(epoch);
    if (epoch >= joinAt) return ordinary.sample(epoch);
    if (blend && epoch >= joinAt - blend) {
      const ordinaryFrame = ordinary.sample(epoch);
      return { ...ordinaryFrame, progress: (ordinaryFrame.progress * (epoch - joinAt + blend)) / blend };
    }
    return { ...sampleTrack(track, epoch - resumeAt), ...design.crop };
  };
}

function workSchedule(plan: Plan, ordinary: ReturnType<typeof ordinaryLife>, job: Job) {
  const design = designWalk(plan, ordinary, job.startedAt);
  if (job.phase === "designing") return design.sample;
  if (job.phase === "returning" && job.returnAt !== undefined && job.clearAt !== undefined)
    return interruptedReturn(plan, ordinary, design, job.returnAt, job.clearAt);
  const target = job.target && plan.roomById[job.target];
  const budget = 12 + 6 * plan.rooms.length;
  const buildAt = job.buildAt ?? Infinity;
  const starts = buildAt + budget;
  const stages = target && target.stages?.length ? target.stages : fallbackStages;
  const ends = starts + stages.reduce((total, stage) => total + stage.seconds, 0);
  const clears = job.clearAt ?? ends + 10 + budget;
  let joinAt = clears;
  let work: Segment[] = [];
  if (job.phase === "building" && target && Number.isFinite(buildAt)) {
    const site = at(station(target));
    const assembly = writer(plan, at(desk));
    assembly.visit(site);
    assembly.hold("building", budget - assembly.time, "Preparing the site");
    for (const stage of stages) assembly.hold("building", stage.seconds, stage.label);
    // Meet the regular route exactly where it will be when the backend clears the job.
    const closing = ordinary.sample(clears);
    if (closing.handling && clears - closing.seconds > ends + budget * 0.6)
      joinAt = clears - closing.seconds - 0.125;
    const rejoin = ordinary.sample(joinAt);
    const homeward = writer(plan, site);
    leaveForRoutine(plan, homeward, undefined, rejoin);
    assembly.hold(
      target.purpose?.activity ?? "using",
      joinAt - buildAt - homeward.time - assembly.time,
      target.purpose?.label ?? "Trying the finished work",
    );
    leaveForRoutine(plan, assembly, undefined, rejoin);
    work = assembly.finish();
  }
  return (epoch: number): Sample => {
    if (!work.length || epoch < buildAt) return design.sample(epoch);
    if (epoch >= joinAt) return ordinary.sample(epoch);
    const frame = sampleTrack(work, epoch - buildAt);
    let construction: Sample["construction"];
    if (work.length && target && epoch < ends) {
      let sinceStart = Math.max(0, epoch - starts),
        stage = 0;
      for (const step of stages) {
        if (sinceStart < step.seconds) {
          stage += sinceStart / step.seconds;
          break;
        }
        sinceStart -= step.seconds;
        stage++;
      }
      construction = { target: target.id, stage, total: stages.length };
    }
    return {
      ...frame,
      construction,
      ...design.crop,
    };
  };
}

export function createLife(plan: Plan) {
  const ordinary = ordinaryLife(plan);
  let previous: Job | null = null,
    active: ReturnType<typeof workSchedule> | undefined;
  function sample(epoch: number, job?: Job | null): Sample {
    if (!job) return ordinary.sample(epoch);
    if (job !== previous) {
      previous = job;
      active = workSchedule(plan, ordinary, job);
    }
    return active!(epoch);
  }
  return { sample, cycleSeconds: ordinary.cycleSeconds };
}
const yard = "front-yard";
const waiting = {room: yard, x:1.55, z:.52, yaw:-.85};
const pickup = {room: yard, x:.86, z:-1.38, yaw:-Math.PI / 2};
const shelf = {room: yard, x:2.6, z:-1.23, yaw:0};

function deliveryTrip(plan: Plan, routine: (t:number) => Sample, order: Delivery) {
  const origin = routine(order.startedAt);
  const walk = writer(plan, origin, origin.heldItem);
  leaveForRoutine(plan, walk, origin.heldItem, waiting);
  walk.hold("idle", order.arrivesAt - order.startedAt - walk.time, "Waiting for the electric van");
  walk.visit(pickup);
  walk.hold("using", order.unloadedAt - order.startedAt + 2 - walk.time, "Collecting " + order.name);
  walk.visit(shelf);
  const atShelf = order.startedAt + walk.time;
  walk.hold("using", 5, "Setting down " + order.name);
  const target = routine(order.clearAt);
  const back = writer(plan, shelf);
  leaveForRoutine(plan, back, undefined, target);
  walk.hold("idle", order.clearAt - order.startedAt - walk.time - back.time, "Checking the delivery");
  leaveForRoutine(plan, walk, undefined, target);
  const track = walk.finish();
  return (epoch:number): Sample => ({
    ...origin, ...sampleTrack(track, Math.max(0, Math.min(walk.time, epoch-order.startedAt))),
    carryingHarvest:false,
    parcel: {lift:Math.max(0,Math.min(1,1+(epoch-order.unloadedAt)/3)),
      drop:Math.max(0,Math.min(1,(epoch-atShelf-1)/3))},
  });
}

// A visit is a bounded detour. Its two endpoints are samples of the same
// ordinary clock, so following from another panel or reopening needs no history.
function householdVisit(plan: Plan, routine: (epoch: number) => Sample, trip: Visit, active: boolean) {
  const { start, end, kind } = trip;
  const destination: Record<Visit["kind"], [Pose, DroidActivity, string]> = {
    agents: [at(desk), "working", "Working with the agents"],
    movie: [at(reading), "sitting", "Watching a film"],
    game: [at(reading), "sitting", "Playing a game"],
    washer: [{room: "kitchen", x: -.31, z: -.48, yaw: -2.11}, "using", "Checking the laundry"],
    printer: [{room: "workroom", x: -.64, z: .58, yaw: -1.02}, "using", "Watching the print"],
    purifier: [{room: "greenhouse", x: 0, z: .78, yaw: 2.92}, "using", "Checking the air"],
    parcel: [{...waiting, yaw: 1.10}, "using", "Checking the new parcel"],
  };
  const [pose, activity, label] = destination[kind];
  if (!plan.roomById[pose.room]) return routine;
  const first = routine(start);
  const depart = start + (first.handling && first.handling.action !== "use" ? first.duration - first.seconds : 0);
  const origin = routine(depart);
  const last = routine(end);
  const join = last.handling && last.handling.action !== "use" ? end - last.seconds - .01 : end;
  const target = routine(join);
  const walk = writer(plan, origin, origin.heldItem);
  leaveForRoutine(plan, walk, origin.heldItem, pose);
  const back = writer(plan, pose);
  leaveForRoutine(plan, back, undefined, target);
  const dwell = join - depart - walk.time - back.time;
  if (dwell < 1) return routine;
  walk.hold(activity, dwell, active ? label : "Wrapping up");
  leaveForRoutine(plan, walk, undefined, target);
  const track = walk.finish();
  return (epoch: number): Sample => {
    if (epoch < depart || epoch >= join) return routine(epoch);
    return {...sampleTrack(track, epoch - depart), cropSize: origin.cropSize,
      harvestOnDish: origin.harvestOnDish, carryingHarvest: false};
  };
}

export function createHouseWorld(memory: ObjectMemory = emptyMemory, source = property, deliveries: Delivery[] = [], household?: Household) {
  const plan = applyObjectMemory(source, memory);
  const routine = createLife(plan);
  const signal = household?.trip && household.signals[household.trip.kind];
  const visit = household?.trip && householdVisit(plan, routine.sample, household.trip, signal === true || signal === "busy");
  let current: Delivery | undefined, previousJob: Job | null | undefined;
  let trip: ReturnType<typeof deliveryTrip>;
  function sample(epoch:number, job?: Job | null) {
    const order = plan.roomById[yard] && deliveries.find(d => epoch >= d.startedAt && epoch < d.clearAt);
    if (!order) return !job && visit ? visit(epoch) : routine.sample(epoch, job);
    if (order !== current || job !== previousJob) {
      current = order;
      previousJob = job;
      trip = deliveryTrip(plan, t => routine.sample(t, job), order);
    }
    return trip(epoch);
  }
  return { plan, life: {cycleSeconds:routine.cycleSeconds, sample}, deliveries, household };
}
export type HouseWorld = ReturnType<typeof createHouseWorld>;
export const defaultWorld = createHouseWorld();
export const lifeCycleSeconds = defaultWorld.life.cycleSeconds;
export const sampleLife = defaultWorld.life.sample;
