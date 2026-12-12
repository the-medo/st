import {
  Box3,
  CanvasTexture,
  Color,
  DirectionalLight,
  Frustum,
  Group,
  HemisphereLight,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Scene,
  Sphere,
  WebGLRenderer,
  Vector3,
} from "three";
import { createDroid } from "../robot";
import { createRobotFurnishings } from "../robotFurnishings";
import { createInterior } from "./interiors";
import { createOutdoors } from "./outdoors";
import { cameraPassage } from "./passage";
import { createHouseholdProps } from "./household";
import { createShell } from "./shell";
import { lightsOff, property, roomById, roomDepth, type Grip, type Job, type Lighting, type RoomId } from "./plan";
import { defaultWorld, type HouseWorld } from "./life";
import { createSite, type AreaModel, type LandscapeModel } from "./site";
import { areaModels, createLandscape } from "./area-models";
import { createPossession } from "./possessions";
import { rehearseRoom, measureContact } from "./rehearse";

type View = {
  group: Group;
  bounds: Box3;
  animated?: boolean;
  crop?: number;
  harvest?: boolean;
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
  const camera = new PerspectiveCamera(38, 1, 0.12, 100);
  const fill = new HemisphereLight("#fff1da", "#afbfc5", 1.58);
  const sun = new DirectionalLight("#fff0d9", 2.4);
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
  const house = new Group();
  scene.add(house);
  const landscape: LandscapeModel | undefined = createLandscape();
  if (landscape) house.add(landscape.model);
  const belongings = property.possessions.map((item) => ({ item, view: createPossession(item) }));
  for (const {view} of belongings) house.add(view.water); // Drops are positioned in world coordinates.
  const views = new Map<RoomId, View>();
  for (const spec of property.rooms) {
    const {id, kind} = spec;
    const decor = kind === "reading" ? reading
      : kind === "patio" || kind === "greenhouse" || kind === "garden" ? createOutdoors(kind)
      : kind === "extension" ? undefined : createInterior(kind);
    const group = new Group(), shell = createShell(id), site = createSite(spec);
    const authored = Object.hasOwn(areaModels, id) ? areaModels[id]() : undefined;
    const {x, z} = property.center(id);
    group.position.set(x, 0, z);
    group.add(shell.model, site.model);
    if (decor) group.add(decor.model);
    if (authored) group.add(authored.model);
    house.add(group);
    const bounds = new Box3().setFromObject(group).expandByScalar(0.35);
    views.set(id, {group, bounds, shell, site, decor, authored});
  }
  const household = createHouseholdProps(views);
  let lastEmptyFrame: string | null = null;
  let previousNight: boolean | undefined;
  const frustum = new Frustum(), projection = new Matrix4(), actor = new Sphere(new Vector3(), 1.65);
  let distance = 7.85;
  const frontCut = new Plane(new Vector3(0, 0, -1), 0);
  const cutPlanes = [frontCut], noCuts: Plane[] = [];
  let job: Job | null = null;
  let listening = false;
  let followMotion = true;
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
  type Life = ReturnType<typeof world.life.sample>;
  function prepareRoom(id: RoomId, view: View, dark: boolean, life: Life, animate: boolean) {
    if (view.world !== world) {
      for (const fixture of world.plan.fixtures) {
        if (fixture.room !== id || !fixture.state) continue;
        view.decor?.setObjectState?.(fixture.id, fixture.state);
        view.authored?.setObjectState?.(fixture.id, fixture.state);
      }
      view.world = world;
      renderer.shadowMap.needsUpdate = true;
    }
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
    // Update an unattended room once when its resident leaves or its persistent contents change.
    const crop = roomById[id].kind === "greenhouse" ? life.cropSize : undefined;
    const harvest = roomById[id].kind === "kitchen" ? life.harvestOnDish : undefined;
    if (animate || view.animated !== animate || crop !== view.crop || harvest !== view.harvest) {
      const activity = life.room === id ? life.activity : "empty";
      view.authored?.update?.(activity, life.progress, life.cropSize, life.harvestOnDish, animate);
      view.decor?.update?.(activity, life.progress, life.cropSize, life.harvestOnDish, animate);
      view.animated = animate;
      view.crop = crop;
      view.harvest = harvest;
    }
  }
  function draw(force = false) {
    const now = new Date(), epoch = now.getTime() / 1000;
    const life = world.life.sample(epoch, job);
    const id = pinned ?? life.room, room = views.get(id)!;
    const pass = cameraPassage(world.plan, epoch, life, (time) => world.life.sample(time, job));
    followMotion = listening || id === life.room || id === pass?.other;
    const {x: cx, z: cz} = room.group.position;
    const origin = views.get(life.room)!.group.position;
    resident.position.copy(origin);
    const x = origin.x + life.x, z = origin.z + life.z;
    const blend = !pinned && pass ? pass.blend : 0;
    const focusX = cx + (pass?.dx ?? 0) * blend, focusZ = cz + (pass?.dz ?? 0) * blend;
    const lift = 4 * blend * (1 - blend);
    camera.position.set(focusX, 2.98 + (distance - 7.85) * 0.07 + lift * (pass?.dz ? 4.8 : 1.8),
      focusZ + distance + lift * 0.65);
    camera.lookAt(focusX, 1.82 - lift * 0.5, focusZ - 0.36);
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // Cut the camera-facing edge at the same depth across all rooms, including during a crossing.
    frontCut.constant = focusZ + roomDepth / 2 - 0.13;
    renderer.clippingPlanes = listening ? noCuts : cutPlanes;
    actor.center.set(x, 1.1, z);
    const visible = listening || (frustum.intersectsSphere(actor) && z - actor.radius <= frontCut.constant);
    const dark = lightsOff(lighting, now);
    const movingLandscape = landscape?.animateFrom?.includes(id);
    const spec = roomById[id];
    const trip = world.household?.trip;
    const visiting = !!trip && !job && !life.parcel && epoch >= trip.start && epoch < trip.end;
    const motion = household.draw(world.household, epoch, id, !!spec.openAir || id === "patio" || id === "garden", visiting);
    const ambient = motion || room.decor?.ambientMotion || room.authored?.ambientMotion || movingLandscape;
    const emptyFrame = visible ? null : [
      id, dark, ambient ? Math.floor(epoch * 4) : 0, life.construction?.target,
      Math.round((life.construction?.stage ?? Infinity) * 50), life.heldItem, life.harvestOnDish,
      Math.round(life.cropSize * 100), pass?.other,
    ].join("/");
    if (!force && emptyFrame !== null && lastEmptyFrame === emptyFrame) return;
    lastEmptyFrame = emptyFrame;
    for (const [zone, view] of views) {
      // Auto keeps the rest of the house asleep. Only the occupied station
      // needs task lighting, and the cinema has its own screen light.
      const working = visiting && lighting === "auto" && zone === life.room &&
        (life.activity === "working" || life.activity === "using");
      prepareRoom(zone, view, dark && !working, life, zone === id);
      const center = view.group.position;
      const neighbor = zone === life.room ? pass?.other : zone === pass?.other ? life.room : undefined;
      view.shell.setDoors(x - center.x, z - center.z, neighbor, pass?.blend);
      view.group.visible = zone === id || (view.bounds.min.z <= frontCut.constant && frustum.intersectsBox(view.bounds));
    }
    // Bake static shadows around the watched room or the shared threshold.
    const sunX = cx + (pinned ? 0 : (pass?.dx ?? 0) / 2);
    const sunZ = cz + (pinned ? 0 : (pass?.dz ?? 0) / 2);
    if (sun.target.position.x !== sunX || sun.target.position.z !== sunZ) renderer.shadowMap.needsUpdate = true;
    sun.position.set(sunX - 3.2, 7.4, sunZ - 4);
    sun.target.position.set(sunX, 0, sunZ);
    if (movingLandscape) landscape?.update?.();
    if (dark !== previousNight) {
      previousNight = dark;
      landscape?.setNight(dark);
      // Low, cool skylight keeps silhouettes readable after the practical fixtures turn off.
      fill.color.set(dark ? "#b1c6ed" : "#fff1da");
      fill.groundColor.set(dark ? "#657397" : "#afbfc5");
      fill.intensity = dark ? 0.45 : 1.55;
      sun.color.set(dark ? "#afc8ff" : "#fff0db");
      sun.intensity = dark ? 0.27 : 2.45;
      backdrop.set(dark ? "#131e32" : "#8399a0");
    }
    droid.model.visible = visible;
    shadow.mesh.visible = visible;
    let grip: Grip | undefined;
    for (const [index, { view }] of belongings.entries()) {
      const item = world.plan.possessions[index];
      const itemRoom = life.heldItem === item.id ? life.room : item.home.room;
      const itemStage = life.construction?.target === item.home.room ? life.construction.stage : Infinity;
      const parent = views.get(itemRoom)!.group;
      if (view.model.parent !== parent) parent.add(view.model);
      const pose = view.draw(itemRoom, life, itemStage, item);
      if (pose.active) grip = pose.hand;
    }
    const vanRoom = views.get("front-yard");
    if (vanRoom?.group.visible && vanRoom.authored?.delivery) {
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
      const worldGrip: Grip | undefined = grip && [origin.x + grip[0], grip[1], origin.z + grip[2]];
      droid.animate(life.activity, life.seconds, life.progress, life.carryingHarvest, worldGrip);
      if (visiting && (life.activity === "sitting" || life.activity === "using")) {
        const prop = household.focus(trip.kind);
        if (prop) {
          prop.getWorldPosition(eyes);
          if (trip.kind === "game" || trip.kind === "movie") eyes.y += 1.4;
          droid.faceCamera(eyes);
        }
      }
      if (life.activity === "idle") droid.faceCamera(camera.position);
      shadow.mesh.position.set(life.x, 0.018, life.z);
    }
    house.visible = !listening;
    portraitLight.visible = listening;
    if (listening) {
      // Keep chair backs and nearby walls out of the portrait even at a tight field of view.
      droid.model.rotation.y = 0;
      droid.animate("idle", epoch % 60, 0, false);
      droid.listen?.(epoch);
      if (faceAnchor) faceAnchor.getWorldPosition(eyes);
      else eyes.set(x, 1.85, z + .32);
      const portraitDistance = Math.max(1.05, 1.02 / camera.aspect) / Math.tan(camera.fov * Math.PI / 360);
      camera.position.copy(eyes);
      camera.position.z += Math.max(1.85, portraitDistance * .68);
      camera.lookAt(eyes);
      droid.faceCamera(camera.position);
    }
    renderer.render(scene, camera);
  }
  // Cap the clock-driven motion on the always-on panel. A pinned empty room needs only a presence check.
  function frame() {
    if (document.hidden || covered) return;
    const start = performance.now();
    draw();
    const period = followMotion ? 1000 / 24 : 240;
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
  return {
    rehearse(id: RoomId) {
      return rehearseRoom(roomById[id], views.get(id)!, world);
    },
    inspectContact(id: RoomId, target: string) {
      draw(true);
      return measureContact(droid.model, views.get(id)!, target);
    },
    inspectFixture(id: string) {
      const fixture = world.plan.fixtures.find((f) => f.id === id);
      if (!fixture) throw new Error("Unknown fixture " + id);
      if (!fixture.states?.length) return { room: fixture.room };
      const view = views.get(fixture.room)!;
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
        position: view.model.position.toArray(),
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
      lastEmptyFrame = null;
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
      for (const { shell, decor, site, authored } of views.values()) {
        site.dispose();
        authored?.dispose();
        shell.dispose();
        if (decor !== reading) decor?.dispose();
      }
      landscape?.dispose();
      reading.dispose();
      droid.dispose();
      for (const { view } of belongings) view.dispose();
      household.dispose();
      shadow.dispose();
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
