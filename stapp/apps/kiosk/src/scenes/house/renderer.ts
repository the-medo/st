import {
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
  Vector3,
} from "three";
import { createDroid } from "../robot";
import { createRobotFurnishings } from "../robotFurnishings";
import { createInterior } from "./interiors";
import { createOutdoors } from "./outdoors";
import { cameraPassage } from "./passage";
import { createShell } from "./shell";
import { lightsOff, property, roomById, roomDepth, type Grip, type Job, type Lighting, type RoomId } from "./plan";
import { defaultWorld, type HouseWorld } from "./life";
import { createSite, type AreaModel } from "./site";
import { areaModels } from "./area-models";
import { createPossession } from "./possessions";
import { rehearseRoom, measureContact } from "./rehearse";

type View = {
  group: Group;
  dark?: boolean;
  stage?: number;
  progress?: number;
  shell: ReturnType<typeof createShell>;
  decor?: AreaModel;
  authored?: AreaModel;
  site: ReturnType<typeof createSite>;
  world?: HouseWorld;
};
function contactShadow() {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 64;
  const ctx = tile.getContext("2d")!;
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
  gradient.addColorStop(0, "#0009");
  gradient.addColorStop(0.55, "#0004");
  gradient.addColorStop(1, "#0000");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new CanvasTexture(tile);
  const mat = new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
  const mesh = new Mesh(new PlaneGeometry(1.9, 1.3), mat);
  mesh.rotation.x = -Math.PI / 2;
  return {
    mesh,
    dispose() {
      mesh.geometry.dispose();
      mat.dispose();
      texture.dispose();
    },
  };
}

