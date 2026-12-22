// Publishes every plugin with a feat, fix, perf, refactor, revert or breaking commit since its version on npm.
// The bundle, a package that depends on other plugins here, also updates when one of them has a new version.
// npm is the source of truth, so an update whose publish failed is picked up again on the next run.
//
//   bun run release                  every plugin with an update
//   bun run release tps links        only these, even without a releasable commit (e.g. after a shared dependency bump)
//   bun run release --dry-run [...]  print the plan and stop
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

type Level = "major" | "minor" | "patch";
type Manifest = { name: string; version: string; dependencies?: Record<string, string> };
type Release = { dir: string; name: string; from: string | undefined; to: string; notes: string };

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const only = args.filter((arg) => !arg.startsWith("--"));
const ci = process.env.GITHUB_ACTIONS === "true";

const dirs = (await readdir("packages")).sort();
const unknown = only.filter((dir) => !dirs.includes(dir));
if (unknown.length) throw new Error(`No such plugin: ${unknown.join(", ")}. Choose from ${dirs.join(", ")}`);

async function published(name: string): Promise<Manifest | undefined> {
  const response = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, { cache: "no-store" });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`);
  const info = (await response.json()) as { "dist-tags": { latest: string }; versions: Record<string, Manifest> };
  return info.versions[info["dist-tags"].latest];
}

function levelOf(subject: string, body: string): Level | undefined {
  const match = /^(\w+)(?:\([^)]*\))?(!)?:/.exec(subject);
  if (match?.[2] || /^BREAKING[ -]CHANGE:/m.test(body)) return "major";
  if (match?.[1] === "feat") return "minor";
  return /^(?:fix|perf|refactor|revert)$/.test(match?.[1] ?? "") ? "patch" : undefined;
}

function bump(version: string, level: Level): string {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  // Before 1.0 a breaking change is a minor bump.
  if (level === "major" && major > 0) return `${major + 1}.0.0`;
  return level === "patch" ? `${major}.${minor}.${patch + 1}` : `${major}.${minor + 1}.0`;
}

const plugins = await Promise.all(
  dirs.map(async (dir) => {
    const pkg: Manifest = JSON.parse(await readFile(`packages/${dir}/package.json`, "utf8"));
    const members = Object.keys(pkg.dependencies ?? {}).filter((name) => pkg.dependencies?.[name] === "workspace:*");
    return { dir, pkg, members, npm: await published(pkg.name) };
  }),
);
// The newest version of each plugin on npm, or about to be there.
const versions = new Map(plugins.map(({ pkg, npm }) => [pkg.name, npm?.version]));

async function plan({ dir, pkg, members, npm }: (typeof plugins)[number]): Promise<Release | undefined> {
  const from = npm?.version;
  if (!from) return { dir, name: pkg.name, from, to: pkg.version, notes: "First release." };
  const tag = `${dir}@${from}`;
  if (!(await $`git tag --list ${tag}`.text()).trim()) {
    throw new Error(`${pkg.name}@${from} is on npm but tag ${tag} is missing. Tag the commit it was published from.`);
  }
  const log = await $`git log --no-merges --format=%s%x00%b%x1e ${`${tag}..HEAD`} -- ${`packages/${dir}`}`.text();
  const levels: Level[] = [];
  const subjects: string[] = [];
  for (const entry of log
    .split("\x1e")
    .map((text) => text.trim())
    .filter(Boolean)) {
    const [subject = "", body = ""] = entry.split("\0");
    const level = levelOf(subject, body);
    if (!level) continue;
    levels.push(level);
    subjects.push(`- ${subject}`);
  }
  for (const name of members) {
    if (npm?.dependencies?.[name] === versions.get(name)) continue;
    levels.push("patch");
    subjects.push(`- ${name} ${versions.get(name)}`);
  }
  if (!levels.length && !only.includes(dir)) return undefined;
  const level = (["major", "minor"] as const).find((value) => levels.includes(value)) ?? "patch";
  const notes = subjects.join("\n") || "Updated shared dependencies or tooling.";
  return { dir, name: pkg.name, from, to: bump(from, level), notes };
}

const releases: Release[] = [];
// Bundles go last, once the versions they should depend on are known.
for (const plugin of plugins.toSorted((a, b) => a.members.length - b.members.length)) {
  if (only.length && !only.includes(plugin.dir)) continue;
  const release = await plan(plugin);
  if (!release) continue;
  releases.push(release);
  versions.set(release.name, release.to);
}
if (!releases.length) {
  console.log("Nothing to publish.");
  process.exit(0);
}
for (const { name, from, to, notes } of releases) console.log(`${name} ${from ?? "(new)"} -> ${to}\n${notes}\n`);
if (dryRun) process.exit(0);

if (!ci) {
  if ((await $`git branch --show-current`.text()).trim() !== "main") throw new Error("Switch to main first.");
  if ((await $`git status --porcelain`.text()).trim()) throw new Error("Commit or stash your changes first.");
}

const out = await mkdtemp(join(tmpdir(), "opencode-plugins-"));
const done: Release[] = [];
const failed: string[] = [];
for (const release of releases) {
  const cwd = `packages/${release.dir}`;
  const manifest = `${cwd}/package.json`;
  const before = await readFile(manifest, "utf8");
  try {
    // Trusted publishing only works for packages that already exist on npm.
    if (ci && !release.from) throw new Error(`not on npm yet: run \`bun run release ${release.dir}\` once locally`);
    const after = before.replace(/("version":\s*)"[^"]*"/, `$1"${release.to}"`);
    const pinned = after.replace(/"([^"]+)": "workspace:\*"/g, (_, name: string) => {
      if (failed.includes(name)) throw new Error(`${name} was not published`);
      const version = versions.get(name);
      if (!version) throw new Error(`${name} is not on npm yet`);
      return `"${name}": "${version}"`;
    });
    await writeFile(manifest, pinned);
    if (JSON.parse(before).scripts?.build) await $`bun run build`.cwd(cwd);
    // Packed with bun because npm does not resolve catalog: versions.
    const tarball = join(out, `${release.dir}.tgz`);
    await $`bun pm pack --ignore-scripts --filename ${tarball}`.cwd(cwd);
    const provenance = ci ? "--provenance" : "--provenance=false";
    // Not run through $: npm only asks for a one-time password when it is connected to the terminal.
    const publish = Bun.spawn(["npm", "publish", tarball, "--access", "public", "--ignore-scripts", provenance], {
      stdio: ["inherit", "inherit", "inherit"],
    });
    if (await publish.exited) throw new Error("npm publish failed, see above");
    await writeFile(manifest, after);
    done.push(release);
  } catch (error) {
    await writeFile(manifest, before);
    failed.push(release.name);
    console.error(`${release.name} was not published: ${error instanceof Error ? error.message : error}`);
  }
}

