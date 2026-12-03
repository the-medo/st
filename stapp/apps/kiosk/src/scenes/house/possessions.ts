import { Group, SphereGeometry, Vector3 } from "three";
import { createKit } from "./kit";
import type { sampleLife } from "./life";
import type { Grip, Possession } from "./plan";
import { addPart } from "./site";

type Frame = ReturnType<typeof sampleLife>;
const smooth = (f: number) => f * f * (3 - 2 * f);
const mix = (a: number, b: number, f: number) => a + (b - a) * f;
export function possessionPose(item: Possession, s: Frame) {
  const held = s.heldItem === item.id;
  const gesture = s.handling?.item === item.id ? s.handling.action : undefined;
  const pouring = gesture === "use" && item.use?.activity === "watering";
  const lift = gesture === "use" ? smooth(Math.min(1, s.progress * 5, (1 - s.progress) * 5)) : 0;
  const reach = gesture === "take" || gesture === "return" ? smooth(1 - Math.abs(2 * s.progress - 1)) : 0;
  // Grip offsets are in room units. The same world-space point drives the actual
  // arm IK and the handle, including during meetings with the shelf.
  const right = mix(0.6, 0.54, lift),
    forward = mix(0.43, 0.53, lift);
  const c = Math.cos(s.yaw),
    d = Math.sin(s.yaw);
  const [hx, hy, hz] = item.home.position;
  const hand: Grip = [
    mix(s.x + c * right + d * forward, hx, reach),
    mix(0.94 + lift * 0.38, hy, reach),
    mix(s.z - d * right + c * forward, hz, reach),
  ];
  const carryYaw = s.yaw - Math.PI / 2;
  const delta = item.home.yaw - carryYaw;
  return {
    room: held ? s.room : item.home.room,
    held,
    active: held || !!gesture,
    hand,
    position: held ? hand : item.home.position,
    yaw: held ? carryYaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * reach : item.home.yaw,
    tilt: pouring ? -lift * (0.49 + 0.08 * Math.sin(s.seconds * 2.7)) : 0,
    flow: !!pouring && (item.state ?? item.initial ?? item.states?.[0]) !== "empty" && lift > 0.55,
  };
}

export function createPossession(item: Possession) {
  const kit = createKit();
  kit.model.name = item.id;
  for (const part of item.parts) addPart(kit, kit.model, part);
  // Dynamic belongings must not leave a baked shadow behind on a shelf.
  kit.model.traverse((part) => {
    part.castShadow = false;
  });
  const variants = (item.states ?? []).map((state) => ({
    state,
    part: kit.model.getObjectByName(item.id + "-" + state),
  }));
  const water = new Group();
  const dropShape = new SphereGeometry(1, 8, 6),
    blue = kit.paint("#8ec9d9", 0.22);
  const drops = item.outlet
    ? Array.from({ length: 12 }, (_, i) => {
        const mesh = kit.mesh(water, dropShape, blue, 0, 0, 0);
        mesh.castShadow = false;
        mesh.scale.set(0.014, 0.028 + (i % 3) * 0.008, 0.014);
        return mesh;
      })
    : [];
  if (!drops.length) dropShape.dispose();
  const spout = new Vector3();
  function draw(room: string, frame: Frame, stage: number, current = item) {
    const pose = possessionPose(current, frame);
    const selected = current.state ?? current.initial ?? current.states?.[0];
    for (const { state, part } of variants) if (part) part.visible = state === selected;
    kit.model.visible = pose.room === room && (pose.held || stage > (current.home.stage ?? -1));
    kit.model.position.set(...pose.position);
    kit.model.rotation.set(0, pose.yaw, pose.tilt, "YXZ");
    water.visible = kit.model.visible && pose.flow && !!item.outlet;
    if (water.visible) {
      kit.model.localToWorld(spout.set(...item.outlet!));
      const dx = Math.cos(pose.yaw),
        dz = -Math.sin(pose.yaw);
      for (let i = 0; i < drops.length; i++) {
        const f = (frame.seconds * 1.8 + i / drops.length) % 1;
        drops[i].position.set(
          spout.x + dx * 0.17 * f + Math.sin(i * 2.4) * f * 0.043,
          spout.y - 0.09 * f - 0.51 * f * f,
          spout.z + dz * 0.17 * f + Math.cos(i * 2.4) * f * 0.043,
        );
      }
    }
    return pose;
  }
  return { model: kit.model, water, draw, dispose: kit.dispose };
}
