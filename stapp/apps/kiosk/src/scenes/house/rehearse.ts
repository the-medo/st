import { Box3, Euler, Group, InstancedMesh, Matrix4, Mesh, Triangle, Vector3, type Object3D } from "three";
import { defaultWorld } from "./life";
import { possessionPose } from "./possessions";
import type { Point, Room } from "./plan";

type Model = { model: Group };
type Fixtures = { decor?: Model; authored?: Model; site: Model };
type Solid = { mesh: Mesh; transform: Matrix4; triangles?: Triangle[]; bounds: Box3; names: string[]; description: string };
type Moment = {epoch: number; activity: string; room: string; target?:string; item?: {id:string; held:boolean; flow:boolean; home?:number[]}};
const footRadius = 0.30;

function solids(models: (Model | undefined)[], localFromWorld?: Matrix4) {
  const result: Solid[] = [];
  for (const piece of models) {
    if (!piece) continue;
    piece.model.updateWorldMatrix(true, true);
    piece.model.traverseVisible(object => {
      if (!(object instanceof Mesh) || !object.geometry || object.material?.visible === false) return;
      const geometry = object.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const names = [];
      for (let ancestor: Object3D | null = object; ancestor; ancestor = ancestor.parent) if (ancestor.name) names.push(ancestor.name);
      const instances = object instanceof InstancedMesh ? object.count : 1;
      for (let i=0; i<instances; i++) {
        const transform = new Matrix4();
        if (object instanceof InstancedMesh) object.getMatrixAt(i,transform);
        transform.premultiply(object.matrixWorld);
        if (localFromWorld) transform.premultiply(localFromWorld);
        const bounds: Box3 = geometry.boundingBox.clone().applyMatrix4(transform);
        if (bounds.isEmpty() || bounds.max.y < .19 || bounds.min.y > 2.85) continue;
        const center = bounds.getCenter(new Vector3()).toArray().map(n => n.toFixed(2)).join(", ");
        result.push({mesh:object, transform, bounds, names, description: (names[0] || "mesh") + " at (" + center + ")"});
      }
    });
  }
  return result;
}

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high));
function blocks(point: Point, solid: Solid) {
  const {min, max} = solid.bounds;
  if (max.y < .26 || min.y > 2.12) return false;
  const dx = point.x - clamp(point.x, min.x, max.x), dz = point.z - clamp(point.z, min.z, max.z);
  if (dx * dx + dz * dz >= footRadius * footRadius) return false;
  const volume = new Box3(new Vector3(point.x-footRadius,.26,point.z-footRadius),
    new Vector3(point.x+footRadius,2.12,point.z+footRadius));
  // A rotated rod, canopy, or distant terrain can have a large world-aligned box.
  // Intersect the actual triangles before treating its empty bounding-box corners as solid.
  return triangles(solid).some(triangle => volume.intersectsTriangle(triangle));
}

function triangles(solid:Solid) {
  if (!solid.triangles) {
    const {geometry} = solid.mesh;
    const positions = geometry.getAttribute("position"), index = geometry.getIndex();
    const vertex = (i: number) => new Vector3().fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(solid.transform);
    solid.triangles = [];
    for (let i=0; i<(index?.count ?? positions.count); i+=3) solid.triangles.push(new Triangle(vertex(i),vertex(i+1),vertex(i+2)));
  }
  return solid.triangles;
}

function withinReach(room: Room, geometry: Solid[], p: {x:number; z:number; yaw:number; target?:string; activity:string}) {
  // At least one hand must be able to meet a real surface in front of the resident.
  const forward = new Vector3(Math.sin(p.yaw), 0, Math.cos(p.yaw));
  const seated = ["sitting", "reading", "working", "chilling"].includes(p.activity);
  const height = seated ? .95 : 1.27;
  const shoulder = new Vector3(p.x, height, p.z);
  const closest = new Vector3();
  const candidates = p.target ? geometry.filter(s => s.names.includes(p.target!)) : geometry;
  for (const solid of candidates) {
    const {bounds} = solid;
    const size = bounds.getSize(new Vector3());
    // Untagged floors and full walls aren't equipment. Named targets can include mounted fixtures.
    if (!p.target && (Math.max(size.x,size.z) > 5.2 || size.y > 2.8 || bounds.max.y < .35)) continue;
    bounds.clampPoint(shoulder, closest);
    if (closest.distanceTo(shoulder) > 1.15) continue;
    if (triangles(solid).some(triangle => {
      triangle.closestPointToPoint(shoulder,closest);
      const delta = closest.clone().sub(shoulder);
      return delta.length() <= 1.15 && delta.dot(forward) >= -.12;
    })) return;
  }
  throw new Error(room.id + ": station cannot reach " + (p.target ?? "a usable fixture") + " from its configured pose");
}

// World-space contact on the current animated mesh, after the renderer has applied the pose.
export function measureContact(droid: Group, view: Fixtures, target: string) {
  const grip = droid.getObjectByName("tool-grip");
  if (!grip || !droid.visible) return null;
  const hand = grip.getWorldPosition(new Vector3()), point = new Vector3();
  let best = Infinity;
  for (const solid of solids([view.authored,view.site,view.decor])) {
    if (!solid.names.includes(target) || solid.bounds.distanceToPoint(hand) > best) continue;
    for (const triangle of triangles(solid)) {
      best = Math.min(best,triangle.closestPointToPoint(hand,point).distanceTo(hand));
    }
  }
  return Number.isFinite(best) ? best : null;
}