if (done.length) {
  await $`bun install --lockfile-only`;
  const tags = done.map(({ dir, to }) => `${dir}@${to}`);
  await $`git add bun.lock ${done.map(({ dir }) => `packages/${dir}/package.json`)}`;
  // A first release publishes the version already in package.json, so there may be nothing to commit.
  if ((await $`git diff --cached --quiet`.nothrow()).exitCode) {
    await $`git commit -m ${`chore: release ${tags.join(", ")}`}`;
  }
  for (const tag of tags) await $`git tag ${tag}`;
  // Tags go first and on their own: the next release needs them, while the version commit can be rejected when main
  // moved in the meantime, and nothing depends on it.
  await $`git push origin ${tags.map((tag) => `refs/tags/${tag}`)}`;
  if ((await $`git push origin HEAD:main`.nothrow()).exitCode) failed.push("the version commit on main");
  for (const { dir, to, notes } of done) {
    const tag = `${dir}@${to}`;
    const created = await $`gh release create ${tag} --title ${`${dir} ${to}`} --notes ${notes} --verify-tag`.nothrow();
    if (created.exitCode) failed.push(`the GitHub release ${tag}`);
  }
}
if (failed.length) {
  console.error(`Failed: ${failed.join(", ")}`);
  process.exit(1);
}
