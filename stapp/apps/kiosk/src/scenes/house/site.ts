import { CylinderGeometry, Group, PointLight, SphereGeometry, Vector3 } from "three";
import { createKit } from "./kit";
import type { Part, Room } from "./plan";

export type AreaModel = {
  model: Group;
  /** Keep visible ambient motion ticking at the empty room's lower frame rate. */
  ambientMotion?: boolean;
  delivery?: (item:string, elapsed:number, lift:number, drop:number, hand:[number,number,number]) => [number,number,number] | undefined;
  setNight: (night: boolean) => void;
  dispose: () => void;
  setObjectState?: (id:string,state:string) => void;
  update?: (activity: string, progress: number, cropSize: number, harvestOnDish: boolean, animate?: boolean) => void;
  setConstruction?: (stage: number, total: number) => void;
};

export type LandscapeModel = Pick<AreaModel, "model" | "setNight" | "dispose"> & {
  animateFrom?: string[];
  update?: () => void;
};

export function addPart(kit: ReturnType<typeof createKit>, parent: Group, part: Omit<Part, "stage">) {
  const paint = kit.paint(part.color);
  const [w, h, d] = part.size;
  const mesh =
    part.shape === "box"
      ? kit.box(parent, paint, ...part.position, w, h, d, Math.min(0.035, w / 7, h / 7, d / 7))
      : kit.mesh(
          parent,
          part.shape === "sphere" ? new SphereGeometry(0.5, 24, 16) : new CylinderGeometry(0.5, 0.5, 1, 24),
          paint,
          ...part.position,
        );
  mesh.name = part.id ?? "";
  if (part.shape !== "box") mesh.scale.set(w, h, d);
  if (part.rotation) mesh.rotation.set(...part.rotation);
  return { mesh, paint };
}

/** Property geometry and temporary construction equipment use room-local coordinates. */
export function createSite(room: Room) {
  const kit = createKit();
  const base = kit.group(),
    works = kit.group();
  const lights: { paint: ReturnType<typeof kit.paint>; light?: PointLight; stage: number }[] = [];
  const parts = (room.parts ?? []).map((part) => {
    const { mesh, paint } = addPart(kit, base, part);
    const h = part.size[1];
    if (part.emissive) {
      // Only a few practical fixtures need shadowless point lights on a small faceplate.
      const light = lights.length < 3 ? new PointLight(part.color, 6, 6.5) : undefined;
      if (light) {
        light.position.copy(mesh.position);
        base.add(light);
      }
      lights.push({ paint, light, stage: part.stage });
    }
    return { mesh, scale: mesh.scale.y, y: mesh.position.y, height: h, stage: part.stage };
  });
  const timber = kit.paint("#c39767"),
    metal = kit.paint("#576568", 0.5, 0.45),
    signal = kit.paint("#ecc468");
  // A trestle, spare boards and a spirit level stay to the edge of the work site.
  works.position.set(-2.66, 0, -1.77);
  for (const x of [-0.56, 0.56]) {
    for (const side of [-1, 1]) {
      kit.rod(works, metal, new Vector3(x, 0.72, 0), new Vector3(x, 0.03, side * 0.34), 0.042);
    }
    kit.box(works, metal, x, 0.74, 0, 0.1, 0.08, 0.72);
  }
  for (const x of [-0.23, 0, 0.23]) kit.box(works, timber, x, 0.83, 0, 0.218, 0.12, 1.46, 0.018);
  kit.box(works, signal, 0.02, 0.95, -0.12, 0.47, 0.1, 0.09, 0.012);
  for (let i = 0; i < 3; i++) kit.box(works, timber, 0.94, 0.06 + i * 0.11, 0, 0.29, 0.105, 1.38, 0.012);
  function setNight(night: boolean) {
    for (const { paint, light } of lights) {
      paint.emissive.copy(paint.color).multiplyScalar(night ? 0 : 1.15);
      if (light) light.intensity = night ? 0 : 6;
    }
  }
  function setConstruction(stage: number) {
    works.visible = Number.isFinite(stage);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i],
        f = Math.max(0, Math.min(1, stage - part.stage));
      const smooth = f * f * (3 - 2 * f);
      part.mesh.visible = f > 0;
      part.mesh.scale.y = part.scale * smooth;
      part.mesh.position.y = part.y - (part.height * (1 - smooth)) / 2;
    }
    for (const fixture of lights) {
      if (fixture.light) fixture.light.visible = stage > fixture.stage + 0.8;
    }
  }
  setNight(false);
  setConstruction(Infinity);
  return { model: kit.model, setNight, setConstruction, dispose: kit.dispose };
}
