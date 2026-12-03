// The property builder replaces this module with the authored JSON. This small test
// layout lets the public engine and route tests run without any private property files.
const cells = [
  ["greenhouse", 0, 0],
  ["patio", 1, 0],
  ["reading", 2, 0],
  ["kitchen", 0, 1],
  ["workroom", 1, 1],
  ["charging", 2, 1],
  ["garden", -1, 0],
] as const;
const manifest = {
  version: 1,
  rooms: cells.map(([id, col, row]) => ({
    id,
    kind: id,
    col,
    row,
    name: id,
    ink: "#445544",
    paper: "#eeeecc",
    floor: "#775533",
    wall: "#ddccbb",
    ...(id === "garden"
      ? { purpose: { activity: "using", label: "Visiting the garden", x: 1.55, z: -0.55, yaw: -0.4 } }
      : {}),
  })),
  doors: [
    ["greenhouse", "patio"],
    ["patio", "reading"],
    ["kitchen", "workroom"],
    ["workroom", "charging"],
    ["greenhouse", "kitchen"],
    ["patio", "workroom"],
    ["reading", "charging"],
    ["greenhouse", "garden"],
  ],
};
export default manifest;
