import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Shape,
  type BufferGeometry,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Theme } from "../themes";

// Segments run clockwise around the perimeter from the top, with the middle bar last.
const digits = ["abcdef", "bc", "abdeg", "abcdg", "bcfg", "acdfg", "acdefg", "abc", "abcdefg", "abcdfg"];
const bars = [
  [0, 0.64, 0],
  [0.32, 0.32, 1],
  [0.32, -0.32, 1],
  [0, -0.64, 0],
  [-0.32, -0.32, 1],
  [-0.32, 0.32, 1],
  [0, 0, 0],
];

function segment() {
  const outline = new Shape();
  const tip = 0.297,
    shoulder = 0.237,
    halfThickness = 0.055;
  outline.moveTo(-tip, 0);
  outline.lineTo(-shoulder, halfThickness);
  outline.lineTo(shoulder, halfThickness);
  outline.lineTo(tip, 0);
  outline.lineTo(shoulder, -halfThickness);
  outline.lineTo(-shoulder, -halfThickness);
  outline.closePath();
  return new ExtrudeGeometry(outline, {
    depth: 0.023,
    bevelEnabled: true,
    bevelSize: 0.005,
    bevelThickness: 0.006,
    bevelSegments: 1,
  });
}

// One small texture supplies the soft spill around every illuminated, solid LED bar.
function glowTexture() {
  const tile = document.createElement("canvas");
  tile.width = 96;
  tile.height = 48;
  const ctx = tile.getContext("2d")!;
  ctx.filter = "blur(5px)";
  ctx.strokeStyle = "white";
  ctx.lineWidth = 12;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(20, 24);
  ctx.lineTo(76, 24);
  ctx.stroke();
  return new CanvasTexture(tile);
}

export function createDigitalClock() {
  const model = new Group();
  const width = 6.25;
  const body = new MeshStandardMaterial({ color: "#34383c", roughness: 0.55, metalness: 0.28 });
  const trim = new MeshStandardMaterial({ color: "#52575b", roughness: 0.33, metalness: 0.65 });
  const glass = new MeshStandardMaterial({ color: "#0d1218", roughness: 0.34, metalness: 0.18 });
  const rubber = new MeshStandardMaterial({ color: "#191c20", roughness: 0.96 });
  const led = new MeshBasicMaterial();
  const colon = new MeshBasicMaterial();
  const geometries = new Set<BufferGeometry>();
  function part(geometry: BufferGeometry, material: Material, x: number, y: number, z: number) {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    model.add(mesh);
    geometries.add(geometry);
    return mesh;
  }

  const centerY = 1.28;
  const foot = new RoundedBoxGeometry(0.72, 0.24, 0.65, 2, 0.06);
  for (const x of [-2.26, 2.26]) part(foot, rubber, x, 0.12, 0);
  part(new RoundedBoxGeometry(width, 2.14, 1.12, 4, 0.16), body, 0, centerY, -0.145);
  part(new RoundedBoxGeometry(5.96, 1.9, 0.115, 3, 0.055), trim, 0, centerY, 0.399);
  part(new RoundedBoxGeometry(5.87, 1.81, 0.072, 3, 0.033), glass, 0, centerY, 0.44);
  const fastener = new CylinderGeometry(0.035, 0.035, 0.012, 12).rotateX(Math.PI / 2);
  for (const x of [-3.0, 3.0]) {
    for (const y of [-0.82, 0.82]) part(fastener, rubber, x, centerY + y, 0.416);
  }
  const button = new RoundedBoxGeometry(0.4, 0.07, 0.21, 2, 0.023);
  for (const x of [1.73, 2.26]) part(button, rubber, x, centerY + 1.08, 0);

  const digitCenters = [-2.04, -0.82, 0.82, 2.04];
  const digitScale = 1.17;
  const luminousBars = new InstancedMesh(segment(), led, digitCenters.length * bars.length);
  const texture = glowTexture();
  const haloMaterial = new MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 0.19,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const halos = new InstancedMesh(new PlaneGeometry(0.85, 0.425), haloMaterial, luminousBars.count);
  model.add(luminousBars, halos);
  const marker = new Object3D();
  marker.scale.setScalar(digitScale);
  for (const [i, x] of digitCenters.entries()) {
    for (const [j, [dx, dy, vertical]] of bars.entries()) {
      marker.position.set(x + dx * digitScale, centerY + dy * digitScale, 0.483);
      marker.rotation.z = (vertical * Math.PI) / 2;
      marker.updateMatrix();
      luminousBars.setMatrixAt(i * 7 + j, marker.matrix);
      halos.setMatrixAt(i * 7 + j, marker.matrix);
    }
  }

  const dot = new CylinderGeometry(0.066, 0.066, 0.025, 16).rotateX(Math.PI / 2);
  for (const dy of [-0.28, 0.28]) {
    part(dot, colon, 0, centerY + dy, 0.5).castShadow = false;
  }

  const on = new Color(),
    off = new Color("#0d1014"),
    dark = new Color(0x000000);
  function setTime(time: string) {
    const numbers = time.replaceAll(":", "");
    for (let i = 0; i < numbers.length; i++) {
      const active = digits[Number(numbers[i])];
      for (let j = 0; j < bars.length; j++) {
        const lit = active.includes("abcdefg"[j]);
        luminousBars.setColorAt(i * 7 + j, lit ? on : off);
        halos.setColorAt(i * 7 + j, lit ? on : dark);
      }
    }
    luminousBars.instanceColor!.needsUpdate = halos.instanceColor!.needsUpdate = true;
  }
  return {
    model,
    width,
    setTime,
    setFinish(theme: Theme) {
      on.set(theme.accent).lerp(new Color("#fff9eb"), 0.18);
      colon.color.copy(on);
      body.color.set(theme.enclosure).lerp(new Color("#606369"), 0.72);
    },
    dispose() {
      halos.dispose();
      halos.geometry.dispose();
      haloMaterial.dispose();
      texture.dispose();
      luminousBars.dispose();
      luminousBars.geometry.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const material of [body, trim, glass, rubber, led, colon]) material.dispose();
    },
  };
}
