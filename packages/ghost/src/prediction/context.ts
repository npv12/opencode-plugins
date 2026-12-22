import { createHash } from "node:crypto";

const MAX_MESSAGES = 4;
const DEFAULT_MAX_CHARACTERS = 10000;

// Only textual parts of user and assistant messages are eligible. Tool calls,
// tool results, reasoning, files, images and system/instruction messages are
// never selected, so transient execution events cannot change the context.
const TEXT_PART_TYPES = new Set(["text", "input_text", "output_text", "message"]);

interface Entry {
  role: "user" | "assistant";
  text: string;
}

interface ContextOptions {
  maxCharacters?: number;
  running?: boolean;
}

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  return value != null && typeof value === "object" ? (value as Fields) : {};
}

function asList(messages: unknown): unknown[] {
  if (Array.isArray(messages)) return messages;
  if (messages instanceof Map) return Array.from(messages.values());
  return Object.values(fields(messages));
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value) => typeof value === "string");
}

function roleOf(message: Fields): Entry["role"] | undefined {
  const raw =
    message.role ??
    fields(message.info).role ??
    fields(message.payload).role ??
    fields(message.author).role ??
    message.type;
  const role = typeof raw === "string" ? raw.toLowerCase() : undefined;
  return role === "user" || role === "assistant" ? role : undefined;
}

function partText(value: unknown): string {
  if (typeof value === "string") return value;
  const part = fields(value);
  const type = firstString(part.type, part.kind)?.toLowerCase();
  if (type != null && !TEXT_PART_TYPES.has(type)) return "";
  return firstString(part.text, part.content) ?? "";
}

function textOf(message: Fields): string {
  const payload = fields(message.payload);
  const text = firstString(message.text, payload.text, message.content);
  if (text != null) return text;
  const parts = [message.parts, payload.parts, message.content].find((value) => Array.isArray(value)) ?? [];
  return parts.map(partText).filter(Boolean).join("\n");
}

function select(messages: unknown, running: boolean): Entry[] {
  const entries: Entry[] = [];
  for (const value of asList(messages)) {
    const message = fields(value);
    const role = roleOf(message);
    if (role == null) continue;
    const text = textOf(message).trim();
    if (text.length === 0) continue;
    entries.push({ role, text });
  }

  let filtered = entries;
  if (running) {
    // Drop assistant output produced after the most recent user message: it is
    // the still-running reply, not completed conversation.
    const lastUser = entries.findLastIndex((entry) => entry.role === "user");
    if (lastUser >= 0) {
      filtered = entries.filter((entry, index) => entry.role === "user" || index < lastUser);
    }
  }

  // At most four messages, favouring the newest.
  return filtered.slice(-MAX_MESSAGES);
}

function bound(selected: Entry[], maxCharacters: number): string {
  const limit =
    Number.isFinite(maxCharacters) && maxCharacters > 0 ? Math.floor(maxCharacters) : DEFAULT_MAX_CHARACTERS;
  let list = selected.map(({ role, text }) => ({ role, text }));

  // Keep the newest conversation, not the older messages that happen to fit.
  while (list.length > 1 && JSON.stringify(list).length > limit) list.shift();

  for (;;) {
    const json = JSON.stringify(list);
    if (json.length <= limit) return json;

    const last = list.at(-1);
    if (!last) return json;
    const head = list.slice(0, -1);
    if (last.text.length === 0) {
      list = head;
      continue;
    }

    const emptyJson = JSON.stringify([...head, { role: last.role, text: "" }]);
    if (emptyJson.length > limit) {
      list = head;
      continue;
    }

    // Truncate the oversized newest message by code points so a surrogate pair
    // is never split, and binary-search the largest cut that still fits.
    const points = [...last.text];
    let lo = 0;
    let hi = points.length;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = JSON.stringify([...head, { role: last.role, text: points.slice(0, mid).join("") }]);
      if (candidate.length <= limit) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    list = [...head, { role: last.role, text: points.slice(0, best).join("") }];
    return JSON.stringify(list);
  }
}

/**
 * Build the bounded JSON conversation context for a stateless prediction
 * request. Only recent user and assistant text is selected; tools, tool
 * results, reasoning, files, images and system messages are ignored.
 *
 * Pure and synchronous: it does not call Node-only APIs.
 */
export function contextText(
  messages: unknown,
  { maxCharacters = DEFAULT_MAX_CHARACTERS, running = false }: ContextOptions = {},
): string {
  return bound(select(messages, running), maxCharacters);
}

/**
 * Build the bounded JSON conversation context plus its revision. The revision
 * hashes the selected bounded data so transient events during a running
 * execution do not change it. Requires a Node-compatible SHA-256 runtime.
 */
export function buildContext(messages: unknown, options: ContextOptions = {}): { text: string; revision: string } {
  const text = contextText(messages, options);
  const revision = createHash("sha256").update(text, "utf8").digest("hex");
  return { text, revision };
}
