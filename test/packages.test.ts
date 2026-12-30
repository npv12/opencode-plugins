import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Keeps every plugin on the shared build, versions and layout.
interface Manifest {
  name: string;
  license?: string;
  repository: { url: string; directory: string };
  exports: Record<string, string>;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies?: unknown;
}

const root = join(import.meta.dir, "..");
const { workspaces }: { workspaces: { catalog: Record<string, string> } } = await Bun.file(
  join(root, "package.json"),
).json();

test.each(readdirSync(join(root, "packages")))("%s follows the shared conventions", async (dir) => {
  const path = join(root, "packages", dir);
  const manifest: Manifest = await Bun.file(join(path, "package.json")).json();
  expect(manifest.name).toBe(`@npv12/opencode-${dir}`);
  expect(manifest.license).toBeTruthy();
  // npm rejects provenance when these do not match the repository that publishes.
  expect(manifest.repository.url).toBe("git+https://github.com/npv12/opencode-plugins.git");
  expect(manifest.repository.directory).toBe(`packages/${dir}`);

  const has = (...files: string[]) => files.some((file) => existsSync(join(path, file)));
  expect(manifest.exports).toEqual({
    ...(has("src/index.ts") && { ".": "./dist/index.js" }),
    ...(has("src/tui.ts", "src/tui.tsx") && { "./tui": "./dist/tui.js" }),
    ...(has("src/gui.ts") && { "./gui-experimental": "./dist/gui-experimental.cjs" }),
  });
  expect(manifest.scripts).toEqual({
    build: "bun ../../scripts/build.ts",
    ...(has("test") && { test: "bun test --conditions=browser --preload @opentui/solid/preload" }),
  });
  expect(manifest.devDependencies).toBeUndefined();
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    if (name in workspaces.catalog) expect(version).toBe("catalog:");
  }
  // The bundle must keep up with new plugins, in its dependencies and in each part.
  if (dir === "all") {
    const others = readdirSync(join(root, "packages"))
      .filter((name) => name !== "all")
      .sort();
    expect(Object.keys(manifest.dependencies).filter((name) => name.startsWith("@npv12/"))).toEqual(
      others.map((name) => `@npv12/opencode-${name}`),
    );
    for (const name of others) {
      const member: Manifest = await Bun.file(join(root, "packages", name, "package.json")).json();
      // btw, context-sidebar, links and recap only have a server part so that OpenCode loads their terminal part.
      const placeholder = ["btw", "context-sidebar", "links", "recap"].includes(name);
      for (const [key, file, id] of [
        [".", "src/index.ts", member.name],
        ["./tui", "src/tui.ts", `${member.name}/tui`],
      ] as const) {
        if (!member.exports[key] || (key === "." && placeholder)) continue;
        expect(await Bun.file(join(path, file)).text()).toContain(`"${id}"`);
      }
    }
  }
  expect(has("README.md")).toBe(true);
  for (const extra of ["tsconfig.json", "bun.lock", ".github"]) expect(has(extra)).toBe(false);
});
