export const visits = ["washer", "printer", "movie", "game", "agents", "purifier", "parcel"] as const;
type DeviceState = "busy" | "idle" | "paused" | "done" | "attention";
export type Signals = {
  washer?: DeviceState;
  printer?: DeviceState;
  lights?: ([number, number, number, number] | null)[];
  agents?: boolean;
  purifier?: boolean;
  rain?: boolean;
  openMeteo?: boolean;
  movie?: boolean;
  game?: boolean;
  parcel?: boolean;
};
export type Visit = { kind: (typeof visits)[number]; start: number; end: number };
export type Household = { signals: Signals; trip?: Visit };
export const messages = {
  washer: "Laundry is ready",
  laundry: "Laundry is still in the washer",
  printer: "Your print is ready",
  attention: "The printer needs attention",
  rain: "It’s started raining",
  parcel: "A parcel has arrived",
};
export type Notice = { kind: keyof typeof messages; at: number };

export function readHousehold(input: unknown): Household | undefined {
  if (!input || typeof input !== "object") return;
  const { signals: raw, trip } = input as Household;
  if (!raw || typeof raw !== "object") return;
  const signals: Signals = {};
  for (const field of ["washer", "printer"] as const) {
    const value = raw[field];
    if (value && ["busy", "idle", "paused", "done", "attention"].includes(value)) signals[field] = value;
  }
  for (const field of ["agents", "purifier", "rain", "openMeteo", "movie", "game", "parcel"] as const) {
    if (typeof raw[field] === "boolean") signals[field] = raw[field];
  }
  if (
    Array.isArray(raw.lights) &&
    raw.lights.length <= 3 &&
    raw.lights.every(
      (light) =>
        light === null ||
        (Array.isArray(light) &&
          light.length === 4 &&
          light.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)),
    )
  ) {
    signals.lights = raw.lights;
  }
  if (
    trip &&
    visits.includes(trip.kind) &&
    Number.isFinite(trip.start) &&
    Number.isFinite(trip.end) &&
    trip.end > trip.start &&
    trip.end - trip.start <= 150
  ) {
    return { signals, trip: { kind: trip.kind, start: trip.start, end: trip.end } };
  }
  return { signals };
}
