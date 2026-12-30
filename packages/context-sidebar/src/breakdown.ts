import type { SessionMessageInfo } from "@opencode/client";
import { assistantMessagesWithUsage, safeNumber } from "./context";

export type BreakdownKind = "system" | "skills" | "user" | "replies" | "thinking" | "calls" | "results" | "summaries";

export interface BreakdownPiece {
  name: string;
  text: string;
  tokens: number;
}

export interface BreakdownPart {
  kind: BreakdownKind;
  tokens: number;
  pieces: BreakdownPiece[];
}

export interface SessionTotals {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheHitPercent?: number;
  output: number;
  reasoning: number;
  cost: number;
  compactions: number;
}

export interface ContextBreakdown {
  parts: BreakdownPart[];
  usedTokens: number;
  freeTokens: number;
  contextWindow: number;
  totals: SessionTotals;
}

const KINDS: readonly BreakdownKind[] = [
  "system",
  "skills",
  "user",
  "replies",
  "thinking",
  "calls",
  "results",
  "summaries",
];

const CHARS_PER_TOKEN = 4;
const IMAGE_CHARS = 4_800;

type RawMessage = SessionMessageInfo & {
  text?: string;
  summary?: string;
  description?: string;
  name?: string;
  skill?: string;
  command?: string;
  status?: string;
  output?: { output?: string };
  files?: Array<{ name?: string; uri?: string }>;
  content?: Array<{
    type: string;
    text?: string;
    name?: string;
    state?: {
      status?: string;
      input?: unknown;
      output?: unknown;
      content?: unknown;
      error?: unknown;
      title?: string;
    };
  }>;
};

function firstLine(text: string, fallback = "(empty)"): string {
  const line = text.replace(/\s+/g, " ").trim().slice(0, 72);
  return line || fallback;
}

function stringifyUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolResultText(state: NonNullable<NonNullable<RawMessage["content"]>[number]["state"]>): string {
  if (typeof state.output === "string" && state.output) return state.output;
  if (Array.isArray(state.content)) {
    const parts = state.content.flatMap((entry) => {
      if (typeof entry === "string") return [entry];
      if (entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string") {
        return [entry.text];
      }
      return [];
    });
    if (parts.length > 0) return parts.join("\n");
  }
  if (state.content !== undefined) return stringifyUnknown(state.content);
  if (state.error !== undefined) return stringifyUnknown(state.error);
  return "";
}

function activeContextSlice(messages: readonly SessionMessageInfo[], boundary?: string): SessionMessageInfo[] {
  const end = boundary ? messages.findIndex((m) => m?.id === boundary) : messages.length;
  if (end < 0) return [];
  const compactionIndex = messages.findLastIndex(
    (m, i) => m?.type === "compaction" && (m as RawMessage).status === "completed" && i < end,
  );
  // Keep the completed compaction summary itself plus everything after it.
  const start = compactionIndex >= 0 ? compactionIndex : 0;
  return messages.slice(start, end);
}

export function calculateSessionTotals(messages: readonly SessionMessageInfo[], boundary?: string): SessionTotals {
  const end = boundary ? messages.findIndex((m) => m?.id === boundary) : messages.length;
  const scoped = end < 0 ? [] : messages.slice(0, end);
  const compactions = scoped.filter((m) => m?.type === "compaction" && (m as RawMessage).status === "completed").length;

  let input = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let output = 0;
  let reasoning = 0;
  let cost = 0;

  for (const msg of assistantMessagesWithUsage(messages, boundary)) {
    input += safeNumber(msg.tokens.input);
    cacheRead += safeNumber(msg.tokens.cache?.read);
    cacheWrite += safeNumber(msg.tokens.cache?.write);
    output += safeNumber(msg.tokens.output);
    reasoning += safeNumber(msg.tokens.reasoning);
    cost += safeNumber(msg.cost);
  }

  const totalInput = input + cacheRead + cacheWrite;
  const cacheHitPercent = totalInput > 0 ? Math.round((cacheRead / totalInput) * 10000) / 100 : undefined;

  return { input, cacheRead, cacheWrite, cacheHitPercent, output, reasoning, cost, compactions };
}

