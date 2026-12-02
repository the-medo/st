import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../src/scenes/house/manifest";
import { buildProperty } from "../scripts/build-property.mjs";

// Exercise the property packaging path from a clean checkout, using household-independent assets.
export async function testProperty() {
  const temp = await mkdtemp(join(tmpdir(), "faceplate-property-test-"));
  const source = join(temp, "source"), models = join(source, "models"), output = join(temp, "release");
  try {
    await mkdir(join(models, "house"), {recursive: true});
    await mkdir(join(models, "areas"), {recursive: true});
    const toolroom = { ...manifest.rooms[0], id: "toolroom", name: "Toolroom", kind: "extension", col: -2, row: 0,
      purpose: {activity:"using", label:"Sorting tools", x:0, z:0, yaw:0} };
    const rooms = [...manifest.rooms.map(room => ({...room, name: room.id[0].toUpperCase() + room.id.slice(1)})), toolroom];
    await writeFile(join(source, "property.json"), JSON.stringify({...manifest, rooms, doors: [...manifest.doors, ["garden", "toolroom"]]}));
    await writeFile(join(models, "furniture.ts"), `
      import { createKit } from "./house/kit";
      export function furniture() {
        const kit = createKit();
        kit.box(kit.model, kit.paint("#9f8c64"), 0, 0.6, 0, 0.5, 1.2, 0.5);
        return {model:kit.model, dispose:kit.dispose, setNight() {}};
      }
    `);
    await writeFile(join(models, "robot.ts"), `
      import { furniture } from "./furniture";
      export const createDroid = () => ({...furniture(), animate() {}, faceCamera() {}});
    `);
    await writeFile(join(models, "robotFurnishings.ts"), 'export { furniture as createRobotFurnishings } from "./furniture";');
    await writeFile(join(models, "house/interiors.ts"), 'export { furniture as createInterior } from "../furniture";');
    await writeFile(join(models, "house/outdoors.ts"), 'export { furniture as createOutdoors } from "../furniture";');
    const custom = join(models, "areas/toolroom.ts");
    await writeFile(join(temp, "outside.ts"), 'export const material = "test";');
    await writeFile(custom, 'import { material } from "../../../../outside.ts"; export function createArea() { return material; }');
    await assert.rejects(() => buildProperty(source, output), /Unsupported property model import/);
    await writeFile(custom, 'export { furniture as createArea } from "../furniture";');
    await buildProperty(source, output);
    return { html: await readFile(join(output, "index.html"), "utf8"), roomCount: rooms.length };
  } finally { await rm(temp, {recursive:true, force:true}); }
}
