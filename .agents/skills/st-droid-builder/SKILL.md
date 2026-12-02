---
name: st-droid-builder
description: Build and edit S.T.’s virtual Steam Machine property, rooms, models, activities and staged construction for the faceplate.
---

# Build on S.T.’s property

When working from another checkout, find the primary checkout with `git worktree list --porcelain`. The household’s editable property is `droid-property/source/` there. For interactive edits run `st droid preview`, visit its independent map, then use `st droid publish` to make the changes live. `st droid undo` restores the preceding published property. Both the CLI and the virtual assistant can start a background build with `st droid query "…"`. In a builder job your current directory is already a private copy of the source. Edit that copy and finish the job there.

Start with `property.json`. Its rooms, grid positions and door pairs drive the map and the droid’s walking routes. Keep the existing six household stations connected. Adjacent grid cells share an edge. Extend the grid in any free direction and add door pairs to reach the new area. Existing rooms contain authored TypeScript models in `models/`. Preserve unrelated belongings and S.T.’s proportions when editing them.

Give a new building a purpose S.T. can revisit. Add a room with a unique lowercase kebab-case `id`, `kind: "extension"`, name, integer `col` and `row`, and six-digit hex `ink`, `paper`, `floor`, `wall` colors. Set `openAir: true` for outdoor extensions. Rooms occupy an 8 × 6 floor. The front camera looks towards negative Z, the floor is Y=0, and the walking aisle passes through the center. Give doorways and the path to the purpose station clear space. Include these fields:

- `stages` is an ordered list of `{label, seconds}` objects, e.g. foundations, framing, roof and fittings. Choose enough time for each part to be visible.
- `parts` is a list of meshes with `shape` (box, cylinder or sphere), `position` and `size` triples in world units, hex `color`, and zero-based `stage`. Optional `rotation` is an XYZ triple in radians. A lamp may set `emissive: true`. Assemble silhouettes readable on an 800 × 480 display. Leave the camera-facing side open to see the interior.
- `purpose` is `{label, activity, x, z, yaw}`. Choose a short current-action label, a reachable standing or sitting position and a facing angle. Actions include working, reading, sitting, drinking, chilling, planting, harvesting, charging and using. Place the associated object within reach.

A shed might connect to the garden and hold a watering can with a station beside it. Use the actual request to decide what belongs there. To add a character pose or an original prop, edit the model source in this same workspace. For a custom moving scene, put `createArea()` in `models/areas/<room-id>.ts`. Return a Three.js `model` group, `setNight` and `dispose`; optional `update(activity, progress, cropSize, harvestOnDish)` and `setConstruction(stage, total)` react to the simulation. Local imports and Three.js are available. The faceplate renders offline.

After a builder job, write `build.json` containing `{"target":"room-id","summary":"What S.T. built and how he uses it."}`. The worker validates the property, renders the draft in Chromium and handles publication and construction. A failed draft remains available for repair. Never enqueue another builder from inside a builder job.
