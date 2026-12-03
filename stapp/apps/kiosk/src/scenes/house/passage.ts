import type { Point, Plan, RoomId } from "./plan";

type Resident = Point & { room: RoomId; activity: string };
const lead = 1.15;

/** The camera follows the same doorway on either side of the change in room-local coordinates. */
export function cameraPassage(plan: Plan, now: number, resident: Resident, sample: (time: number) => Resident) {
  if (resident.activity !== "walking" && resident.activity !== "running") return;
  for (const sign of [1, -1]) {
    const other = sample(now + sign * lead).room;
    if (other === resident.room || !plan.neighbors(resident.room).includes(other)) continue;
    let near = 0, far = lead;
    for (let i = 0; i < 12; i++) {
      const dt = (near + far) / 2;
      if (sample(now + sign * dt).room === resident.room) near = dt;
      else far = dt;
    }
    const t = (1 - (near + far) / (2 * lead)) / 2;
    const blend = t * t * (3 - 2 * t);
    const door = plan.doorTo(resident.room, other);
    return { other, dx: 2 * door.x, dz: 2 * door.z, blend };
  }
}
