import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { perform, type Input } from "../src/actions";
import { instructions } from "../src/instructions";
import { projectOf } from "../src/project";
import { Search } from "../src/search";
import { now, Store } from "../src/store";

const made: string[] = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder(): string {
  made.push(mkdtempSync(join(tmpdir(), "opencode-memory-")));
  return made.at(-1)!;
}

function setup() {
  const dir = folder();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const store = new Store(dir);
  const search = new Search(store);
  const put = (file: string, content: string) => {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  return { dir, git, put, store, call: (input: Input) => perform({ store, search, project: "orbit" }, input) };
}

test("a day follows local time, not UTC", () => {
  // 00:30 local is still the previous day in UTC anywhere east of London.
  assert.equal(now(new Date(2026, 11, 28, 0, 30, 5)), "2026-12-28 00:30:05");
});

test("writes add timestamped entries that search finds at once, and each is a commit", async () => {
  const { call, git, store } = setup();
  assert.match(
    await call({ action: "update", type: "daily", content: "Fixed the flaky login test" }),
    /^Added to daily\//,
  );
  await call({ action: "update", type: "daily", content: "Renamed the billing job" });
  assert.equal(store.read(store.list("daily")[0]!).match(/^<!-- .* -->$/gm)?.length, 2);
  assert.match(
    await call({ action: "search", query: "what about the login test?" }),
    /^1 result, best first:[^]*Fixed the flaky login test/,
  );
  assert.equal(git("log", "--oneline").trim().split("\n").length, 2);
});

test("a commit leaves the user's other edits alone", async () => {
  const { call, git, put } = setup();
  put("USER.md", "edited by hand");
  await call({ action: "update", type: "project", content: "Uses pnpm" });
  assert.equal(git("status", "--porcelain").trim(), "?? USER.md");
});

test("several sessions can write at the same moment", async () => {
  const { call, git, store } = setup();
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) => call({ action: "update", type: "daily", content: `Job ${i}` })),
  );
  assert.deepEqual(
    results.filter((result) => result.includes("not committed")),
    [],
  );
  assert.equal(store.read(store.list("daily")[0]!).match(/Job \d/g)?.length, 6);
  assert.equal(git("status", "--porcelain"), "");
});

test("a long file is read as an outline, then by timestamp or heading", async () => {
  const { call, put } = setup();
  put(
    "project/orbit.md",
    `# Orbit\n\n## Deploys\n${"Use the blue pool. ".repeat(500)}\n\n<!-- 2026-12-01 10:00:00 -->\n## Tests\nRun them last.`,
  );
  const outline = await call({ action: "read", type: "project" });
  assert.match(outline, /- Orbit\n- Deploys\n- \[2026-12-01 10:00:00\] Tests/);
  assert.equal(await call({ action: "read", type: "project", entry: "tests" }), "## Tests\nRun them last.");
  assert.equal(
    await call({ action: "read", type: "project", entry: "2026-12-01 10:00:00" }),
    "## Tests\nRun them last.",
  );
  assert.equal(await call({ action: "read", type: "project", entry: "Orbit" }), "# Orbit");
  await assert.rejects(call({ action: "read", type: "project", entry: "nope" }), /No entry "nope"/);
});

test("edits are literal and must match once", async () => {
  const { call, put, store } = setup();
  put("MEMORY.md", "price: old\nother: same same");
  await call({ action: "update", append: false, type: "memory", oldString: "old", newString: "$& $1" });
  assert.equal(store.read("MEMORY.md"), "price: $& $1\nother: same same");
  await assert.rejects(
    call({ action: "update", append: false, type: "memory", oldString: "same", newString: "x" }),
    /2 occurrences/,
  );
});

test("an edit can remove an entry, and nothing is added or removed by accident", async () => {
  const { call, put, store } = setup();
  put("USER.md", "Likes tea.\nLikes rain.\n");
  await call({ action: "update", type: "user", append: false, oldString: "Likes rain.\n", newString: "" });
  assert.equal(store.read("USER.md"), "Likes tea.\n");
  await assert.rejects(call({ action: "update", type: "user", content: " " }), /content is required/);
  await assert.rejects(
    call({ action: "update", type: "user", append: false, content: "All new" }),
    /newString is required/,
  );
  await assert.rejects(
    call({ action: "update", type: "user", append: false, newString: "All new" }),
    /oldString is required/,
  );
  assert.equal(store.read("USER.md"), "Likes tea.\n");
});

