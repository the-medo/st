import { Group, MeshBasicMaterial, PlaneGeometry } from "three";
import { createKit } from "./kit";
import { doorTo, doorWidth, neighbors, roomById, roomDepth, roomWidth, type RoomId } from "./plan";

export function createShell(id: RoomId) {
  const { model, group, box, mesh, paint, dispose } = createKit();
  const spec = roomById[id];
  const outside = spec.openAir || ["patio", "greenhouse", "garden"].includes(spec.kind);
  const wall = paint(spec.wall),
    floor = paint(spec.floor),
    skirting = paint(outside ? "#827a61" : "#72695e");
  const trim = paint(outside ? "#7a7862" : "#a48b6e"),
    shadow = paint("#363939"),
    brass = paint("#ac9168", 0.4, 0.45);
  const doorPaint = paint(outside ? "#698479" : "#71827e"),
    inset = paint(outside ? "#52695d" : "#536766");
  const height = 4.4,
    doorHeight = 3.17;
  const openings = neighbors(id).map((to) => ({ to, ...doorTo(id, to) }));
  const moving: { left: Group; right: Group; foreground: Group; to: RoomId; x: number; z: number }[] = [];

  box(model, floor, 0, -0.072, 0, roomWidth + 0.04, 0.144, roomDepth + 0.04).castShadow = false;
  // Shallow joints keep the floor plane readable as S.T. moves across it.
  const joint = paint(spec.floor);
  joint.color.multiplyScalar(0.73);
  if (id === "patio" || id === "reading") {
    for (let i = 1; i < 12; i++) box(model, joint, 0, 0.001, -3 + i / 2, 8, 0.003, 0.014).castShadow = false;
  } else {
    for (const x of [-3, -1.5, 0, 1.5, 3]) box(model, joint, x, 0.001, 0, 0.012, 0.003, 6).castShadow = false;
    for (const z of [-1.5, 0, 1.5]) box(model, joint, 0, 0.001, z, 8, 0.003, 0.012).castShadow = false;
  }
  const lens = id === "reading" ? new MeshBasicMaterial({ color: "#fff2d6" }) : null;
  const architecture = group();
  if (!outside) {
    // Only the underside is visible. A raised cutaway camera can look into the house.
    const ceiling = mesh(architecture, new PlaneGeometry(roomWidth, roomDepth), wall, 0, height, 0);
    ceiling.rotation.x = Math.PI / 2;
    ceiling.castShadow = false;
    if (lens) {
      box(model, shadow, 0, height - 0.04, -0.89, 2.4, 0.08, 0.35);
      box(model, lens, 0, height - 0.085, -0.89, 2.24, 0.025, 0.25);
    }
  }
  function boundary(x: number, z: number, angle: number, length: number, cutaway = false) {
    const side = group(architecture);
    side.position.set(x, 0, z);
    side.rotation.y = angle;
    const opening = openings.find((door) => door.x === x && door.z === z);
    const foreground = group(side);
    const segment = (sign: number) => opening && sign === Math.sign(x) ? foreground : side;
    const wallHeight = outside ? 0.19 : height;
    const gap = opening ? doorWidth : 0;
    const span = (length - gap) / 2;
    if (!cutaway && !(outside && z < 0)) {
      for (const sign of [-1, 1]) {
        const mid = (sign * (gap + span)) / 2;
        const left = mid - span / 2, right = mid + span / 2;
        function plaster(x0: number, x1: number, y0: number, y1: number) {
          if (x1 > x0) box(segment(sign), wall, (x0 + x1) / 2, (y0 + y1) / 2, -0.09,
            x1 - x0, y1 - y0, 0.18).castShadow = false;
        }
        if (spec.kind === "reading" && z < 0 && right > -3.44 && left < -1.32) {
          plaster(left, Math.max(left, -3.44), 0, wallHeight);
          plaster(Math.min(right, -1.32), right, 0, wallHeight);
          plaster(Math.max(left, -3.44), Math.min(right, -1.32), 0, 1.81);
          plaster(Math.max(left, -3.44), Math.min(right, -1.32), 3.35, wallHeight);
        } else plaster(left, right, 0, wallHeight);
        box(segment(sign), skirting, mid, 0.09, 0.012, span, 0.16, 0.052).castShadow = false;
      }
    }
    if (!opening) return;
    box(side, brass, 0, 0.014, 0, doorWidth + 0.12, 0.025, 0.2).castShadow = false;
    // Each end of a shared threshold carries the same pair of inlaid floor bands.
    for (const [i, color] of [spec, roomById[opening.to]].entries()) {
      box(side, paint(color.ink), 0, 0.032, 0.075 - i * 0.15, doorWidth, 0.012, 0.07).castShadow = false;
    }
    if (cutaway) return;
    if (!outside)
      box(side, wall, 0, (doorHeight + height) / 2, -0.09, doorWidth, height - doorHeight, 0.18).castShadow = false;
    for (const sign of [-1, 1])
      box(segment(sign), trim, sign * (doorWidth / 2 + 0.038), doorHeight / 2, 0.018, 0.105, doorHeight, 0.2);
    box(side, trim, 0, doorHeight + 0.05, 0.018, doorWidth + 0.18, 0.105, 0.2);
    const panes = ([-1, 1] as const).map((sign) => {
      const leaf = group(segment(sign));
      const w = doorWidth / 2;
      const panelHeight = outside ? 1.01 : doorHeight - 0.055;
      box(leaf, doorPaint, 0, panelHeight / 2, -0.111, w - 0.014, panelHeight, 0.068);
      box(leaf, inset, 0, panelHeight * 0.52, -0.065, w - 0.15, panelHeight * 0.76, 0.025, 0.04);
      box(leaf, brass, -sign * (w / 2 - 0.12), outside ? 0.82 : 1.32, -0.031, 0.045, 0.24, 0.052, 0.017);
      return leaf;
    });
    moving.push({ left: panes[0], right: panes[1], foreground, to: opening.to, x, z });
  }
  boundary(0, -roomDepth / 2, 0, roomWidth);
  boundary(-roomWidth / 2, 0, Math.PI / 2, roomDepth);
  boundary(roomWidth / 2, 0, -Math.PI / 2, roomDepth);
  boundary(0, roomDepth / 2, Math.PI, roomWidth, true);
  function setDoors(x: number, z: number, neighbor?: RoomId, approach = 0) {
    for (const door of moving) {
      const proximity = door.to === neighbor
        ? Math.max(0, Math.min(1, approach * 5, (2.65 - Math.hypot(x - door.x, z - door.z)) / 1.5))
        : 0;
      const offset = doorWidth * (0.25 + 0.5 * proximity);
      // Lower the camera-facing section like a dollhouse cutaway as S.T. passes behind it.
      door.foreground.scale.y = 1 - 0.955 * proximity;
      door.left.position.x = -offset;
      door.right.position.x = offset;
    }
  }
  setDoors(Infinity, Infinity);
  return {
    model,
    setDoors,
    setConstruction(progress: number) {
      // New enclosed rooms rise from their slab, leaving a front cutaway for the camera.
      architecture.scale.y = Number.isFinite(progress) ? Math.min(1, 0.035 + 1.8 * progress) : 1;
    },
    setNight(night: boolean) {
      lens?.color.set(night ? "#202a33" : "#fff2d6");
    },
    dispose,
  };
}
