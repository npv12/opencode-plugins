import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deletesUnknownTarget, type Git, parse, routinePublish, scriptPaths } from "../src/commands";

const T = tmpdir();

const scripts: [string, string, string[]][] = [
  ["var script", "T=$TMPDIR/opencode/x; node $T/scripts/a.mjs", [`${T}/opencode/x/scripts/a.mjs`.replace("//", "/")]],
  ["cd rel", "cd /tmp/x && node scripts/a.mjs > o", ["/tmp/x/scripts/a.mjs"]],
  ["cd subshell", "(cd /tmp/x; ls); node a.mjs", ["/p/a.mjs"]],
  ["unknown node", "N=$(mise which node); $N /tmp/a.cjs", ["/tmp/a.cjs"]],
  ["substitution", 'T=/tmp/q; echo "$(node $T/a.js)"', ["/tmp/q/a.js"]],
  ["not run", "cat /tmp/a.sh", []],
  ["timeout", 'timeout 60 zsh "/tmp/a.sh" strip', ["/tmp/a.sh"]],
  ["direct", "/tmp/run.sh", ["/tmp/run.sh"]],
  ["heredoc", "cat > /tmp/a <<'E'\nnode /tmp/b.js\nE\nnode /tmp/c.js", ["/tmp/c.js"]],
  ["cd unknown", "cd $Q; node a.mjs", []],
];
test.each(scripts)("script paths: %s", (_name, command, paths) => {
  expect(scriptPaths(parse(command, "/p"))).toEqual(paths);
});

const deletes: [string, boolean][] = [
  ['rm -rf "$OUT"', true],
  ['OUT=/tmp/a; rm -rf "$OUT"', false],
  ["OUT=~/x; rm -rf $OUT", false],
  ["T=$(cat f); rm -rf $T", true],
  ['T=$(mktemp -d); rm -rf "$T"', false],
  ['T=$(mktemp -d -p ~/x); rm -rf "$T"', true],
  ['T=/tmp/a rm -rf "$T"', true],
  ["T=/tmp/a; T=~/b; rm -rf $T", true],
  ["for f in a b; do rm $f; done", true],
  ["find . | xargs rm", true],
  ["find $Q -name x -delete", true],
  ["find . -name x -delete", false],
  ["python3 - <<'E'\nT=1\nE\nrm $T", true],
  ["echo 'T=/tmp/a'; rm $T", true],
  ["sudo rm -rf $X", true],
  ["T=/tmp/a; read T; rm $T", true],
  ["T=${T:-/tmp}; rm $T", true],
  ["T=/tmp/a; T+=/b; rm $T", true],
  ["git rm a", false],
  ["if true; then rm $X; fi", true],
  ["rm `cat l`", true],
  ["export T=/tmp/a && rm -r $T 2>/dev/null", false],
  ["rm a # $X", false],
];
test.each(deletes)("deletes an unknown target: %s -> %p", (command, unknown) => {
  expect(deletesUnknownTarget(parse(command, "/p"))).toBe(unknown);
});

let root = "";
let repo = "";
beforeAll(() => {
  root = mkdtempSync(join(T, "permission-reviewer-"));
  repo = join(root, "repo");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q", "-b", "main", "repo");
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
  git("-C", "repo", ...identity, "commit", "-q", "--allow-empty", "-m", "x");
  git("-C", "repo", "branch", "feat-x");
  git("-C", "repo", "tag", "v9");
  git("-C", "repo", "switch", "-q", "feat-x");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const git: Git = (cwd, args) =>
  new Promise((done) =>
    execFile("git", ["-C", cwd, ...args], (error, stdout) => done(error ? undefined : stdout.trim())),
  );

const publishes: [string, boolean][] = [
  ["git push -u origin feat-x", true],
  ["git push origin HEAD", true],
  ["git push upstream feat-x 2>&1 | tail -5", true],
  ["git push origin HEAD:feat-y", true],
  ["git push", false],
  ["git push -f origin feat-x", false],
  ["git push --force-with-lease origin feat-x", false],
  ["git push origin +feat-x", false],
  ["git push origin main", false],
  ["git push origin feat-x:main", false],
  ["git push origin HEAD:refs/heads/main", false],
  ["git push origin HEAD:release/1.2", false],
  ["git push origin :feat-x", false],
  ["git push origin --delete feat-x", false],
  ["git push origin v9", false],
  ["git push --tags", false],
  ["git push https://x.y/z feat-x", false],
  ["git switch main && git push origin HEAD", false],
  ["git switch -c new && git push -u origin new", true],
  ["git switch -c new && git push -u origin HEAD", true],
  ["B=main; git push origin $B", false],
  ["B=feat-x; git push origin $B", true],
  ["git push origin $B", false],
  ["git -c remote.origin.url=x push origin feat-x", false],
  ["git remote set-url origin x; git push origin feat-x", false],
  ["git push origin feat-x && git push origin main", false],
  ['gh pr create --title "x" --body-file b', true],
  ["gh pr edit 5 --title y", true],
  ["gh pr merge 5", false],
  ["git status", false],
  ["cd / && git push origin feat-x", false],
  ["git push origin HEAD~1:feat-x", false],
  ["git push origin feat-x --force", false],
  ["cd .. && git -C repo push origin feat-x", true],
];
test.each(publishes)("routine publish: %s -> %p", async (command, routine) => {
  expect(await routinePublish(parse(command, repo), git)).toBe(routine);
});
