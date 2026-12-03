import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../src/scenes/house/manifest";
import type { Property } from "../src/scenes/house/plan";
import { checkObjectLocations } from "./object-locations";
import { buildProperty } from "../scripts/build-property.mjs";

// Exercise the property packaging path from a clean checkout, using household-independent assets.
export async function testProperty() {
  const temp = await mkdtemp(join(tmpdir(), "faceplate-property-test-"));
  const source = join(temp, "source"), models = join(source, "models"), output = join(temp, "release");
  try {
    await mkdir(join(models, "house"), {recursive: true});
    await mkdir(join(models, "areas"), {recursive: true});
    const toolroom = { ...manifest.rooms[0], id: "toolroom", name: "Toolroom", kind: "extension", col: -2, row: 0,
      purpose: {activity:"using", target:"barbell", label:"Lifting weights", x:0, z:0, yaw:Math.PI} };
    const rooms = [...manifest.rooms.map(room => ({...room, name: room.id[0].toUpperCase() + room.id.slice(1)})), toolroom];
    const plan = {...manifest, rooms, doors: [...manifest.doors, ["garden", "toolroom"]]};
    const save = (rooms:unknown[]) => writeFile(join(source,"property.json"), JSON.stringify({...plan, rooms}));
    await save(rooms);
    await writeFile(join(models, "furniture.ts"), `
      import { createKit } from "./house/kit";
      export function furniture() {
        const kit = createKit();
        kit.box(kit.model, kit.paint("#9f8c64"), 2.7, 0.6, -2.35, 0.5, 1.2, 0.5);
        return {model:kit.model, dispose:kit.dispose, setNight() {}};
      }
    `);
    await writeFile(join(models, "robot.ts"), `
      import { createKit } from "./house/kit";
      export function createDroid() {
        const kit = createKit();
        kit.box(kit.model, kit.paint("#9f8c64"),0,1.3,0,.8,2,.6);
        const grip=kit.group(); grip.name="tool-grip"; grip.position.set(0,1.5,.7);
        return {model:kit.model, dispose:kit.dispose, animate(){}, faceCamera(){}};
      }
    `);
    await writeFile(join(models, "robotFurnishings.ts"), 'export { furniture as createRobotFurnishings } from "./furniture";');
    await writeFile(join(models, "house/interiors.ts"), 'export { furniture as createInterior } from "../furniture";');
    await writeFile(join(models, "house/outdoors.ts"), 'export { furniture as createOutdoors } from "../furniture";');
    const custom = join(models, "areas/toolroom.ts");
    await writeFile(join(temp, "outside.ts"), 'export const material = "test";');
    await writeFile(custom, 'import { material } from "../../../../outside.ts"; export function createArea() { return material; }');
    await assert.rejects(() => buildProperty(source, output), /Unsupported property model import/);
    await writeFile(custom, `
      import {createKit} from "../house/kit";
      export function createArea(){
        const kit=createKit();
        const bar=kit.box(kit.model,kit.paint("#997451"),0,1,-.60,.8,.08,.08);
        bar.name="barbell";
        return {model:kit.model,dispose:kit.dispose,setNight(){},update(action,p){
          bar.position.y=action==="using" ? .94+.11*Math.cos(p*8*Math.PI) : 1;
        }};
      }
    `);
    const shelf = {id:"shelf",shape:"box",position:[3.78,1,0],size:[.5,2,1.9],color:"#775533",stage:0};
    await save(rooms.map(r=>r.id==="toolroom" ? {...r,parts:[shelf]} : r));
    await assert.rejects(() => buildProperty(source, output), /toolroom: doorway to garden blocked by shelf/);
    await save(rooms.map(r=>r.id==="greenhouse" ? {...r,parts:[{...shelf,position:[1.6,1,.6]}]} : r));
    await assert.rejects(() => buildProperty(source, output), /greenhouse: walking route blocked by shelf/);
    await save(rooms.map(r=>r.id==="toolroom" ? {...r,parts:[{...shelf,id:"distant-machine",position:[3,1,-2]}],
      purpose:{...r.purpose,target:"distant-machine"}} : r));
    await assert.rejects(() => buildProperty(source, output), /toolroom: station cannot reach distant-machine/);
    await save(rooms);
    await buildProperty(source, output);
    checkObjectLocations(join(output,"locate-objects.mjs"), plan as Property);
    return { html: await readFile(join(output, "index.html"), "utf8"), roomCount: rooms.length };
  } finally { await rm(temp, {recursive:true, force:true}); }
}
