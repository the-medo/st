import { build as bundle } from "esbuild";
import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validateProperty, propertyCSP } from "./validate-property.mjs";

const kiosk = fileURLToPath(new URL("../", import.meta.url));
const requiredModels = ["robot.ts", "robotFurnishings.ts", "house/interiors.ts", "house/outdoors.ts"];
const imageTypes = [".png", ".jpg", ".jpeg", ".webp", ".svg", ".avif", ".glb", ".gltf"];
const codeTypes = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json"];
const allowedTypes = new Set([...imageTypes, ...codeTypes]);
const loader = Object.fromEntries([...imageTypes, ".woff2", ".woff"].map(kind => [kind, "dataurl"]));
const isInside = (path, root) => path.startsWith(root + sep);
const escapeInline = (value, tag) => value.replace(new RegExp("</" + tag, "gi"), "<\\/" + tag);

async function regularBytes(path, boundary) {
  const stat = await lstat(path);
  if (!stat.isFile() || !isInside(await realpath(path), boundary)) throw new Error("Expected a regular property source file: " + path);
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return await fd.readFile(); } finally { await fd.close(); }
}

async function compose(source, stage) {
  // Stage only engine sources. The compiler always runs from trusted code with our own entry/config.
  const src = join(stage, "src");
  await cp(join(kiosk, "src"), src, { recursive: true,
    filter: path => ![...requiredModels.map(f => join(kiosk, "src/scenes", f)), join(kiosk, "src/landscapes/canopy.webp")].includes(path) });
  await symlink(join(kiosk, "node_modules"), join(stage, "node_modules"), "dir");
  await copyFile(join(kiosk, "tsconfig.json"), join(stage, "tsconfig.json"));
  const styles = join(src, "faceplate.css");
  let css = await readFile(styles, "utf8");
  for (const [full, font] of css.matchAll(/url\('(@fontsource[^']+\.woff2)'\)/g)) {
    const bytes = await readFile(join(kiosk, "node_modules", font));
    css = css.replace(full, "url(data:font/woff2;base64," + bytes.toString("base64") + ")");
  }
  await writeFile(styles, css);
  const manifest = JSON.parse((await regularBytes(join(source, "property.json"), source)).toString("utf8"));
  await writeFile(join(src, "scenes/house/staged-property.json"), JSON.stringify(manifest));
  await writeFile(join(src, "scenes/house/manifest.ts"),
    'import manifest from "./staged-property.json";\nexport { manifest };\nexport default manifest;\n');

  const authored = new Map();
  const modelRoot = join(source, "models");
  if (!(await lstat(modelRoot)).isDirectory()) throw new Error("Expected a regular models directory");
  async function copyModels(directory) {
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      const file = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Property symlinks are unsupported: " + entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") throw new Error("Unsupported property model directory: " + entry.name);
        await copyModels(file);
        continue;
      }
      if (!entry.isFile() || !allowedTypes.has(extname(entry.name))) continue;
      if (entry.name.startsWith(".") || ["package.json", "tsconfig.json", "jsconfig.json"].includes(entry.name)) {
        throw new Error("Property models cannot provide build configuration: " + entry.name);
      }
      const sub = relative(modelRoot, file);
      const target = sub.startsWith("landscapes/") ? join(src, sub) : join(src, "scenes", sub);
      if (!requiredModels.includes(sub) && sub !== "landscapes/canopy.webp" && await Bun.file(target).exists()) {
        throw new Error("Property file would replace engine code: " + sub);
      }
      // Model bytes are never materialized in a directory searched by the compiler.
      authored.set(target, await regularBytes(file, source));
    }
  }
  await copyModels(modelRoot);
  for (const name of requiredModels) {
    if (!authored.has(join(src, "scenes", name))) throw new Error("Missing property model: " + name);
  }
  const areas = [];
  for (const file of authored.keys()) {
    const sub = relative(join(src, "scenes"), file);
    if (!sub.startsWith("areas/") || !sub.endsWith(".ts")) continue;
    const id = sub.slice("areas/".length, -3);
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) throw new Error("Invalid area model filename: " + sub);
    if (!manifest.rooms.some(room => room.id === id)) throw new Error("Area model has no room in the plan: " + id);
    areas.push(id);
  }
  areas.sort();
  const landscape = authored.has(join(src, "scenes/landscape.ts"));
  await writeFile(join(src, "scenes/house/area-models.ts"), [
    'import type { AreaModel, LandscapeModel } from "./site";',
    landscape ? 'export { createLandscape } from "../landscape";' : 'export function createLandscape(): LandscapeModel | undefined { return undefined; }',
    ...areas.map((id, i) => `import { createArea as area${i} } from "../areas/${id}";`),
    "export const areaModels: Record<string, () => AreaModel> = {",
    ...areas.map((id, i) => `  ${JSON.stringify(id)}: area${i},`), "};",
  ].join("\n"));
  const sceneRoot = join(src, "scenes");
  const entryModels = new Set([...requiredModels, ...(landscape ? ["landscape.ts"] : []), ...areas.map(id => "areas/" + id + ".ts")].map(f => join(sceneRoot, f)));
  const api = new Set(["kit.ts", "plan.ts", "life.ts", "site.ts"].map(f => join(src, "scenes/house", f)));
  const plugin = {
    name: "authored-model-imports",
    setup(builder) {
      const namespace = "property-model";
      const locate = (base, files) => [base, ...codeTypes.map(ext => base + ext)].find(path => files.has(path));
      // Authored modules live in a virtual namespace without a filesystem resolution directory.
      // Every dependency crosses this explicit boundary, including imports emitted by JSX.
      builder.onResolve({filter: /^\./, namespace: "file"}, args => {
        const path = locate(resolve(args.resolveDir, args.path), entryModels);
        if (path) return {path, namespace};
      });
      builder.onResolve({filter: /.*/, namespace}, async args => {
        const spec = args.path;
        if (spec === "three" || /^three\/(?:addons|examples\/jsm)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js$/.test(spec)) {
          return builder.resolve(spec, {resolveDir: src, kind: args.kind});
        }
        if (spec.startsWith("./") || spec.startsWith("../")) {
          const base = resolve(dirname(args.importer), spec);
          const path = locate(base, authored);
          if (path) return {path, namespace};
          const trusted = locate(base, api);
          if (trusted) return {path: trusted, namespace: "file"};
        }
        throw new Error("Unsupported property model import: " + spec);
      });
      builder.onLoad({filter: /.*/, namespace}, async ({path}) => {
        if (!authored.has(path)) throw new Error("Unknown property model");
        const ext = extname(path);
        return {contents: authored.get(path), loader: loader[ext] ?? (ext === ".mjs" ? "js" : ext.slice(1))};
      });
    },
  };
  return {src, plugin, manifest};
}

