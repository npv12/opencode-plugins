/** Which project a folder belongs to. */
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** The repository's folder name, also from a subfolder or a worktree. Outside Git, the folder's own name. */
export function projectOf(cwd: string): string {
  for (let dir = cwd; dir !== dirname(dir); dir = dirname(dir)) {
    const git = join(dir, ".git");
    const found = statSync(git, { throwIfNoEntry: false });
    if (!found) continue;
    // A worktree's .git is a file: "gitdir: /path/to/repo/.git/worktrees/name".
    const main = found.isFile()
      ? /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/]/.exec(readFileSync(git, "utf8"))?.[1]
      : undefined;
    return basename(main ?? dir);
  }
  return basename(cwd);
}
