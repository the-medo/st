import { readJob, readObjects } from "../src/propertyProtocol";
import { createHouseWorld } from "../src/scenes/house/life";
import { createPlan, type Property } from "../src/scenes/house/plan";

type Request = {manifest: Property; objects?: unknown; epoch: number; job?: unknown};
type Location = {room: string; heldBy?: "st"; activity?: string};

/** The caller supplies the same immutable manifest the faceplate displays at this epoch. */
export function locateObjects({manifest, objects, epoch, job}: Request): {items: Record<string, Location>} {
  if (!Number.isFinite(epoch)) throw new Error("Expected an epoch in seconds");
  const {plan, life} = createHouseWorld(readObjects(objects), createPlan(manifest));
  const supplied = readJob(job);
  if (job != null && !supplied) throw new Error("Invalid property job");
  const designing = supplied?.phase === "building" && supplied.baseRevision && supplied.buildAt !== undefined &&
    Math.floor(epoch) < supplied.buildAt;
  const frame = life.sample(epoch, designing
    ? {id: supplied.id, phase: "designing", startedAt: supplied.startedAt}
    : supplied);
  const items: Record<string, Location> = Object.create(null);
  for (const fixture of plan.fixtures) items[fixture.id] = {room: fixture.room};
  for (const item of plan.possessions) {
    items[item.id] = frame.heldItem === item.id
      ? {room: frame.room, heldBy: "st", activity: frame.activity}
      : {room: item.home.room};
  }
  return {items};
}

if (import.meta.main) {
  // Standard input contains JSON only. All executable imports are relative trusted kiosk sources.
  const result = locateObjects(JSON.parse(await Bun.stdin.text()));
  await Bun.write(Bun.stdout, JSON.stringify(result) + "\n");
}
