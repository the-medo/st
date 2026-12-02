import manifest from "./manifest";

export type RoomId = string;
export type Job = {
  id: string;
  phase: "designing" | "building";
  startedAt: number;
  buildAt?: number;
  clearAt?: number;
  target?: string;
  newRooms?: string[];
  newRoom?: boolean;
};
export type DroidActivity =
  | "idle"
  | "walking"
  | "running"
  | "sitting"
  | "reading"
  | "working"
  | "drinking"
  | "chilling"
  | "planting"
  | "harvesting"
  | "charging"
  | "building"
  | "using";
export type Lighting = "auto" | "day" | "night";
export type HouseSettings = { camera: RoomId | "follow"; lighting: Lighting };
export const defaultHouse: HouseSettings = { camera: "follow", lighting: "auto" };
export type Point = { x: number; z: number };
export type RoomKind =
  "greenhouse" | "patio" | "reading" | "kitchen" | "workroom" | "charging" | "garden" | "extension";
export type Purpose = Point & {
  yaw: number;
  label: string;
  activity: Exclude<DroidActivity, "walking" | "running" | "building" | "idle">;
};
export type Part = {
  shape: "box" | "cylinder" | "sphere";
  position: [number, number, number];
  size: [number, number, number];
  rotation?: [number, number, number];
  color: string;
  emissive?: boolean;
  stage: number;
};
export type Room = {
  id: RoomId;
  name: string;
  col: number;
  row: number;
  ink: string;
  paper: string;
  wall: string;
  floor: string;
  kind: RoomKind;
  openAir?: boolean;
  purpose?: Purpose;
  parts?: Part[];
  stages?: { label: string; seconds: number }[];
};
export type Property = { version: 1; rooms: Room[]; doors: [RoomId, RoomId][] };
export const roomWidth = 8,
  roomDepth = 6,
  doorWidth = 2.22;

export function createPlan({ rooms, doors }: Property) {
  const roomById = Object.fromEntries(rooms.map((room) => [room.id, room])) as Record<RoomId, Room>;
  const adjacent = new Map(rooms.map((room) => [room.id, [] as RoomId[]]));
  for (const [a, b] of doors) {
    adjacent.get(a)!.push(b);
    adjacent.get(b)!.push(a);
  }
  function neighbors(id: RoomId): readonly RoomId[] {
    return adjacent.get(id)!;
  }
  function center(id: RoomId): Point {
    const { col, row } = roomById[id];
    return { x: col * roomWidth, z: row * roomDepth };
  }
  function doorTo(from: RoomId, to: RoomId): Point {
    const a = center(from),
      b = center(to);
    return { x: (b.x - a.x) / 2, z: (b.z - a.z) / 2 };
  }
  return { rooms, roomById, doors, neighbors, center, doorTo };
}
export type Plan = ReturnType<typeof createPlan>;
export const property = createPlan(manifest as Property);
export const { rooms, roomById, doors, neighbors, center, doorTo } = property;
export const activityLabel: Record<DroidActivity, string> = {
  idle: "Looking around",
  using: "Exploring",
  building: "Building",
  walking: "Walking",
  running: "Running",
  sitting: "Taking a seat",
  reading: "Reading a book",
  working: "Working at the desk",
  drinking: "Drinking oil",
  chilling: "Enjoying the sea breeze",
  planting: "Planting a seedling",
  harvesting: "Picking vegetables",
  charging: "Recharging",
};
export const readingSeat = { x: 2.05, z: -1.02 };
export function lightsOff(mode: Lighting, date = new Date()) {
  return mode === "auto" ? date.getHours() >= 21 || date.getHours() < 7 : mode === "night";
}
