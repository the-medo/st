import assert from "node:assert/strict";
import { createHouseWorld } from "../src/scenes/house/life";
import { createPlan, type Property, type Possession } from "../src/scenes/house/plan";
import type { ObjectMemory, PropertyJob } from "../src/propertyProtocol";

/** Compare the release's standalone server-side sampler to a rendered world's timeline. */
export function checkObjectLocations(program: string, layout: Property) {
  const item: Possession = {
    id: "can", name: "Test can", states: ["full", "empty"], initial: "full",
    home: {room:"toolroom", station:{x:0,z:0,yaw:0}, position:[.5,1,.4], yaw:0},
    placements: {table:{room:"patio", station:{x:0,z:0,yaw:0}, position:[.5,1,.4], yaw:0}},
    use: {room:"greenhouse", station:{x:-2,z:.65,yaw:2.64}, activity:"watering", label:"Watering plants", seconds:9},
    parts: [], outlet:[.42,.14,0],
  };
  const manifest: Property = {...layout, possessions:[item], fixtures:[{id:"window",name:"Window",room:"greenhouse"}]};
  function query(epoch: number, objects: ObjectMemory, job: PropertyJob | null = null) {
    const run = Bun.spawnSync([process.execPath, program], {
      stdin:Buffer.from(JSON.stringify({manifest,objects,epoch,job})), stdout:"pipe", stderr:"pipe",
    });
    assert.equal(run.exitCode, 0, run.stderr.toString());
    const {items} = JSON.parse(run.stdout.toString());
    assert.deepEqual(items.window,{room:"greenhouse"});
    return items.can;
  }

  assert.deepEqual(query(0,{}),{room:"toolroom"});
  assert.deepEqual(query(0,{can:{placement:"removed-option"}}),{room:"toolroom"});
  const memory = {can:{placement:"table",state:"empty"}};
  assert.deepEqual(query(0,memory),{room:"patio"});
  const {life} = createHouseWorld(memory, createPlan(manifest));
  let crossing: number | undefined, use: number | undefined, released: number | undefined;
  for (let t=0; t<life.cycleSeconds; t+=.0625) {
    const frame = life.sample(t);
    if (frame.heldItem === item.id && frame.room !== "patio" && frame.activity === "walking") crossing ??= t;
    if (frame.heldItem === item.id && frame.activity === "watering") use ??= t;
    if (frame.activity === "returning" && !frame.heldItem) released ??= t;
  }
  assert.ok(crossing !== undefined && use !== undefined && released !== undefined);
  const walking = {room:life.sample(crossing).room, heldBy:"st", activity:"walking"};
  assert.deepEqual(query(crossing,memory),walking);
  assert.deepEqual(query(use,memory),{room:"greenhouse",heldBy:"st",activity:"watering"});
  assert.deepEqual(query(released,memory),{room:"patio"});
  const design: PropertyJob = {id:"desk", phase:"designing", startedAt:crossing};
  assert.deepEqual(query(crossing,memory,design),walking);
  assert.deepEqual(query(crossing+100,memory,design),{room:"patio"});
  assert.deepEqual(query(crossing,memory,{...design,phase:"building",baseRevision:"base",buildAt:crossing+60}),walking);
}
