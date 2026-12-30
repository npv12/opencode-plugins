/** What each action of the memory tool does. Every action returns the text the model sees; problems are thrown. */
import { sections, type Section } from "./entries";
import type { Search } from "./search";
import { isPeriod, type FileType, type Store } from "./store";

/** About 2,000 tokens. Longer files are read as an outline first, then entry by entry. */
const WHOLE_FILE = 8_000;
const ONE_ENTRY = 16_000;
const SEARCH_OUTPUT = 8_000;
const DEFAULT_RESULTS = 8;
const TITLE = 110;

export interface Input {
  action: "search" | "read" | "update";
  type?: FileType;
  append?: boolean;
  content?: string;
  date?: string;
  entry?: string;
  query?: string;
  max_results?: number;
  oldString?: string;
  newString?: string;
  period?: string;
  projectName?: string;
}

export interface Memory {
  store: Store;
  search: Search;
  /** The project the session works in. */
  project: string;
}

const count = (amount: number, one: string, many = `${one}s`): string => `${amount} ${amount === 1 ? one : many}`;
const uncommitted = (problem?: string): string => (problem ? `\nSaved, but not committed to Git: ${problem}` : "");

function need<Key extends keyof Input>(input: Input, key: Key): NonNullable<Input[Key]> {
  const value = input[key];
  if (value === undefined || !String(value).trim()) throw new Error(`${key} is required for ${input.action}.`);
  return value as NonNullable<Input[Key]>;
}

const projects = (store: Store): string =>
  store
    .list("project")
    .map((name) => name.slice("project/".length, -".md".length))
    .join(", ");

const fileOf = ({ store, project }: Memory, input: Input): string =>
  store.file(need(input, "type"), { date: input.date, project: input.projectName ?? project });

const ACTIONS: Record<Input["action"], (memory: Memory, input: Input) => string | Promise<string>> = {
  read(memory, input) {
    const file = fileOf(memory, input);
    const content = memory.store.read(file);
    if (!content.trim()) {
      const known = input.type === "project" ? ` Known projects: ${projects(memory.store)}.` : "";
      return `${file} is empty or does not exist.${known}`;
    }
    if (input.entry) return readEntry(file, content, input.entry);
    return content.length <= WHOLE_FILE ? content : outline(file, content);
  },

  async update(memory, input) {
    const { store } = memory;
    const file = fileOf(memory, input);
    if (!(input.append ?? input.oldString === undefined)) {
      if (input.newString === undefined) throw new Error("newString is required to edit.");
      return `Edited ${file}.${uncommitted(await store.edit(file, need(input, "oldString"), input.newString))}`;
    }
    const content = need(input, "content");
    // A project's first entry may be a misspelled name.
    const others =
      input.type === "project" && !store.read(file) ? ` This is a new file. Other projects: ${projects(store)}.` : "";
    const { timestamp, problem } = await store.append(file, content);
    return `Added to ${file} at ${timestamp}.${others}${uncommitted(problem)}`;
  },

  search({ search }, input) {
    const query = need(input, "query");
    const within = input.period ? ` in ${input.period}` : "";
    const matches = search.find(query, { limit: input.max_results ?? DEFAULT_RESULTS, period: input.period });
    if (!matches.length) {
      return `Nothing found for "${query}"${within}. Search matches words, so try other words for it.`;
    }

    const shown: string[] = [];
    let size = 0;
    for (const { file, timestamp, heading, text, partial } of matches) {
      const entry = timestamp ?? heading;
      const more = partial ? ` (part of a longer entry${entry ? `; read it with entry "${entry}"` : ""})` : "";
      const result = `[${file}${timestamp ? ` | ${timestamp}` : ""}]${more}\n${text}`;
      if (shown.length && size + result.length > SEARCH_OUTPUT) break;
      shown.push(result);
      size += result.length;
    }
    const left = matches.length - shown.length;
    return `${count(shown.length, "result")}${within}, best first${left ? `; ${left} more did not fit` : ""}:\n\n${shown.join("\n\n")}`;
  },
};

export async function perform(memory: Memory, input: Input): Promise<string> {
  if (input.period && !isPeriod(input.period)) {
    throw new Error(`Invalid period: ${input.period}. Use YYYY, YYYY-MM or YYYY-MM-DD.`);
  }
  return ACTIONS[input.action](memory, input);
}

const titleOf = ({ heading, text }: Section): string => {
  const title = heading || text.split("\n", 1)[0]!;
  return title.length > TITLE ? `${title.slice(0, TITLE)}...` : title;
};

function outline(file: string, content: string): string {
  let last: string | undefined;
  const lines = sections(content).map((section) => {
    const isNew = section.timestamp && section.timestamp !== last;
    last = section.timestamp;
    return `- ${isNew ? `[${section.timestamp}] ` : ""}${titleOf(section)}`;
  });
  return `${file} is long, so this is its outline. Read one part by passing its timestamp or heading as entry, or use search.\n\n${lines.join("\n")}`;
}

function readEntry(file: string, content: string, entry: string): string {
  const all = sections(content);
  const wanted = entry.replace(/^#+\s*/, "").toLowerCase();
  const heading = (matches: (heading: string) => boolean) =>
    all.filter((section) => section.heading && matches(section.heading.toLowerCase()));
  const found = [
    all.filter(({ timestamp }) => timestamp === entry),
    heading((title) => title === wanted),
    heading((title) => title.includes(wanted)),
  ].find(({ length }) => length);
  if (!found) throw new Error(`No entry "${entry}" in ${file}. Read the file without entry to see what it has.`);
  const text = found.map((section) => section.text).join("\n\n");
  return text.length > ONE_ENTRY
    ? `${text.slice(0, ONE_ENTRY)}\n\n[Cut at ${ONE_ENTRY} of ${text.length} characters. The rest is in the file.]`
    : text;
}
