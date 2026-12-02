import {
  Color,
  Float32BufferAttribute,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  SpotLight,
  Scene,
  type Vector3,
  WebGLRenderer,
} from "three";

export type RoomExhibit = {
  model: Object3D;
  width: number;
  faceCamera?: (position: Vector3) => void;
  furnishings?: { model: Object3D; layout: (halfWidth: number) => void };
};

// Exhibits face +Z. The furnishings' origin is where the floor meets the back wall.
export function createRoom(host: HTMLElement, exhibit: RoomExhibit) {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: "low-power" });
  renderer.domElement.setAttribute("aria-hidden", "true");
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new Scene();
  const camera = new PerspectiveCamera(38, 1, 0.1, 30);
  camera.position.set(0, 0.52, 6.4);
  camera.lookAt(0, -0.02, -0.7); // Fixed in front of the opening, slightly above the exhibit.
  const shell = new Group();
  scene.add(shell);

  // The enclosure is scaled horizontally to fit the opening. Its contents retain their proportions.
  const halfHeight = 2;
  const back = -2.6,
    front = 1.0,
    depth = front - back,
    middle = (front + back) / 2;
  const wall = new MeshStandardMaterial({ roughness: 0.88, metalness: 0.12, vertexColors: true });
  const floor = new MeshStandardMaterial({ roughness: 0.78, metalness: 0.16, vertexColors: true });
  const ceiling = new MeshStandardMaterial({ roughness: 0.87, vertexColors: true });
  const seam = new MeshBasicMaterial({ color: "#161b20" });
  const diffuser = new MeshBasicMaterial({ color: "#e9e9dc" });

  function panel(
    width: number,
    height: number,
    material: typeof wall | typeof seam,
    x: number,
    y: number,
    z: number,
    rx = 0,
    ry = 0,
  ) {
    const geometry = new PlaneGeometry(
      width,
      height,
      material.vertexColors ? 32 : 1,
      material.vertexColors ? 24 : 1,
    );
    // Bake soft contact shading where the walls meet. It costs no extra render passes.
    if (material.vertexColors) {
      const uv = geometry.getAttribute("uv");
      const colors: number[] = [];
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i),
          v = uv.getY(i);
        const horizontal = Math.min(u, 1 - u),
          vertical = Math.min(v, 1 - v);
        const shade = 1 - 0.19 * Math.exp(-horizontal * 26) - 0.23 * Math.exp(-vertical * 19);
        colors.push(shade, shade, shade);
      }
      geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    }
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, 0);
    mesh.receiveShadow = true;
    shell.add(mesh);
    return mesh;
  }
  panel(2, 4, wall, 0, 0, back);
  panel(depth, 4, wall, -1, 0, middle, 0, Math.PI / 2);
  panel(depth, 4, wall, 1, 0, middle, 0, -Math.PI / 2);
  panel(2, depth, floor, 0, -halfHeight, middle, -Math.PI / 2);
  panel(2, depth, ceiling, 0, halfHeight, middle, Math.PI / 2);

  // Thin recessed joints and one ceiling light give the otherwise plain enclosure scale.
  panel(2, 0.025, seam, 0, -halfHeight + 0.045, back + 0.003);
  for (const side of [-1, 1]) {
    panel(depth, 0.025, seam, side * 0.999, -halfHeight + 0.045, middle, 0, (-side * Math.PI) / 2);
  }
  panel(1.05, 0.24, seam, 0, halfHeight - 0.006, -0.8, Math.PI / 2);
  panel(1.0, 0.12, diffuser, 0, halfHeight - 0.008, -0.8, Math.PI / 2);

  scene.add(new HemisphereLight(0xfff4e3, 0xa2b3c9, 1.0));
  const overhead = new SpotLight(0xfff0de, 32, 0, 1.32, 0.94);
  overhead.position.set(0, halfHeight - 0.18, -0.78);
  overhead.target.position.set(0, -1.65, -2.05);
  scene.add(overhead, overhead.target);
  const key = new DirectionalLight(0xffefdf, 1.75);
  key.position.set(-2.8, 4.5, 3.8);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 5, bottom: -5, near: 0.1, far: 18 });
  key.shadow.normalBias = 0.015;
  key.shadow.radius = 3;
  scene.add(key);

  const stand = new Group();
  stand.position.set(0, -halfHeight, -0.7);
  stand.add(exhibit.model);
  scene.add(stand);
  if (exhibit.furnishings) {
    exhibit.furnishings.model.position.set(0, -halfHeight, back);
    scene.add(exhibit.furnishings.model);
  }
  const render = () => renderer.render(scene, camera);
  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    shell.scale.x = halfHeight * camera.aspect;
    stand.scale.setScalar(Math.min(1, (shell.scale.x * 1.8) / exhibit.width));
    exhibit.furnishings?.layout(shell.scale.x);
    exhibit.faceCamera?.(camera.position);
    renderer.setSize(width, height, false);
    renderer.shadowMap.needsUpdate = true;
    render();
  }

  host.appendChild(renderer.domElement);
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  return {
    render,
    setFinish(color: string) {
      wall.color.set(color).lerp(new Color("#696c6d"), 0.55);
      floor.color.copy(wall.color).multiplyScalar(0.73);
      ceiling.color.copy(wall.color).multiplyScalar(0.86);
    },
    dispose() {
      observer.disconnect();
      for (const surface of shell.children) (surface as Mesh).geometry.dispose();
      for (const material of [wall, floor, ceiling, seam, diffuser]) material.dispose();
      key.shadow.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
