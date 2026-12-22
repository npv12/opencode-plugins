import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("the published plugin shares the host's runtime", async () => {
  const root = path.resolve(import.meta.dir, "..");
  const directory = await mkdtemp(path.join(tmpdir(), "tps-runtime-"));
  try {
    // Exercise the built and installed layout, not a workspace-linked copy.
    await run(["bun", "run", "build"], root);
    const plugin = path.join(directory, "node_modules/@npv12/opencode-tps");
    await mkdir(path.join(plugin, "node_modules"), { recursive: true });
    for (const file of ["package.json", "dist"]) {
      await cp(path.join(root, file), path.join(plugin, file), { recursive: true });
    }
    // A separately installed Solid must not break live metric updates.
    await cp(path.dirname(Bun.resolveSync("solid-js/package.json", root)), path.join(plugin, "node_modules/solid-js"), {
      recursive: true,
    });
    await run(["bun", "run", "test", "test/plugin.test.tsx"], root, {
      OPENCODE_TPS_TEST_ENTRYPOINT: path.join(plugin, "dist/tui.js"),
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

async function run(command: string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(command, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(code, stdout + stderr).toBe(0);
}
