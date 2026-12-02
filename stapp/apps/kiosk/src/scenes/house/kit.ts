import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export function createKit() {
  const model = new Group();
  const shapes = new Set<BufferGeometry>();
  const finishes = new Set<Material>();
  function group(parent = model) {
    const child = new Group();
    parent.add(child);
    return child;
  }
  function paint(color: string, roughness = 0.72, metalness = 0) {
    const finish = new MeshStandardMaterial({ color, roughness, metalness });
    finishes.add(finish);
    return finish;
  }
  function mesh(parent: Group, geo: BufferGeometry, mat: Material, x: number, y: number, z: number) {
    const part = new Mesh(geo, mat);
    part.position.set(x, y, z);
    part.castShadow = part.receiveShadow = true;
    parent.add(part);
    shapes.add(geo);
    finishes.add(mat);
    return part;
  }
  function box(
    parent: Group,
    mat: Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    radius = 0,
  ) {
    const geo = radius ? new RoundedBoxGeometry(w, h, d, 2, radius) : new BoxGeometry(w, h, d);
    return mesh(parent, geo, mat, x, y, z);
  }
  function rod(parent: Group, mat: Material, from: Vector3, to: Vector3, rTop: number, rBottom = rTop) {
    const axis = to.clone().sub(from);
    const center = from.clone().lerp(to, 0.5);
    const part = mesh(
      parent,
      new CylinderGeometry(rTop, rBottom, axis.length(), 12),
      mat,
      center.x,
      center.y,
      center.z,
    );
    part.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize());
    return part;
  }
  return {
    model,
    group,
    paint,
    mesh,
    box,
    rod,
    dispose() {
      for (const shape of shapes) shape.dispose();
      for (const finish of finishes) finish.dispose();
    },
  };
}
