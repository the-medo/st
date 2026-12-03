import type { Group, Vector3 } from "three";
import type { DroidActivity, Grip } from "./house/plan";

// Supplied by the owner's property source during release compilation.
export function createDroid(): {
  model: Group;
  animate(
    activity: DroidActivity,
    seconds: number,
    progress: number,
    carryingHarvest?: boolean,
    toolGrip?: Grip,
  ): void;
  listen?(seconds: number): void;
  faceCamera(camera: Vector3): void;
  dispose(): void;
};
