import { BoxGeometry, Color, Float32BufferAttribute, Group, MeshBasicMaterial, PlaneGeometry } from "three";
import { createKit } from "./kit";
import { doorTo, doorWidth, neighbors, roomById, roomDepth, roomWidth, rooms, type Room, type RoomId } from "./plan";

const openAir = (room: Room) => room.openAir || ["patio", "greenhouse", "garden"].includes(room.kind);

export function createShell(id: RoomId) {
  const { model, group, box, mesh, paint, dispose } = createKit();
  const spec = roomById[id];
  const outside = openAir(spec);
  const wall = paint(spec.wall),
    floor = paint(spec.floor),
    skirting = paint(outside ? "#827a61" : "#72695e");
  const trim = paint(outside ? "#7a7862" : "#a48b6e"),
    shadow = paint("#363939"),
    brass = paint("#ac9168", 0.4, 0.45);
  const doorPaint = paint(outside ? "#698479" : "#71827e"),
    inset = paint(outside ? "#52695d" : "#536766");
  const plasterFinish = paint("#ffffff"), fascia = paint("#526c64");
  plasterFinish.vertexColors = true;
  const height = 4.4,
    doorHeight = 3.17;
  const openings = neighbors(id).map((to) => ({ to, ...doorTo(id, to) }));
  const moving: { left: Group; right: Group; foreground: Group; to: RoomId; x: number; z: number }[] = [];

  box(model, floor, 0, -0.072, 0, roomWidth, 0.144, roomDepth).castShadow = false;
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
  function boundary(x: number, z: number, angle: number, length: number) {
    const across = rooms.find(room => room.col === spec.col + Math.sign(x) && room.row === spec.row + Math.sign(z));
    // Build each edge once. An enclosed room owns its wall facing a garden or terrace.
    // Between peers, the east/south room builds its west/north edge.
    if (across && (Boolean(outside) === Boolean(openAir(across)) ? x > 0 || z > 0 : outside)) return;
    if (!across && spec.openAir) return;
    const side = group(architecture);
    side.position.set(x, 0, z);
    side.rotation.y = angle;
    const opening = openings.find((door) => door.x === x && door.z === z);
    const foreground = group(side);
    const segment = (sign: number) => opening && sign === Math.sign(x) ? foreground : side;
    const wallHeight = outside ? 0.19 : height;
    const gap = opening ? doorWidth : 0;
    const span = (length - gap) / 2;
    const exterior = !outside && (!across || openAir(across));
    const reverse = new Color(exterior ? "#c6bda8" : across?.wall ?? spec.wall);
    // Both sides use the same solid. The surface facing the next room takes its finish.
    function plaster(parent: Group, left: number, right: number, bottom: number, top: number) {
      if (right <= left) return;
      const shape = new BoxGeometry(right - left, top - bottom, 0.16);
      const normals = shape.getAttribute("normal"), colors = [];
      for (let i = 0; i < normals.count; i++) {
        const color = normals.getZ(i) < 0 ? reverse : wall.color;
        colors.push(color.r, color.g, color.b);
      }
      shape.setAttribute("color", new Float32BufferAttribute(colors, 3));
      mesh(parent, shape, plasterFinish, (left + right) / 2, (bottom + top) / 2, 0).castShadow = false;
    }
    if (!(outside && z < 0 && !across)) {
      for (const sign of [-1, 1]) {
        const mid = (sign * (gap + span)) / 2;
        const left = mid - span / 2, right = mid + span / 2;
        const parent = segment(sign);
        const readingWindow = spec.kind === "reading" && z < 0 && sign < 0;
        const streetWindow = exterior && z > 0;
        if (readingWindow || streetWindow) {
          const x0 = readingWindow ? -3.44 : mid - 0.79, x1 = readingWindow ? -1.32 : mid + 0.79;
          const sill = readingWindow ? 1.81 : 1.29, head = readingWindow ? 3.35 : 2.86;
          plaster(parent, left, x0, 0, wallHeight);
          plaster(parent, x1, right, 0, wallHeight);
          plaster(parent, x0, x1, 0, sill);
          plaster(parent, x0, x1, head, wallHeight);
          if (streetWindow) {
            for (const jamb of [x0, mid, x1]) box(parent, trim, jamb, (sill + head) / 2, -0.07, 0.065, head - sill, 0.13);
            for (const y of [sill, head]) box(parent, trim, mid, y, -0.07, x1 - x0 + 0.12, 0.085, 0.16);
          }
        } else plaster(parent, left, right, 0, wallHeight);
        if (exterior) box(parent, fascia, mid, height - 0.07, -0.085, span, 0.14, 0.12).castShadow = false;
        box(segment(sign), skirting, mid, 0.09, 0, span, 0.16, 0.19).castShadow = false;
      }
    }
    if (!opening) return;
    box(side, brass, 0, 0.014, 0, doorWidth + 0.12, 0.025, 0.2).castShadow = false;
    // Two floor bands identify the rooms on opposite sides of this threshold.
    for (const [i, color] of [spec, roomById[opening.to]].entries()) {
      box(side, paint(color.ink), 0, 0.032, 0.075 - i * 0.15, doorWidth, 0.012, 0.07).castShadow = false;
    }
    side.name = "door:" + [id, opening.to].sort().join("/");
    if (!outside) plaster(side, -doorWidth / 2, doorWidth / 2, doorHeight, height);
    if (exterior) box(side, fascia, 0, height - 0.07, -0.085, doorWidth, 0.14, 0.12).castShadow = false;
    for (const sign of [-1, 1])
      box(segment(sign), trim, sign * (doorWidth / 2 + 0.038), doorHeight / 2, 0, 0.105, doorHeight, 0.22);
    box(side, trim, 0, doorHeight + 0.05, 0, doorWidth + 0.18, 0.105, 0.22);
    const panes = ([-1, 1] as const).map((sign) => {
      const leaf = group(segment(sign));
      const w = doorWidth / 2;
      const panelHeight = outside ? 1.01 : doorHeight - 0.055;
      box(leaf, doorPaint, 0, panelHeight / 2, 0, w - 0.014, panelHeight, 0.068);
      for (const face of [-1, 1]) {
        box(leaf, inset, 0, panelHeight * 0.52, face * 0.042, w - 0.15, panelHeight * 0.76, 0.025, 0.04);
        box(leaf, brass, -sign * (w / 2 - 0.12), outside ? 0.82 : 1.32, face * 0.075, 0.045, 0.24, 0.052, 0.017);
      }
      return leaf;
    });
    moving.push({ left: panes[0], right: panes[1], foreground, to: opening.to, x, z });
  }
  boundary(0, -roomDepth / 2, 0, roomWidth);
  boundary(-roomWidth / 2, 0, Math.PI / 2, roomDepth - 0.16);
  boundary(roomWidth / 2, 0, -Math.PI / 2, roomDepth - 0.16);
  boundary(0, roomDepth / 2, Math.PI, roomWidth);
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
