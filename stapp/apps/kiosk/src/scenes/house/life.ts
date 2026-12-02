import {
  property,
  readingSeat,
  type DroidActivity,
  type Job,
  type Plan,
  type Point,
  type Room,
  type RoomId,
} from "./plan";

type Gait = "walking" | "running";
type Pose = Point & { room: RoomId; yaw: number };
type Frame = Pose & { activity: DroidActivity; seconds: number; progress: number; label?: string };
type Sample = Frame & {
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
  return stations.find((s) => s.room === room.id) ?? { room: room.id, spot: aisle(room.id), approach: aisle(room.id), yaw: 0 };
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
  return { x: 0, z: room === "patio" ? 1.36 : 0.36 };
}
function toThreshold(plan: Plan, room: RoomId, next: RoomId): Point[] {
  const door = plan.doorTo(room, next);
  const side = Math.sign(door.x);
  const inset = { x: door.x * 0.86, z: door.z * 0.86 };
  if (side && (room === "patio" || (room === "workroom" && side > 0) || (room === "charging" && side < 0))) {
    return [{ x: side * 3.27, z: 1.36 }, inset, door];
  }
  // The door into the garden skirts the front of the greenhouse's raised bed.
  if (room === "greenhouse" && side < 0) return [{ x: -3.58, z: 0.65 }, inset, door];
  if (room === "charging" && door.z < 0) return [{ x: 0.3, z: -1.38 }, inset, door];
  return [inset, door];
}

// A request can arrive halfway between two waypoints. Trace that same aisle backwards
// to leave for the desk, or forwards to meet the ordinary route at job completion.
function aisleToPoint(plan: Plan, pose: Pose): Point[] {
  const hub = aisle(pose.room);
  const seat = station(plan.roomById[pose.room]);
  const branches = [
    [seat.approach, seat.spot],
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

function writer(plan: Plan, origin: Pose) {
  const segments: Segment[] = [];
  let room = origin.room,
    point: Point = origin,
    yaw = origin.yaw,
    time = 0;
  function add(activity: DroidActivity, duration: number, to = point, toYaw = yaw, label?: string) {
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
    finish,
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
    x: s.from.x + (s.to.x - s.from.x) * f,
    z: s.from.z + (s.to.z - s.from.z) * f,
    yaw: s.fromYaw + Math.atan2(Math.sin(angle), Math.cos(angle)) * turn * turn * (3 - 2 * turn),
    seconds: t - s.activityStart,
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
  w.hold("sitting", 3);
  w.hold("reading", 17);
  stop(growBed, "planting", 11);
  stop(oilBar, "drinking", 12);
  stop(desk, "working", 18, "running");
  stop(deckChair, "chilling", 17);
  stop(growBed, "harvesting", 10);
  stop(oilBar, "idle", 6);
  stop(dock, "charging", 17, "running");
  w.visit(at(reading));
  for (const r of plan.rooms) {
    if (r.purpose) stop(station(r), r.purpose.activity, 12, "walking", r.purpose.label);
  }
  if (plan.rooms.some((r) => r.purpose)) w.visit(at(reading));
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
function workSchedule(plan: Plan, ordinary: ReturnType<typeof ordinaryLife>, job: Job) {
  // The host keeps the original revision on screen throughout the design walk.
  // The build revision starts from the desk, even after an agent has rerouted an older room.
  const origin = ordinary.sample(job.startedAt);
  const inbound = writer(plan, origin);
  inbound.visit(at(desk), "running");
  const walkToDesk = inbound.finish();
  const target = job.target && plan.roomById[job.target];
  const budget = 12 + 6 * plan.rooms.length;
  const buildAt = job.buildAt ?? Infinity;
  const starts = buildAt + budget;
  const stages = target && target.stages?.length ? target.stages : fallbackStages;
  const ends = starts + stages.reduce((total, stage) => total + stage.seconds, 0);
  const clears = job.clearAt ?? ends + 10 + budget;
  let work: Segment[] = [];
  if (job.phase === "building" && target && Number.isFinite(buildAt)) {
    const site = at(station(target));
    const assembly = writer(plan, at(desk));
    assembly.visit(site);
    assembly.hold("building", budget - assembly.time, "Preparing the site");
    for (const stage of stages) assembly.hold("building", stage.seconds, stage.label);
    // Meet the regular route exactly where it will be when the backend clears the job.
    const rejoin = ordinary.sample(clears);
    const homeward = writer(plan, site);
    homeward.visit(rejoin, "running");
    assembly.hold(
      target.purpose?.activity ?? "using",
      clears - buildAt - homeward.time - assembly.time,
      target.purpose?.label ?? "Trying the finished work",
    );
    assembly.visit(rejoin, "running");
    work = assembly.finish();
  }
  return (epoch: number): Sample => {
    if (epoch < job.startedAt) return ordinary.sample(epoch);
    if (work.length && epoch >= clears) return ordinary.sample(epoch);
    const elapsed = epoch - job.startedAt;
    let frame: Frame = {
      ...at(desk),
      activity: "working",
      label: "Designing at the desk",
      seconds: Math.max(0, elapsed - inbound.time),
      progress: (Math.max(0, elapsed - inbound.time) % 12) / 12,
    };
    if (work.length && epoch >= buildAt) frame = sampleTrack(work, epoch - buildAt);
    else if (elapsed < inbound.time) frame = sampleTrack(walkToDesk, elapsed);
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
      cropSize: origin.cropSize,
      harvestOnDish: origin.harvestOnDish,
      carryingHarvest: false,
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
const resident = createLife(property);
export const lifeCycleSeconds = resident.cycleSeconds;
export const sampleLife = resident.sample;