export function calculateContextBreakdown(input: {
  activeMessages: readonly SessionMessageInfo[];
  historicalMessages: readonly SessionMessageInfo[];
  boundary?: string;
  reportedTokens: number;
  contextWindow: number;
}): ContextBreakdown {
  const active = activeContextSlice(input.activeMessages, input.boundary) as RawMessage[];
  const buckets = new Map<BreakdownKind, BreakdownPiece[]>();

  const add = (kind: BreakdownKind, name: string, text: string, extraChars = 0) => {
    const trimmed = text.trim();
    if (!trimmed && extraChars <= 0) return;
    const tokens = (text.length + extraChars) / CHARS_PER_TOKEN;
    const list = buckets.get(kind) ?? [];
    list.push({ name: firstLine(name), text: trimmed || "(attachment)", tokens });
    buckets.set(kind, list);
  };

  for (const message of active) {
    if (!message) continue;
    switch (message.type) {
      case "system": {
        add("system", message.description || "System message", message.text ?? "");
        break;
      }
      case "skill": {
        add("skills", message.name || message.skill || "Skill", message.text ?? "");
        break;
      }
      case "user": {
        const files = message.files?.length ?? 0;
        add("user", firstLine(message.text ?? "", "User message"), message.text ?? "", files * IMAGE_CHARS);
        break;
      }
      case "shell": {
        const body = [message.command ? `$ ${message.command}` : "", message.output?.output ?? ""]
          .filter(Boolean)
          .join("\n");
        add("user", `! ${firstLine(message.command ?? "shell")}`, body);
        break;
      }
      case "compaction": {
        if (message.summary) {
          add("summaries", "Compaction summary", message.summary);
        }
        break;
      }
      case "assistant": {
        for (const part of message.content ?? []) {
          if (part.type === "text" && part.text) {
            add("replies", firstLine(part.text, "Reply"), part.text);
          } else if (part.type === "reasoning" && part.text) {
            add("thinking", firstLine(part.text, "Thinking"), part.text);
          } else if (part.type === "tool") {
            const toolName = part.name || "tool";
            const inputText = stringifyUnknown(part.state?.input);
            const label = part.state?.title ? `${toolName}: ${part.state.title}` : toolName;
            if (inputText) add("calls", label, inputText);
            if (part.state) {
              const resultText = toolResultText(part.state);
              if (resultText) add("results", label, resultText);
            }
          }
        }
        break;
      }
    }
  }

  const estimated = [...buckets.values()].flat().reduce((sum, piece) => sum + piece.tokens, 0);
  const reported = safeNumber(input.reportedTokens);

  // When the provider reports more tokens than the visible messages account for,
  // the remainder is the prompt baseline (system prompt, tool schemas, MCP catalog, AGENTS.md).
  let scale = 1;
  if (reported > 0) {
    if (estimated > reported) {
      scale = reported / estimated;
    } else if (reported - estimated > 20) {
      const overhead = reported - estimated;
      const list = buckets.get("system") ?? [];
      list.unshift({
        name: "System prompt, tools & instructions",
        text: "Baseline tokens reported by the provider outside message text (system prompt, tool schemas, MCP catalog, and instruction files).",
        tokens: overhead,
      });
      buckets.set("system", list);
    }
  }

  const parts: BreakdownPart[] = [];
  for (const kind of KINDS) {
    const rawPieces = buckets.get(kind);
    if (!rawPieces || rawPieces.length === 0) continue;
    const pieces = rawPieces
      .map((piece) => ({ ...piece, tokens: Math.round(piece.tokens * scale) }))
      .filter((piece) => piece.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);
    if (pieces.length === 0) continue;
    parts.push({
      kind,
      tokens: pieces.reduce((sum, piece) => sum + piece.tokens, 0),
      pieces,
    });
  }

  const usedTokens = reported > 0 ? Math.round(reported) : parts.reduce((sum, part) => sum + part.tokens, 0);
  const contextWindow = Math.round(safeNumber(input.contextWindow));
  const freeTokens = contextWindow > 0 ? Math.max(0, contextWindow - usedTokens) : 0;
  const totals = calculateSessionTotals(input.historicalMessages, input.boundary);

  return { parts, usedTokens, freeTokens, contextWindow, totals };
}
