import type { Group, Vector3 } from "three";
import type { DroidActivity } from "./house/plan";

// Supplied by the owner's property source during release compilation.
export function createDroid(): {
  model: Group;
  animate(activity: DroidActivity, seconds: number, progress: number, carryingHarvest?: boolean): void;
  faceCamera(camera: Vector3): void;
  dispose(): void;
};