// Rehearsal samples the same deterministic motion track and instantiated furnishings as a live scene.
export function rehearseRoom(room: Room, view: Fixtures, world = defaultWorld) {
  const {plan:property,life:{cycleSeconds:lifeCycleSeconds,sample:sampleLife}}=world;
  const {doorTo,neighbors}=property;
  const {x, z} = property.center(room.id);
  const geometry = solids([view.site, view.authored, view.decor], new Matrix4().makeTranslation(-x, 0, -z));
  for (const neighbor of neighbors(room.id)) {
    const door = doorTo(room.id, neighbor);
    for (let distance = 0; distance <= .28; distance += .08) {
      const t = 1 - distance / Math.hypot(door.x,door.z);
      const blocker = geometry.find(s => blocks({x:door.x*t,z:door.z*t}, s));
      if (blocker) throw new Error(room.id + ": doorway to " + neighbor + " blocked by " + blocker.description);
    }
  }
  const moments: Moment[] = [];
  const checked = new Set<string>();
  let previous = sampleLife(0), lastEntry: Moment | undefined, reached = false;
  // Up to 16 checks per simulated second (roughly 10 cm per walking step).
  for (let epoch = 0; epoch < lifeCycleSeconds; epoch += .0625) {
    const p = sampleLife(epoch);
    const walking = p.activity === "walking" || p.activity === "running";
    if (p.room === room.id) {
      if (previous.room !== room.id) {
        const door = doorTo(room.id, previous.room);
        if (!neighbors(room.id).includes(previous.room) || Math.hypot(door.x - p.x, door.z - p.z) > .3) {
          throw new Error(room.id + ": route does not enter through a connected doorway");
        }
        lastEntry = {epoch, activity:p.activity, room:room.id};
      }
      if (walking) {
        const purpose = room.purpose ?? ({
          reading:{activity:"reading",x:2.05,z:-1.02}, patio:{activity:"chilling",x:1.95,z:-.65},
          workroom:{activity:"working",x:1.7,z:-.45}, charging:{activity:"charging",x:-1.7,z:-.8}
        } as Record<string,{activity:string;x:number;z:number}>)[room.kind];
        // A seated resident's animation enters the final chair footprint at the station.
        const seating = purpose && ["reading","sitting","working","chilling","charging"].includes(purpose.activity) &&
          Math.hypot(p.x-purpose.x,p.z-purpose.z) < 1.25;
        const blocker = geometry.find(s => {
          if (!blocks(p, s)) return false;
          if (!seating) return true;
          // The seat directly at the seated pose supports the final lowering motion.
          // Neighboring furniture and objects above the seat are still obstructions.
          const center = s.bounds.getCenter(new Vector3()), size = s.bounds.getSize(new Vector3());
          return !(Math.abs(center.x-purpose.x)<.80 && Math.abs(center.z-purpose.z)<1.02 &&
            center.y <= 1.25 && size.x <= 2 && size.z <= 2);
        });
        if (blocker) throw new Error(room.id + ": walking route blocked by " + blocker.description + " at walking coordinates " + p.x.toFixed(2) + "," + p.z.toFixed(2));
      }
      for (const item of property.possessions) {
        if (!item.use) continue;
        const pose = possessionPose(item,p);
        const gesture = p.handling?.item === item.id ? p.handling.action : undefined;
        const phase = gesture && p.progress >= .50 && p.progress <= .55 ? gesture
          : pose.held && walking && previous.room !== room.id ? "carry" : undefined;
        const key = item.id + "/" + phase;
        if (!phase || checked.has(key)) continue;
        checked.add(key);
        moments.push({epoch, activity:p.activity, room:room.id, item:{
          id:item.id, held:pose.held, flow:pose.flow, home:pose.held ? undefined : item.home.position,
        }});
        if (phase === "use") {
          withinReach(room, geometry, {...item.use.station, activity:item.use.activity});
          if (pose.flow && item.outlet) {
            const tip = new Vector3(...item.outlet).applyEuler(new Euler(0,pose.yaw,pose.tilt,"YXZ")).add(new Vector3(...pose.position));
            const water = new Vector3(tip.x+.12*Math.cos(pose.yaw),tip.y-.48,tip.z-.12*Math.sin(pose.yaw));
            const contact = new Vector3();
            if (!geometry.some(s => s.bounds.distanceToPoint(water) < .57 && triangles(s).some(t =>
                t.closestPointToPoint(water,contact).distanceTo(water) < .57))) {
              throw new Error(room.id + ": water from " + item.name + " misses its destination");
            }
          }
        }
      }
      if (lastEntry && room.purpose && p.activity === room.purpose.activity &&
          p.label === room.purpose.label && Math.hypot(p.x - room.purpose.x, p.z - room.purpose.z) < .08) {
        if (!reached && p.progress >= .45) {
          moments.push(lastEntry);
          for (const offset of room.purpose.target ? [0,.9,1.8] : [0]) {
            moments.push({epoch:epoch+offset, activity:p.activity, room:room.id, target:room.purpose.target});
          }
          reached = true;
        }
      }
    }
    previous = p;
  }
  if (room.purpose && !reached) throw new Error(room.id + ": resident never walks in and uses its declared station");
  if (room.purpose?.target || (room.kind === "extension" && room.purpose)) withinReach(room, geometry, room.purpose);
  for (const item of property.possessions) {
    if (item.use?.room === room.id && !checked.has(item.id+"/use")) throw new Error(room.id + ": never uses " + item.name);
    if (item.home.room !== room.id) continue;
    if (item.use && (!checked.has(item.id+"/take") || !checked.has(item.id+"/return"))) {
      throw new Error(room.id + ": missing pickup or return for " + item.name);
    }
    const [x,y,z] = item.home.position;
    const station = item.home.station;
    if (Math.hypot(x-station.x,y-1.30,z-station.z) > 1.18) {
      throw new Error(room.id + ": resident cannot reach the grip of " + item.name);
    }
  }
  return moments;
}
