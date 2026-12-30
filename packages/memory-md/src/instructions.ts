/** What the model is told about memory. */
import type { Store } from "./store";

export const DESCRIPTION = `Long-term memory across sessions, kept as Markdown files.

Actions:
- search: find past work and project knowledge by words. Names, ids, error text and PR numbers work best. period (YYYY, YYYY-MM or YYYY-MM-DD) limits it to daily logs of that time.
- read: read a file. A long one returns an outline; pass a timestamp or heading from it as entry to read that part.
- update: add an entry to a file. With append false, replace oldString, which must occur exactly once, with newString instead.

Types of files:
- daily: log of work done, one file per day (today unless date is given). Use this for task summaries.
- project: lasting knowledge about a project (the current one unless projectName is given).
- user: who the user is and what they prefer.
- memory: principles that apply everywhere.`;

const GUIDE = `## Using memory
The files above are background. Treat remembered facts as leads, and check current code or live behavior before relying on them.
Before work that may have a history, start with memory search: it ranks daily and project knowledge. Look in the files yourself to follow up, or for an exact string. Change them only with the memory tool.
After each task, add a detailed entry to the daily log: files or data changed, checks run with their results, and what is left. For an investigation, record the findings. The daily log is a record of work, not a source of the user's preferences.
Update project memory only for decisions, constraints or pitfalls that later sessions need and that are hard to rediscover from code. Update user only for recurring preferences or stable facts about the user. Keep memory for broad, long-lived principles, not single corrections.
When a lasting fact changes, edit the old statement instead of adding one that contradicts it. Leave periodic clean-up to the dream workflow.
Memory is versioned in Git. Read before you change something, and keep edits the user made.`;

const files = (dir: string): string => `## Memory files
Records of previous sessions are Markdown files in ${dir}: daily/YYYY-MM-DD.md is the log of each day's work, project/<name>.md holds lasting knowledge about a project. Entries start with <!-- YYYY-MM-DD HH:MM:SS -->.
You can explore them with read-only commands or tools, such as ls or fd to see which files exist, rg for an exact string, or git log -p for how a file changed. Search narrowly: they hold several MB. Never change them this way.`;

/** The profile files, where the rest is, and how to use memory when the session has the tool. Undefined when there is nothing to say. */
export function instructions(store: Store, hasTool: boolean): string | undefined {
  const parts = store.profile().map(({ name, content }) => `## ${name}\n\n${content}`);
  if (store.list("daily").length || store.list("project").length) parts.push(files(store.dir));
  if (hasTool) parts.push(GUIDE);
  return parts.join("\n\n") || undefined;
}
