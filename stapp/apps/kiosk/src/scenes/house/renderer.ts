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
  PlaneGeometry,
  Scene,
  WebGLRenderer,
  Vector3,
} from "three";
import { createDroid } from "../robot";
import { createRobotFurnishings } from "../robotFurnishings";
import { createInterior } from "./interiors";
import { createOutdoors } from "./outdoors";
import { createShell } from "./shell";
import { lightsOff, property, roomById, type Grip, type Job, type Lighting, type RoomId } from "./plan";
import { defaultWorld, type HouseWorld } from "./life";
import { createSite, type AreaModel } from "./site";
import { areaModels } from "./area-models";
import { createPossession } from "./possessions";
import { rehearseRoom, measureContact } from "./rehearse";

type View = {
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
  scene.add(fill, sun);
  const droid = createDroid();
  droid.model.scale.setScalar(0.68);
  // Furniture shadows are baked on room changes. Only the droid's contact shadow follows its feet.
  droid.model.traverse((part) => {
    part.castShadow = false;
  });
  const shadow = contactShadow();
  scene.add(droid.model, shadow.mesh);
  const belongings = property.possessions.map((item) => ({ item, view: createPossession(item) }));
  for (const { view } of belongings) scene.add(view.model, view.water);
  const cache = new Map<RoomId, View>();
  let lastEmptyFrame: string | null = null;
  let active: RoomId | undefined, previousNight: boolean | undefined, previousStage: number | undefined;
  let job: Job | null = null;
  let pinned: RoomId | null = null,
    lighting: Lighting = "auto",
    covered = false;
  let animation = 0,
    timer = 0;
  function show(id: RoomId) {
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
        shell: createShell(id),
        decor,
        site: createSite(roomById[id]),
        authored: Object.hasOwn(areaModels, id) ? areaModels[id]() : undefined,
      };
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
    if (active !== id) {
      const prev = active && cache.get(active);
      if (prev) {
        scene.remove(prev.shell.model, prev.site.model);
        if (prev.decor) scene.remove(prev.decor.model);
        if (prev.authored) scene.remove(prev.authored.model);
      }
      scene.add(view.shell.model, view.site.model);
      if (view.decor) scene.add(view.decor.model);
      if (view.authored) scene.add(view.authored.model);
      active = id;
      previousNight = undefined;
      previousStage = undefined;
      renderer.shadowMap.needsUpdate = true;
    }
    return view;
  }
  function draw(force = false) {
    const now = new Date();
    const life = world.life.sample(now.getTime() / 1000, job);
    const id = pinned && roomById[pinned] ? pinned : life.room;
    const { shell, decor, authored, site } = show(id);
    const construction = life.construction?.target === id ? life.construction : undefined;
    const stage = construction?.stage ?? Infinity;
    const dark = lightsOff(lighting, now);
    const present = life.room === id;
    // An empty room can stay on screen indefinitely with no GPU work between visible changes.
    const emptyFrame = present
      ? null
      : [
          id,
          dark,
          Math.round(stage * 50),
          life.heldItem,
          id === "kitchen" && life.harvestOnDish,
          id === "greenhouse" ? Math.round(life.cropSize * 100) : 0,
        ].join("/");
    if (!force && emptyFrame !== null && lastEmptyFrame === emptyFrame) return;
    lastEmptyFrame = emptyFrame;
    if (dark !== previousNight) {
      previousNight = dark;
      shell.setNight(dark);
      decor?.setNight(dark);
      authored?.setNight(dark);
      site.setNight(dark);
      // Low, cool skylight keeps silhouettes readable after the practical fixtures turn off.
      fill.color.set(dark ? "#b1c6ed" : "#fff1da");
      fill.groundColor.set(dark ? "#657397" : "#afbfc5");
      fill.intensity = dark ? 0.45 : 1.55;
      sun.color.set(dark ? "#afc8ff" : "#fff0db");
      sun.intensity = dark ? 0.27 : 2.45;
      backdrop.set(dark ? "#131e32" : "#8399a0");
    }
    if (previousStage !== stage || force) {
      const wasBuilding = Number.isFinite(previousStage);
      if (construction || wasBuilding) renderer.shadowMap.needsUpdate = true;
      previousStage = stage;
      site.setConstruction(stage);
      shell.setConstruction(
        construction && (job?.newRooms?.includes(id) || (job?.newRoom && job.target === id))
          ? stage / construction.total
          : Infinity,
      );
      if (authored?.setConstruction) authored.setConstruction(stage, roomById[id].stages?.length ?? 4);
      else if (authored) authored.model.visible = !construction;
    }
    droid.model.visible = present;
    shadow.mesh.visible = present;
    shell.setDoors(present ? life.x : Infinity, present ? life.z : Infinity);
    authored?.update?.(present ? life.activity : "empty", life.progress, life.cropSize, life.harvestOnDish);
    decor?.update?.(present ? life.activity : "empty", life.progress, life.cropSize, life.harvestOnDish);
    let grip: Grip | undefined;
    for (const [index, { view }] of belongings.entries()) {
      const item = world.plan.possessions[index];
      const pose = view.draw(id, life, id === item.home.room ? stage : Infinity, item);
      if (pose.active) grip = pose.hand;
    }
    if (present) {
      droid.model.position.set(life.x, 0, life.z);
      droid.model.rotation.y = life.yaw;
      droid.animate(life.activity, life.seconds, life.progress, life.carryingHarvest, grip);
      if (life.activity === "idle") droid.faceCamera(camera.position);
      shadow.mesh.position.set(life.x, 0.018, life.z);
    }
    renderer.render(scene, camera);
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
    const distance = Math.max(7.85, 4.65 / (Math.tan((camera.fov * Math.PI) / 360) * camera.aspect));
    camera.position.set(0, 2.58 + (distance - 7.85) * 0.07, distance);
    camera.lookAt(0, 1.82, -0.36);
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
  return {
    rehearse(id: RoomId) {
      return rehearseRoom(roomById[id], show(id), world);
    },
    inspectContact(id: RoomId, target: string) {
      draw(true);
      return measureContact(droid.model, show(id), target);
    },
    inspectFixture(id: string) {
      const fixture = world.plan.fixtures.find((f) => f.id === id);
      if (!fixture) throw new Error("Unknown fixture " + id);
      if (!fixture.states?.length) return { room: fixture.room };
      const view = show(fixture.room);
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
    ) {
      if (world !== nextWorld) lastEmptyFrame = null;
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
