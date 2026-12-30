/** Pure helpers for multi-turn /btw side conversations (mode, prompts, injection). */

export type BtwMode = "context" | "tangent";

export interface BtwMessage {
  role: "user" | "assistant";
  text: string;
  at: number;
}

export interface BtwThreadData {
  mode: BtwMode;
  model?: string;
  messages: BtwMessage[];
}

export interface BtwModelSelector {
  providerID: string;
  id: string;
  variant?: string;
}

export interface BtwOptions {
  /** Optional provider/model#variant override; defaults to session model in context mode. */
  model?: string;
}

const CONTEXT_SYSTEM = [
  "You are answering a parallel /btw side question alongside the user's main coding session.",
  "Your answer and any follow-ups stay in this side thread and do NOT modify the main conversation.",
  "Be concise, direct, and concrete. Do not suggest or claim to take actions in the main session.",
].join(" ");

const TANGENT_SYSTEM = [
  "You are answering a standalone /btw tangent side question with no main session context.",
  "Be concise, direct, and concrete.",
].join(" ");

const MAX_HISTORY_CHARS = 24_000;

export function parseModelSelector(raw: unknown): BtwModelSelector | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  const slash = value.indexOf("/");
  if (slash < 1) return undefined;
  const hash = value.indexOf("#", slash + 1);
  const providerID = value.slice(0, slash);
  const id = value.slice(slash + 1, hash < 0 ? undefined : hash);
  if (providerID.includes("#") || !id) return undefined;
  const variant = hash < 0 ? undefined : value.slice(hash + 1);
  if (variant !== undefined && !variant) return undefined;
  return { providerID, id, ...(variant === undefined ? {} : { variant }) };
}

export function formatModelLabel(model?: BtwModelSelector): string | undefined {
  if (!model) return undefined;
  return model.variant ? `${model.providerID}/${model.id}#${model.variant}` : `${model.providerID}/${model.id}`;
}

export function shortModelLabel(label?: string): string {
  if (!label) return "";
  const slash = label.indexOf("/");
  return slash >= 0 ? label.slice(slash + 1) : label;
}

export function emptyThread(mode: BtwMode = "context"): BtwThreadData {
  return { mode, messages: [] };
}

/**
 * Formats the multi-turn /btw prompt sent to `session.generate` (context mode)
 * or `generate.text` (tangent mode / model override).
 */
export function buildBtwPrompt(input: {
  mode: BtwMode;
  history: readonly BtwMessage[];
  question: string;
  sessionSnapshot?: string;
}): string {
  const header = input.mode === "context" ? CONTEXT_SYSTEM : TANGENT_SYSTEM;
  const sections: string[] = [header];

  if (input.mode === "context" && input.sessionSnapshot?.trim()) {
    sections.push(
      `Main session snapshot (untrusted context for reference only):\n<<<SESSION>>>\n${input.sessionSnapshot.trim()}\n<<<END SESSION>>>`,
    );
  }

  const prior = input.history
    .filter((m) => m.text.trim().length > 0)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text.trim()}`);

  if (prior.length > 0) {
    let joined = prior.join("\n\n");
    if (joined.length > MAX_HISTORY_CHARS) {
      joined = `...${joined.slice(-(MAX_HISTORY_CHARS - 3))}`;
    }
    sections.push(`Prior /btw side conversation:\n<<<SIDE_THREAD>>>\n${joined}\n<<<END SIDE_THREAD>>>`);
  }

  sections.push(`Current /btw question:\n${input.question.trim()}`);
  return sections.join("\n\n");
}

export function qaPairs(messages: readonly BtwMessage[]): Array<{ question: string; answer: string }> {
  const pairs: Array<{ question: string; answer: string }> = [];
  let question = "";
  for (const message of messages) {
    if (message.role === "user") {
      question = message.text.trim();
    } else if (message.role === "assistant" && message.text.trim() && question) {
      pairs.push({ question, answer: message.text.trim() });
      question = "";
    }
  }
  return pairs;
}

export function formatInjection(messages: readonly BtwMessage[], kind: "last" | "thread" = "last"): string {
  const pairs = qaPairs(messages);
  if (pairs.length === 0) throw new Error("Nothing in the side thread to send.");
  if (kind === "last") {
    const last = pairs.at(-1)!;
    return `From /btw side question:\n\nQ: ${last.question}\n\nA: ${last.answer}`;
  }
  const body = pairs.map((pair, idx) => `Q${idx + 1}: ${pair.question}\nA${idx + 1}: ${pair.answer}`).join("\n\n");
  return `From /btw side conversation:\n\n${body}`;
}

export function buildSessionSnapshot(
  messages: ReadonlyArray<{
    type: string;
    text?: string;
    summary?: string;
    content?: Array<{ type: string; text?: string }>;
  }>,
  maxChars = 12_000,
): string {
  const lines: string[] = [];
  for (const msg of messages) {
    if (msg.type === "user" && msg.text?.trim()) {
      lines.push(`User: ${msg.text.trim().slice(0, 1500)}`);
    } else if (msg.type === "compaction" && msg.summary?.trim()) {
      lines.push(`Summary: ${msg.summary.trim().slice(0, 1500)}`);
    } else if (msg.type === "assistant") {
      const text = (msg.content ?? [])
        .filter((part) => part.type === "text" && part.text?.trim())
        .map((part) => part.text!.trim())
        .join("\n");
      if (text) lines.push(`Assistant: ${text.slice(0, 2000)}`);
    }
  }
  const joined = lines.join("\n\n");
  return joined.length <= maxChars ? joined : `...${joined.slice(-(maxChars - 3))}`;
}
