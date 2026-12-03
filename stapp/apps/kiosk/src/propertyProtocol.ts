export const propertyProtocol = "st.faceplate.property.v1";
export type ObjectMemory = Record<string, {state?: string; placement?: string}>;
export const emptyMemory: ObjectMemory = {};
export function readObjects(value: unknown): ObjectMemory {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyMemory;
  const parsed: ObjectMemory = Object.create(null);
  for (const [id, object] of Object.entries(value)) {
    if (!cameraId(id) || !object || typeof object !== "object") continue;
    parsed[id] = {
      ...(cameraId(object.state) ? {state: object.state} : {}),
      ...(cameraId(object.placement) ? {placement: object.placement} : {}),
    };
  }
  return parsed;
}
export type HouseSettings = { camera: string; lighting: "auto" | "day" | "night" };
export type PropertyJob = {
  id: string; phase: "designing" | "building" | "returning"; startedAt: number; buildAt?: number; returnAt?: number; clearAt?: number;
  target?: string; baseRevision?: string; newRoom?: boolean; newRooms?: string[];
};
export const defaultHouse: HouseSettings = { camera: "follow", lighting: "auto" };

export function cameraId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
}
export function revisionId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}
export function lightingMode(value: unknown): value is HouseSettings["lighting"] {
  return value === "auto" || value === "day" || value === "night";
}
export function readJob(value: unknown): PropertyJob | null {
  if (!value || typeof value !== "object") return null;
  const job = value as Partial<PropertyJob>;
  if (typeof job.id !== "string" || (job.phase !== "designing" && job.phase !== "building" && job.phase !== "returning") ||
      typeof job.startedAt !== "number" || !Number.isFinite(job.startedAt)) return null;
  if (job.phase === "returning" && (typeof job.returnAt !== "number" || !Number.isFinite(job.returnAt) ||
      typeof job.clearAt !== "number" || !Number.isFinite(job.clearAt) ||
      job.returnAt < job.startedAt || job.clearAt <= job.returnAt)) return null;
  return { id: job.id, phase: job.phase, startedAt: job.startedAt,
    ...(job.phase === "returning" ? {returnAt: job.returnAt} : {}),
    ...(typeof job.buildAt === "number" && Number.isFinite(job.buildAt) ? {buildAt: job.buildAt} : {}),
    ...(typeof job.clearAt === "number" && Number.isFinite(job.clearAt) ? {clearAt: job.clearAt} : {}),
    ...(typeof job.newRoom === "boolean" ? {newRoom: job.newRoom} : {}),
    ...(Array.isArray(job.newRooms) && job.newRooms.every(cameraId) ? {newRooms: job.newRooms} : {}),
    ...(revisionId(job.baseRevision) ? {baseRevision: job.baseRevision} : {}),
    ...(cameraId(job.target) ? {target: job.target} : {}) };
}

export type Delivery = {id: string; item: string; name: string; startedAt: number; arrivesAt: number; unloadedAt: number; clearAt: number};
export function readDeliveries(raw: unknown): Delivery[] {
  return Array.isArray(raw) ? raw.filter((v): v is Delivery => v && typeof v.id === "string" &&
    cameraId(v.item) && typeof v.name === "string" && [v.startedAt,v.arrivesAt,v.unloadedAt,v.clearAt].every(Number.isFinite) &&
    v.startedAt < v.arrivesAt && v.arrivesAt < v.unloadedAt && v.unloadedAt < v.clearAt) : [];
}
