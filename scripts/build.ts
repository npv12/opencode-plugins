// Builds the plugin in the current directory from src/{index,tui,gui} into dist/.
import { rm } from "node:fs/promises";
import { gui } from "@opencode/plugin/gui/vite";
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin";
import { build as viteBuild } from "vite";

const present = async (paths: string[]) => {
  const found = await Promise.all(paths.map((path) => Bun.file(path).exists()));
  return paths.filter((_, index) => found[index]);
};

await rm("dist", { recursive: true, force: true });

const entrypoints = await present(["src/index.ts", "src/tui.ts", "src/tui.tsx"]);
await Bun.build({
  entrypoints,
  outdir: "dist",
  target: "bun",
  format: "esm",
  // Dependencies come from the install, and the host supplies its own OpenTUI, Solid and SDK to dist/tui.js.
  packages: "external",
  // tsconfig paths would otherwise turn these into local files.
  external: ["@npv12/*"],
  plugins: [createSolidTransformPlugin()],
});

// The host skips transforms under node_modules: JSX must be pre-compiled (reactive insert, no JSX runtime) or
// published installs freeze.
if (entrypoints.includes("src/tui.tsx")) {
  const tui = await Bun.file("dist/tui.js").text();
  if (!/insert\(/.test(tui) || /jsx/.test(tui)) {
    throw new Error("dist/tui.js was not pre-compiled with the Solid transform");
  }
}

if ((await present(["src/gui.ts"])).length) {
  await viteBuild({
    configFile: false,
    logLevel: "warn",
    plugins: [gui({ entry: "src/gui.ts" })],
    build: { emptyOutDir: false },
  });
}
