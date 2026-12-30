/** Every change to memory becomes a commit, so any of them can be undone. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const ATTEMPTS = 5;

/** Commits one file and leaves other edits in the folder alone. Returns what went wrong, if anything. */
export async function commit(dir: string, file: string, message: string): Promise<string | undefined> {
  const git = (...args: string[]) => run("git", args, { cwd: dir });
  for (let attempt = 1; ; attempt++) {
    try {
      if (!existsSync(join(dir, ".git"))) await git("init");
      await git("add", "--", file);
      if ((await git("status", "--porcelain", "--", file)).stdout.trim()) {
        await git("commit", "-m", message, "--", file);
      }
      return undefined;
    } catch (error) {
      // Usually another session is committing. If it took this change along, the next attempt finds nothing to do.
      if (attempt === ATTEMPTS) return String((error as { stderr?: string }).stderr || error).trim();
      await sleep(100 * attempt);
    }
  }
}