export async function createHouse(host: HTMLElement, world = defaultWorld) {
  const reading = await createRobotFurnishings();
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, powerPreference: "low-power" });
  } catch (error) {
    reading.dispose();
    throw error;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.domElement.setAttribute("aria-hidden", "true");
  host.appendChild(renderer.domElement);
  const scene = new Scene();
  const backdrop = new Color();
  scene.background = backdrop;
  const camera = new PerspectiveCamera(38, 1, 0.12, 60);
  const fill = new HemisphereLight("#fff1da", "#afbfc5", 1.58);
  const sun = new DirectionalLight("#fff0d9", 2.4);
  sun.position.set(-3.2, 5.4, 4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -5.5, right: 5.5, top: 5, bottom: -5, near: 0.1, far: 23 });
  sun.shadow.normalBias = 0.024;
  scene.add(fill, sun, sun.target);
  const droid = createDroid();
  droid.model.scale.setScalar(0.68);
  // Furniture shadows are baked on room changes. Only the droid's contact shadow follows its feet.
  droid.model.traverse((part) => {
    part.castShadow = false;
  });
  const shadow = contactShadow();
  const resident = new Group();
  scene.add(resident);
  resident.add(droid.model, shadow.mesh);
  const belongings = property.possessions.map((item) => ({ item, view: createPossession(item) }));
  for (const { view } of belongings) resident.add(view.model, view.water);
  const cache = new Map<RoomId, View>();
  let lastEmptyFrame: string | null = null;
  let active: RoomId | undefined, adjacent: RoomId | undefined, previousNight: boolean | undefined;
  let distance = 7.85;
  const frontCut = new Plane(new Vector3(0, 0, -1), 0);
  const cutPlanes = [frontCut], noCuts: Plane[] = [];
  let job: Job | null = null;
  let listening = false;
  const eyes = new Vector3();
  const faceAnchor = droid.model.getObjectByName("face-focus");
  const portraitLight = new HemisphereLight("#fff1d9", "#93abbd", 1.8);
  scene.add(portraitLight);
  portraitLight.visible = false;
  let pinned: RoomId | null = null,
    lighting: Lighting = "auto",
    covered = false;
  let animation = 0,
    timer = 0;
  function roomView(id: RoomId) {
    let view = cache.get(id);
    if (!view) {
      const kind = roomById[id].kind;
      const decor =
        kind === "reading"
          ? reading
          : kind === "patio" || kind === "greenhouse" || kind === "garden"
            ? createOutdoors(kind)
            : kind === "extension"
              ? undefined
              : createInterior(kind);
      view = {
        group: new Group(),
        shell: createShell(id),
        decor,
        site: createSite(roomById[id]),
        authored: Object.hasOwn(areaModels, id) ? areaModels[id]() : undefined,
      };
      view.group.add(view.shell.model, view.site.model);
      if (decor) view.group.add(decor.model);
      if (view.authored) view.group.add(view.authored.model);
      cache.set(id, view);
    }
    if (view.world !== world) {
      for (const fixture of world.plan.fixtures) {
        if (fixture.room !== id || !fixture.state) continue;
        view.decor?.setObjectState?.(fixture.id, fixture.state);
        view.authored?.setObjectState?.(fixture.id, fixture.state);
      }
      view.world = world;
      renderer.shadowMap.needsUpdate = true;
    }
    return view;
  }
  function prepareRoom(id: RoomId, dark: boolean, life: ReturnType<typeof world.life.sample>, x: number, z: number, neighbor?: RoomId, approach = 0) {
    const view = roomView(id);
    if (dark !== view.dark) {
      view.shell.setNight(dark);
      view.decor?.setNight(dark);
      view.authored?.setNight(dark);
      view.site.setNight(dark);
      view.dark = dark;
    }
    const construction = life.construction?.target === id ? life.construction : undefined;
    const stage = construction?.stage ?? Infinity;
    const newRoom = job?.newRooms?.includes(id) || (job?.newRoom && job.target === id);
    const progress = construction && newRoom ? stage / construction.total : Infinity;
    if (view.stage !== stage || view.progress !== progress) {
      view.site.setConstruction(stage);
      view.shell.setConstruction(progress);
      if (view.authored?.setConstruction) view.authored.setConstruction(stage, roomById[id].stages?.length ?? 4);
      else if (view.authored) view.authored.model.visible = !construction;
      view.stage = stage;
      view.progress = progress;
      renderer.shadowMap.needsUpdate = true;
    }
    view.shell.setDoors(x, z, neighbor, approach);
    const activity = life.room === id ? life.activity : "empty";
    view.authored?.update?.(activity, life.progress, life.cropSize, life.harvestOnDish);
    view.decor?.update?.(activity, life.progress, life.cropSize, life.harvestOnDish);
    return view;
  }
  function draw(force = false) {
    const now = new Date(), epoch = now.getTime() / 1000;
    const life = world.life.sample(epoch, job);
    const id = pinned && roomById[pinned] ? pinned : life.room;
    const pass = cameraPassage(world.plan, epoch, life, (time) => world.life.sample(time, job));
    const other = id === life.room ? pass?.other : id === pass?.other ? life.room : undefined;
    const offsetX = other && pass ? (id === life.room ? pass.dx : -pass.dx) : 0;
    const offsetZ = other && pass ? (id === life.room ? pass.dz : -pass.dz) : 0;
    const visible = id === life.room || other === life.room;
    const dark = lightsOff(lighting, now);
    const stage = life.construction?.target === id ? life.construction.stage : Infinity;
    const room = roomView(id);
    const ambient = room.decor?.ambientMotion || room.authored?.ambientMotion;
    const emptyFrame = visible ? null : [
      id, dark, ambient ? Math.floor(epoch * 4) : 0, Math.round(stage * 50), life.heldItem, id === "kitchen" && life.harvestOnDish,
      id === "greenhouse" ? Math.round(life.cropSize * 100) : 0,
    ].join("/");
    if (!force && emptyFrame !== null && lastEmptyFrame === emptyFrame) return;
    lastEmptyFrame = emptyFrame;
    if (active !== id || adjacent !== other) {
      for (const old of [active, adjacent]) if (old && old !== id && old !== other) {
        const group = cache.get(old)!.group;
        group.removeFromParent();
        group.position.set(0, 0, 0);
      }
      active = id;
      adjacent = other;
      renderer.shadowMap.needsUpdate = true;
    }
    const actorX = visible && id !== life.room ? offsetX : 0;
    const actorZ = visible && id !== life.room ? offsetZ : 0;
    const x = visible ? life.x + actorX : Infinity, z = visible ? life.z + actorZ : Infinity;
    function placeRoom(room: RoomId, dx: number, dz: number) {
      const view = prepareRoom(room, dark, life, x - dx, z - dz, room === id ? other : id, pass?.blend);
      view.group.position.set(dx, 0, dz);
      if (!view.group.parent) scene.add(view.group);
    }
    placeRoom(id, 0, 0);
    if (other) placeRoom(other, offsetX, offsetZ);

    const blend = !pinned && pass ? pass.blend : 0;
    const focusX = offsetX * blend, focusZ = offsetZ * blend;
    // At a threshold both sides use the same world-space camera, even in a paused replay.
    const lift = 4 * blend * (1 - blend);
    camera.position.set(focusX, 2.58 + (distance - 7.85) * 0.07 + lift * (offsetZ ? 4.8 : 1.8),
      focusZ + distance + lift * 0.65);
    camera.lookAt(focusX, 1.82 - lift * 0.5, focusZ - 0.36);
    sun.position.set(offsetX / 2 - 3.2, 5.4, offsetZ / 2 + 4);
    sun.target.position.set(offsetX / 2, 0, offsetZ / 2);
    // Slice the near wall and furniture as the camera travels through a north/south doorway.
    frontCut.constant = focusZ + roomDepth / 2 + 0.12;
    renderer.clippingPlanes = offsetZ ? cutPlanes : noCuts;
    if (dark !== previousNight) {
      previousNight = dark;
      // Low, cool skylight keeps silhouettes readable after the practical fixtures turn off.
      fill.color.set(dark ? "#b1c6ed" : "#fff1da");
      fill.groundColor.set(dark ? "#657397" : "#afbfc5");
      fill.intensity = dark ? 0.45 : 1.55;
      sun.color.set(dark ? "#afc8ff" : "#fff0db");
      sun.intensity = dark ? 0.27 : 2.45;
      backdrop.set(dark ? "#131e32" : "#8399a0");
    }
    resident.position.set(0, 0, 0);
    droid.model.visible = visible;
    shadow.mesh.visible = visible;
    let grip: Grip | undefined;
    for (const [index, { view }] of belongings.entries()) {
      const item = world.plan.possessions[index];
      const itemRoom = life.heldItem === item.id ? life.room : item.home.room;
      const itemStage = life.construction?.target === item.home.room ? life.construction.stage : Infinity;
      const pose = view.draw(itemRoom === other ? other : id, life, itemStage, item);
      if (view.model.visible && itemRoom !== life.room) {
        view.model.position.x += (itemRoom === other ? offsetX : 0) - actorX;
        view.model.position.z += (itemRoom === other ? offsetZ : 0) - actorZ;
      }
      if (pose.active) grip = pose.hand;
    }
    const vanRoom = id === "front-yard" ? room : other === "front-yard" ? roomView(other) : undefined;
    if (vanRoom?.authored?.delivery) {
      const delivery = world.deliveries.filter(d => epoch >= d.startedAt).at(-1);
      const hand: Grip = [life.x + .49*Math.cos(life.yaw) + .43*Math.sin(life.yaw), 1.02,
        life.z + .43*Math.cos(life.yaw) - .49*Math.sin(life.yaw)];
      const target = vanRoom.authored.delivery(delivery?.item ?? "", delivery ? epoch - delivery.startedAt : 0,
        life.parcel?.lift ?? 1, life.parcel?.drop ?? 1, hand);
      if (target && life.room === "front-yard" && !listening) grip = target;
    }
    if (visible) {
      droid.model.position.set(life.x, 0, life.z);
      droid.model.rotation.y = life.yaw;
      droid.animate(life.activity, life.seconds, life.progress, life.carryingHarvest, grip);
      if (life.activity === "idle") droid.faceCamera(camera.position);
      shadow.mesh.position.set(life.x, 0.018, life.z);
    }
    resident.position.set(actorX, 0, actorZ);
    if (listening) {
      // Keep chair backs and nearby walls out of the portrait even at a tight field of view.
      for (const zone of [active, adjacent]) if (zone) roomView(zone).group.visible = false;
      droid.model.rotation.y = 0;
      droid.animate("idle", epoch % 60, 0, false);
      droid.listen?.(epoch);
      if (faceAnchor) faceAnchor.getWorldPosition(eyes);
      else eyes.set(life.x, 1.85, life.z + .32);
      const portraitDistance = Math.max(1.05, 1.02 / camera.aspect) / Math.tan(camera.fov * Math.PI / 360);
      camera.position.copy(eyes);
      camera.position.z += Math.max(1.85, portraitDistance * .68);
      camera.lookAt(eyes);
      droid.faceCamera(camera.position);
      renderer.clippingPlanes = noCuts;
      portraitLight.visible = true;
      for (const {view} of belongings) view.model.visible = view.water.visible = false;
    }
    renderer.render(scene, camera);
    if (listening) {
      portraitLight.visible = false;
      for (const zone of [active, adjacent]) if (zone) roomView(zone).group.visible = true;
    }
  }
  // Cap the clock-driven motion on the always-on panel. A pinned empty room needs only a presence check.
  function frame() {
    if (document.hidden || covered) return;
    const start = performance.now();
    draw();
    const period = droid.model.visible ? 1000 / 24 : 240;
    timer = window.setTimeout(
      () => {
        animation = requestAnimationFrame(frame);
      },
      Math.max(0, period - (performance.now() - start) - 7),
    );
  }
  function wake() {
    clearTimeout(timer);
    cancelAnimationFrame(animation);
    frame();
  }
  function resize() {
    const width = host.clientWidth,
      height = host.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    // Keep the entire footprint in frame in portrait as well as on the 800 x 480 panel.
    distance = Math.max(7.85, 4.65 / (Math.tan((camera.fov * Math.PI) / 360) * camera.aspect));
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    lastEmptyFrame = null;
    if (!covered) draw(true);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  document.addEventListener("visibilitychange", wake);
  wake();
  // Geometry probes use room-local coordinates, including when a second room is on screen.
  function inspectLocal<T>(id: RoomId, inspect: (view: View) => T): T {
    const view = roomView(id);
    const { x, z } = view.group.position;
    view.group.position.set(0, 0, 0);
    try { return inspect(view); }
    finally { view.group.position.set(x, 0, z); }
  }
  return {
    rehearse(id: RoomId) {
      return inspectLocal(id, view => rehearseRoom(roomById[id], view, world));
    },
    inspectContact(id: RoomId, target: string) {
      draw(true);
      return inspectLocal(id, view => measureContact(droid.model, view, target));
    },
    inspectFixture(id: string) {
      const fixture = world.plan.fixtures.find((f) => f.id === id);
      if (!fixture) throw new Error("Unknown fixture " + id);
      if (!fixture.states?.length) return { room: fixture.room };
      return inspectLocal(fixture.room, view => {
        const part =
          view.authored?.model.getObjectByName(id) ??
          view.decor?.model.getObjectByName(id) ??
          view.site.model.getObjectByName(id);
        if (!part) throw new Error("Missing fixture model " + id);
        part.updateWorldMatrix(true, false);
        return {
          state: fixture.state,
          room: fixture.room,
          visible: part.visible,
          matrix: part.matrixWorld.toArray(),
          rotation: part.rotation.toArray().slice(0, 3),
        };
      });
    },
    inspectItem(id: string) {
      draw(true);
      const entry = belongings.find(({ item }) => item.id === id);
      if (!entry) throw new Error("Unknown possession " + id);
      const item = world.plan.possessions.find((i) => i.id === id)!;
      const view = entry.view;
      const origin = view.model.getWorldPosition(new Vector3());
      const hand = droid.model.getObjectByName("tool-grip");
      return {
        state: item.state,
        placement: item.placement,
        home: item.home.room,
        variants: Object.fromEntries(
          (item.states ?? []).flatMap((s) => {
            const mesh = view.model.getObjectByName(item.id + "-" + s);
            return mesh ? [[s, mesh.visible]] : [];
          }),
        ),
        visible: view.model.visible,
        count: scene.getObjectsByProperty("name", id).length,
        gripDistance:
          hand && droid.model.visible && view.model.visible
            ? hand.getWorldPosition(new Vector3()).distanceTo(origin)
            : null,
        flow: view.water.visible && view.water.children.length > 0,
        position: origin.toArray(),
      };
    },
    configure(
      target: RoomId | null,
      mode: Lighting,
      mapOpen: boolean,
      currentJob: Job | null = null,
      nextWorld = world,
      attentive = false,
    ) {
      if (world !== nextWorld) lastEmptyFrame = null;
      listening = attentive;
      world = nextWorld;
      job = currentJob;
      pinned = target;
      lighting = mode;
      covered = mapOpen;
      wake();
    },
    dispose() {
      covered = true;
      clearTimeout(timer);
      cancelAnimationFrame(animation);
      document.removeEventListener("visibilitychange", wake);
      observer.disconnect();
      for (const { shell, decor, site, authored } of cache.values()) {
        site.dispose();
        authored?.dispose();
        shell.dispose();
        if (decor !== reading) decor?.dispose();
      }
      reading.dispose();
      droid.dispose();
      for (const { view } of belongings) view.dispose();
      shadow.dispose();
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