export async function buildProperty(sourcePath, outputPath) {
  const source = await realpath(sourcePath), output = resolve(outputPath);
  if (output === source || isInside(output, source)) throw new Error("Use a separate release output directory");
  const stage = await mkdtemp(join(tmpdir(), "st-property-build-"));
  try {
    const {src, plugin, manifest} = await compose(source, stage);
    const build = await bundle({
      absWorkingDir: stage, entryPoints: [join(src, "property-entry.tsx")],
      bundle: true, platform: "browser", format: "iife", mainFields: ["browser", "module", "main"],
      define: {"process.env.NODE_ENV": JSON.stringify("production")}, jsx: "automatic",
      outdir: join(stage, "compiled"), write: false, minify: true, loader, plugins: [plugin],
      tsconfig: join(stage, "tsconfig.json"), legalComments: "inline", logLevel: "silent",
    });
    const js = build.outputFiles.find(x => x.path.endsWith(".js"));
    const css = build.outputFiles.find(x => x.path.endsWith(".css"));
    if (!js || !css || build.outputFiles.length !== 2) throw new Error("Expected one embedded script and stylesheet");
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${propertyCSP.split("; frame-ancestors")[0]}"><link rel="icon" href="data:,"><title>S.T.’s house</title><style>${escapeInline(css.text, "style")}</style></head><body style="margin:0"><div id="app"></div><script>${escapeInline(js.text, "script")}</script></body></html>`;
    await validateProperty(html, manifest);
    // The host-side sampler is built only from the trusted checkout. It consumes a
    // published manifest as JSON when queried; it must never include property modules.
    const sampler = await bundle({
      absWorkingDir: kiosk, entryPoints: ["scripts/locate-objects.ts"], platform: "node",
      format: "esm", bundle: true, write: false, target: "es2022", logLevel: "silent",
    });
    await mkdir(output, {recursive: true});
    const pending = await mkdtemp(join(output, ".property-"));
    try {
      await writeFile(join(pending, "index.html"), html);
      await writeFile(join(pending, "locate-objects.mjs"), sampler.outputFiles[0].contents);
      await rename(join(pending, "locate-objects.mjs"), join(output, "locate-objects.mjs"));
      await rename(join(pending, "index.html"), join(output, "index.html"));
    } finally { await rm(pending, {recursive: true, force: true}); }
  } finally { await rm(stage, {recursive: true, force: true}); }
}
if (import.meta.main) {
  if (process.argv.length !== 4) throw new Error("Usage: build-property <source> <output-directory>");
  await buildProperty(process.argv[2], process.argv[3]);
  console.log("Validated and built " + join(resolve(process.argv[3]), "index.html"));
}
