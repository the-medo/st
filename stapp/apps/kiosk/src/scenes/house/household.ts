import {
  type Material,
  BufferGeometry,
  CanvasTexture,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  MeshBasicMaterial,
  PlaneGeometry,
  PointLight,
  SRGBColorSpace,
  TorusGeometry,
} from "three";
import { createKit } from "./kit";
import type { Household } from "../../household";

// All effects stay in the virtual world. They never update the property manifest
// or the owner's saved fixture states.
export function createHouseholdProps(rooms: Map<string, { group: Group }>) {
  const { group, box, paint, mesh: addMesh, dispose } = createKit();
  function mesh(parent: Group, material: Material, shape: BufferGeometry, x: number, y: number, z: number) {
    return addMesh(parent, shape, material, x, y, z);
  }
  function place(id: string, x: number, z: number, yaw = 0) {
    const model = new Group();
    rooms.get(id)?.group.add(model);
    model.position.set(x, 0, z);
    model.rotation.y = yaw;
    model.visible = false;
    return model;
  }
  const ivory = paint("#eee6d4"),
    brass = paint("#ce9855", 0.4, 0.45),
    slate = paint("#263840");
  const mint = paint("#72cbc2"),
    coral = paint("#f08050"),
    dark = paint("#142534");
  const led = new MeshBasicMaterial({ color: "#94fbe6" });

  // The three independent WiZ shades, with the brightest casting the practical light.
  const lamp = place("reading", 0.22, -2.05);
  mesh(lamp, slate, new CylinderGeometry(0.29, 0.33, 0.09, 24), 0, 0.05, 0);
  mesh(lamp, brass, new CylinderGeometry(0.028, 0.035, 2.67, 12), 0, 1.36, 0);
  const shades = [0, 1, 2].map((i) => {
    const side = i === 1 ? -1 : 1,
      y = 2.69 - i * 0.61;
    const finish = paint("#f6e2b9");
    box(lamp, brass, side * 0.12, y, 0, 0.25, 0.048, 0.048);
    const shade = mesh(lamp, finish, new CylinderGeometry(0.13, 0.25, 0.32, 24), side * 0.31, y - 0.08, 0);
    shade.rotation.z = side * 0.34;
    return { finish, shade };
  });
  const glow = new PointLight(0xffcd86, 0, 4);
  lamp.add(glow);

  const washer = place("kitchen", -1.54, -1.49);
  box(washer, ivory, 0, 0.556, 0, 1.08, 1.1, 0.26, 0.055);
  box(washer, slate, 0, 0.952, 0.14, 0.95, 0.16, 0.03, 0.02);
  box(washer, led, 0.29, 0.952, 0.16, 0.19, 0.04, 0.01);
  mesh(washer, brass, new CylinderGeometry(0.062, 0.062, 0.07, 20), -0.28, 0.952, 0.17).rotation.x =
    Math.PI / 2;
  mesh(washer, dark, new CylinderGeometry(0.38, 0.38, 0.04, 32), 0, 0.455, 0.14).rotation.x = Math.PI / 2;
  mesh(washer, slate, new TorusGeometry(0.354, 0.052, 10, 36), 0, 0.455, 0.18);
  const drum = group(washer);
  drum.position.set(0, 0.455, 0.18);
  for (let i = 0; i < 5; i++) {
    const angle = (i * Math.PI * 2) / 5;
    box(
      drum,
      [coral, ivory, mint][i % 3],
      0.168 * Math.cos(angle),
      0.168 * Math.sin(angle),
      0,
      0.19,
      0.13,
      0.06,
      0.05,
    ).rotation.z = angle;
  }

  const printer = place("workroom", -2.17, 1.19, 0.39);
  box(printer, slate, 0, 0.17, 0, 1.5, 0.34, 1.18, 0.065);
  box(printer, coral, 0, 1.66, 0, 1.5, 0.16, 1.18, 0.035);
  for (const x of [-0.68, 0.68])
    for (const z of [-0.52, 0.52]) box(printer, slate, x, 0.94, z, 0.105, 1.4, 0.11, 0.015);
  box(printer, dark, 0, 0.395, 0, 1.27, 0.09, 0.96, 0.02);
  box(printer, led, 0, 0.2, 0.598, 0.53, 0.06, 0.025);
  const print = mesh(printer, mint, new CylinderGeometry(0.19, 0.34, 0.62, 8), 0, 0.75, 0);
  const gantry = group(printer);
  box(gantry, brass, 0, 0.13, 0, 1.36, 0.06, 0.06);
  const nozzle = group(gantry);
  box(nozzle, coral, 0, 0.15, 0, 0.28, 0.22, 0.28, 0.03);
  mesh(nozzle, slate, new CylinderGeometry(0.065, 0.022, 0.08, 12), 0, 0.04, 0);

  const fan = place("greenhouse", 0.44, -1.06);
  mesh(fan, brass, new CylinderGeometry(0.035, 0.035, 0.92, 12), 0, 3.8, 0);
  const blades = group(fan);
  blades.position.y = 3.35;
  mesh(blades, slate, new CylinderGeometry(0.16, 0.12, 0.17, 16), 0, 0, 0);
  for (let i = 0; i < 4; i++) {
    const spoke = group(blades);
    spoke.rotation.y = (Math.PI * i) / 2;
    box(spoke, ivory, 0.49, 0, 0, 0.73, 0.053, 0.17, 0.025).rotation.x = 0.32;
  }

  const parcel = place("front-yard", 2.71, 0.72, -0.18);
  box(parcel, paint("#ca854b"), 0, 0.33, 0, 0.94, 0.64, 0.77, 0.03);
  box(parcel, brass, 0, 0.33, 0, 0.15, 0.65, 0.79);
  box(parcel, ivory, 0.22, 0.4, 0.392, 0.23, 0.15, 0.01);

  // Draw an original film or game without passing media metadata to the panel.
  const tv = place("reading", -1.48, 0.72, 0.46);
  box(tv, slate, 0, 1.38, 0, 2.52, 1.56, 0.18, 0.09);
  for (const x of [-0.8, 0.8]) {
    box(tv, brass, x, 0.33, 0, 0.064, 0.66, 0.08);
    box(tv, slate, x, 0.045, 0, 0.12, 0.08, 0.54, 0.025);
  }
  const screenLight = new PointLight(0x9fcfff, 3.2, 5);
  screenLight.position.set(1.05, 1.65, 0.6);
  tv.add(screenLight);
  const screen = document.createElement("canvas");
  screen.width = 384;
  screen.height = 216;
  const ctx = screen.getContext("2d")!;
  const image = new CanvasTexture(screen);
  image.colorSpace = SRGBColorSpace;
  mesh(tv, new MeshBasicMaterial({ map: image }), new PlaneGeometry(2.32, 1.32), 0, 1.4, 0.095);
  let frame = "";
  function play(t: number, game: boolean) {
    const stamp = Math.floor(t * 12) + "/" + game;
    if (frame === stamp) return;
    frame = stamp;
    const sky = ctx.createLinearGradient(0, 0, 0, 216);
    sky.addColorStop(0, game ? "#142043" : "#37518a");
    sky.addColorStop(1, game ? "#512d72" : "#ff9b63");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 384, 216);
    ctx.fillStyle = "#fff6c1";
    for (let i = 0; i < 42; i++)
      ctx.fillRect(384 - ((i * 71 + t * (game ? 30 : 4)) % 384), (i * 37) % 146, 2, 2);
    ctx.fillStyle = "#ffd889";
    ctx.beginPath();
    ctx.arc(269, 98, 44, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = ["#75548c", "#453860", "#192640"][i];
      ctx.beginPath();
      ctx.moveTo(0, 216);
      for (let x = 0; x <= 384; x += 8)
        ctx.lineTo(x, 136 + i * 28 + Math.sin(x * 0.038 + t * 0.4 + i * 8) * 19 + Math.sin(x * 0.14 + i) * 4);
      ctx.lineTo(384, 216);
      ctx.fill();
    }
    if (game) {
      const y = Math.round(87 + Math.sin(t * 2) * 31);
      ctx.fillStyle = "#ff8b4e";
      ctx.fillRect(37, y - 4, 33, 8);
      ctx.fillStyle = "#97ffde";
      ctx.fillRect(64, y - 12, 26, 24);
      ctx.fillRect(88, y - 6, 16, 12);
      for (let i = 0; i < 4; i++) ctx.fillRect(16 + i * 18, 16, 12, 8);
      ctx.fillStyle = "#fff";
      ctx.fillRect(105 + ((t * 110) % 271), y, 9, 3);
    }
    image.needsUpdate = true;
  }

  const drops: number[] = [];
  for (let i = 0; i < 300; i++) {
    const x = ((i * 17.67) % 10) - 5,
      y = (i * 1.713) % 6,
      z = ((i * 1.31) % 6) - 3;
    drops.push(x, y, z, x + 0.04, y - 0.19, z);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(drops, 3));
  const streaks = new LineBasicMaterial({
    color: "#d4eaff",
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  });
  const rain = place("patio", 0, 0);
  for (const offset of [0, 6]) {
    const layer = new LineSegments(geometry, streaks);
    layer.position.y = offset;
    rain.add(layer);
  }

  let previous: Household | undefined;
  function draw(home: Household | undefined, t: number, room: string, outdoors: boolean, visiting: boolean) {
    const s = home?.signals;
    if (home !== previous) {
      previous = home;
      fan.visible = !!s?.purifier;
      parcel.visible = !!s?.parcel;
      lamp.visible = !!s?.lights;
      glow.intensity = 0;
      shades.forEach(({ finish, shade }, i) => {
        const light = s?.lights?.[i];
        finish.emissiveIntensity = 0;
        if (!light) return;
        const [r, g, b, power] = light;
        finish.emissive.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
        finish.emissiveIntensity = power / 170;
        if (power / 70 > glow.intensity) {
          glow.intensity = power / 70;
          glow.position.copy(shade.position);
          glow.position.y -= 0.2;
          glow.color.copy(finish.emissive);
        }
      });
      glow.visible = glow.intensity > 0;
    }
    washer.visible = s?.washer === "busy" || s?.washer === "paused";
    printer.visible = s?.printer === "busy" || s?.printer === "paused";
    tv.visible =
      visiting &&
      ((home?.trip?.kind === "game" && !!s?.game) || (home?.trip?.kind === "movie" && !!s?.movie));
    if (tv.visible && room === "reading") play(t, home?.trip?.kind === "game");
    if (fan.visible) blades.rotation.y = t * 4;
    drum.rotation.z = s?.washer === "busy" ? t * 2.7 : 0;
    const seconds = s?.printer === "busy" ? t : 0;
    print.scale.y = 0.25 + 0.75 * ((seconds % 24) / 24);
    print.position.y = 0.44 + 0.31 * print.scale.y;
    gantry.position.y = 0.44 + 0.62 * print.scale.y;
    nozzle.position.x = 0.25 * Math.sin(seconds * 4);
    gantry.position.z = 0.19 * Math.cos(seconds * 4);
    rain.visible = !!s?.rain && outdoors;
    if (rain.visible) {
      const parent = rooms.get(room)!.group;
      if (rain.parent !== parent) parent.add(rain);
      rain.position.y = -((t * 5) % 6);
    }
    return (
      rain.visible ||
      (room === "reading" && tv.visible) ||
      (room === "greenhouse" && fan.visible) ||
      (room === "kitchen" && washer.visible) ||
      (room === "workroom" && printer.visible)
    );
  }
  function focus(kind: string) {
    switch (kind) {
      case "game":
      case "movie":
        return tv.visible ? tv : null;
      case "washer":
        return washer.visible ? drum : null;
      case "printer":
        return printer.visible ? nozzle : null;
      case "parcel":
        return parcel.visible ? parcel : null;
      case "purifier":
        return fan.visible ? blades : null;
    }
  }
  return {
    draw,
    focus,
    dispose() {
      geometry.dispose();
      streaks.dispose();
      image.dispose();
      dispose();
    },
  };
}