test("a marker quoted inside a line is not an entry", async () => {
  const { call, put } = setup();
  const text = "Keep `<!-- 2026-12-01 10:00:00 -->` as is";
  put("daily/2026-12-01.md", `<!-- 2026-12-01 09:00:00 -->\n${text}`);
  assert.equal(await call({ action: "read", type: "daily", date: "2026-12-01", entry: "2026-12-01 09:00:00" }), text);
});

test("the first entry of a project says so, in case the name is wrong", async () => {
  const { call } = setup();
  await call({ action: "update", type: "project", content: "Uses pnpm" });
  assert.match(
    await call({ action: "update", type: "project", projectName: "orbi", content: "x" }),
    /new file\. Other projects: orbit\./,
  );
  assert.doesNotMatch(await call({ action: "update", type: "project", content: "More" }), /new file/);
});

test("times that do not exist are refused instead of finding nothing", async () => {
  const { call } = setup();
  for (const period of ["december", "2026/12", "2026-13", "2026-02-31"]) {
    await assert.rejects(call({ action: "search", query: "x", period }), /Invalid period/);
  }
  for (const date of ["2026-02-31", "2026-12"]) {
    await assert.rejects(call({ action: "update", type: "daily", date, content: "x" }), /Invalid date/);
  }
  assert.match(await call({ action: "search", query: "x", period: "2024-02-29" }), /^Nothing found/);
});

test("search prefers recent work, honors the period and sees changes made outside", async () => {
  const { call, put } = setup();
  const today = now().slice(0, 10);
  put("daily/2020-01-01.md", "<!-- 2020-01-01 09:00:00 -->\nReleased the parser");
  put(`daily/${today}.md`, `<!-- ${today} 09:00:00 -->\nReleased the parser again`);
  const both = await call({ action: "search", query: "parser" });
  assert.ok(both.indexOf(today) < both.indexOf("2020-01-01"));
  assert.match(await call({ action: "search", query: "parser", period: "2020-01" }), /^1 result in 2020-01/);
  put("daily/2020-01-01.md", "<!-- 2020-01-01 09:00:00 -->\nReleased the lexer");
  assert.match(await call({ action: "search", query: "lexer" }), /^1 result/);
  assert.match(await call({ action: "search", query: 'odd "quotes" AND (' }), /^Nothing found/);
});

test("names and dates cannot point outside the memory folder", async () => {
  const { call } = setup();
  await assert.rejects(
    call({ action: "update", type: "project", projectName: "../../x", content: "x" }),
    /Invalid project name/,
  );
  await assert.rejects(call({ action: "update", type: "daily", date: "../x", content: "x" }), /Invalid date/);
});

test("a project is its repository, also from a subfolder or a worktree", () => {
  const root = folder();
  const repo = join(root, "orbit");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "src/deep"), { recursive: true });
  mkdirSync(join(root, "fix-login"));
  writeFileSync(join(root, "fix-login/.git"), `gitdir: ${repo}/.git/worktrees/fix-login\n`);
  assert.equal(projectOf(join(repo, "src/deep")), "orbit");
  assert.equal(projectOf(join(root, "fix-login")), "orbit");
  assert.equal(projectOf(root), root.split("/").pop());
});

test("instructions include profile files, directory pointer, and usage guide", () => {
  const { store, put } = setup();
  put("MEMORY.md", "Keep diffs small.");
  put("USER.md", "Prefers concise replies.");
  put("daily/2026-12-30.md", "<!-- 2026-12-30 10:00:00 -->\nShipped FTS5 search.");
  const prompt = instructions(store, true)!;
  assert.match(prompt, /## MEMORY\.md/);
  assert.match(prompt, /Keep diffs small\./);
  assert.match(prompt, /## USER\.md/);
  assert.match(prompt, /## Memory files/);
  assert.match(prompt, /## Using memory/);
});
