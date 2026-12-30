/** The memory folder: where files live, and reading and changing them. */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, dirname, join } from "node:path";
import { commit } from "./git";

/** What the agent can change. IDENTITY.md is only read. */
export const TYPES = ["daily", "project", "user", "memory"] as const;
export type FileType = (typeof TYPES)[number];

const PROFILE = ["MEMORY.md", "IDENTITY.md", "USER.md"];
const PERIOD = /^\d{4}(-\d{2}(-\d{2})?)?$/;
/** MEMORY.md is part of every request, so it must stay small. */
const MAX_MEMORY_LINES = 1000;

export function defaultMemoryDir(): string {
  const home = homedir();
  if (platform() === "win32") return join(home, "AppData", "Roaming", "opencode", "memory");
  return join(home, ".config", "opencode", "memory");
}

/** Local time as "YYYY-MM-DD HH:MM:SS". */
export function now(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":")}`;
}

/** "2026", "2026-12" or "2026-12-31", when there is such a time. */
export function isPeriod(text: string): boolean {
  if (!PERIOD.test(text)) return false;
  const day = `${text}-01-01`.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
}

export class Store {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Relative to the memory folder. */
  file(type: FileType, { date, project }: { date?: string; project: string }): string {
    if (type === "daily") {
      const day = date ?? now().slice(0, 10);
      if (day.length !== "YYYY-MM-DD".length || !isPeriod(day)) {
        throw new Error(`Invalid date: ${day}. Use YYYY-MM-DD.`);
      }
      return `daily/${day}.md`;
    }
    if (type === "project") {
      if (!project || /[\\/]|^\./.test(project)) throw new Error(`Invalid project name: ${project}`);
      return `project/${project}.md`;
    }
    return type === "user" ? "USER.md" : "MEMORY.md";
  }

  read(file: string): string {
    const path = join(this.dir, file);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  }

  /** Names of the Markdown files in a folder of the memory folder, oldest first. */
  list(folder: "daily" | "project"): string[] {
    const path = join(this.dir, folder);
    if (!existsSync(path)) return [];
    return readdirSync(path)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => `${folder}/${name}`);
  }

  /** The files that are part of every session. */
  profile(): Array<{ name: string; content: string }> {
    return PROFILE.map((name) => ({ name, content: this.read(name).trim() })).filter(({ content }) => content);
  }

  /** Adds a timestamped entry and returns its timestamp. */
  async append(file: string, content: string): Promise<{ timestamp: string; problem?: string }> {
    const timestamp = now();
    const existing = this.read(file);
    const entry = `${existing.trim() ? "\n\n" : ""}<!-- ${timestamp} -->\n${content}`;
    checkSize(file, existing + entry);
    mkdirSync(dirname(join(this.dir, file)), { recursive: true });
    // A plain append cannot drop an entry that another session adds at the same moment.
    appendFileSync(join(this.dir, file), entry);
    return { timestamp, problem: await commit(this.dir, file, `Append to ${basename(file)}`) };
  }

  edit(file: string, from: string, to: string): Promise<string | undefined> {
    const parts = this.read(file).split(from);
    if (parts.length === 1) throw new Error(`oldString not found in ${file}`);
    if (parts.length > 2) {
      throw new Error(`Found ${parts.length - 1} occurrences of oldString in ${file}, expected exactly 1`);
    }
    return this.replace(file, parts.join(to));
  }

  private replace(file: string, content: string): Promise<string | undefined> {
    checkSize(file, content);
    const path = join(this.dir, file);
    const draft = `${path}.tmp.${process.pid}`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(draft, content);
    renameSync(draft, path);
    return commit(this.dir, file, `Edit ${basename(file)}`);
  }
}

function checkSize(file: string, content: string): void {
  const lines = content.split("\n").length;
  if (file === "MEMORY.md" && lines > MAX_MEMORY_LINES) {
    throw new Error(
      `MEMORY.md would have ${lines} lines; the limit is ${MAX_MEMORY_LINES}. Remove or merge entries first.`,
    );
  }
}
