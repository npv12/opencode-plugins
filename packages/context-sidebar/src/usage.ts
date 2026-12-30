import type { SessionMessageInfo } from "@opencode/client";
import type { ContextBreakdown, SessionTotals } from "./breakdown";
import { safeNumber } from "./context";

export type UsageBucketID =
  | "shell"
  | "codemode"
  | "reasoning"
  | "chat"
  | "files"
  | "agents"
  | "media"
  | "compaction"
  | "notices"
  | "skills"
  | "cm_catalog"
  | "baseline"
  | "mcp"
  | "agents_local"
  | "agents_global"
  | "unattributed";

export type BucketGroup = "session" | "setup";

export interface ContextUsagePromptPart {
  label: string;
  source: string;
  chars: number;
  tokens: number;
  text?: string;
}

export interface ContextUsageItemRef {
  kind: string;
  messageID?: string;
  partID?: string;
  toolName?: string;
  index?: number;
  source?: string;
  name?: string;
}

export interface ContextUsageBucketItem {
  id?: string;
  label: string;
  tokens: number;
  chars?: number;
  ref?: ContextUsageItemRef;
}

export interface ContextUsageBucket {
  id: string;
  tokens: number;
  count: number;
  inTok?: number;
  outTok?: number;
  items?: ContextUsageBucketItem[];
}

export interface ContextUsageStep {
  seq: number;
  messageID?: string;
  prompt: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  delta: number;
  primary?: string;
  label?: string;
}

export interface SessionContextUsage {
  sessionID: string;
  throughSeq?: number;
  compacted?: boolean;
  compactionCount?: number;
  estimatedTotal: number;
  window: {
    measured: number;
    limit: number;
    compactionTrigger?: number;
    reserve?: number;
    lastOutput?: number;
    lastReasoning?: number;
    model?: { id?: string; providerID?: string; variant?: string };
  };
  cache?: {
    last?: { input: number; cacheRead: number; cacheWrite: number };
    session?: { input: number; cacheRead: number; cacheWrite: number };
    misses?: number;
  };
  media?: { count: number; bytes: number };
  prompt?: {
    source?: string;
    system?: ContextUsagePromptPart[];
    tools?: ContextUsagePromptPart[];
  };
  buckets: ContextUsageBucket[];
  steps?: ContextUsageStep[];
}

export interface UsageViewItem {
  id: string;
  label: string;
  tokens: number;
  tag?: string;
  text?: string;
}

export interface UsageViewBucket {
  id: UsageBucketID;
  group: BucketGroup;
  label: string;
  tokens: number;
  count: number;
  badge?: string;
  items: UsageViewItem[];
}

export interface UsageViewModel {
  source: "server" | "fallback";
  measured: number;
  limit: number;
  usedPercent?: number;
  freeTokens: number;
  compactionTrigger?: number;
  reserve?: number;
  cacheHitPercent?: number;
  cacheMisses?: number;
  sessionTotal: number;
  setupTotal: number;
  unattributedTokens: number;
  sessionBuckets: UsageViewBucket[];
  setupBuckets: UsageViewBucket[];
  allBuckets: UsageViewBucket[];
  steps: ContextUsageStep[];
  totals: SessionTotals;
}

export interface BucketMeta {
  label: string;
  group: BucketGroup;
  icon: string;
}

// All Nerd Font Octicons codepoints verified against Nerd Fonts v3.
export const BUCKET_META: Record<UsageBucketID, BucketMeta> = {
  shell: { label: "Shell", group: "session", icon: "\uF489" }, // nf-oct-terminal
  codemode: { label: "Code Mode", group: "session", icon: "\uF44F" }, // nf-oct-code
  reasoning: { label: "Thinking", group: "session", icon: "\uF400" }, // nf-oct-light_bulb
  chat: { label: "Messages", group: "session", icon: "\uF41F" }, // nf-oct-comment
  files: { label: "Files", group: "session", icon: "\uF4A5" }, // nf-oct-file
  agents: { label: "Subagents", group: "session", icon: "\uF4FD" }, // nf-oct-people
  media: { label: "Media", group: "session", icon: "\uF4E5" }, // nf-oct-image
  compaction: { label: "Compactions", group: "session", icon: "\uF411" }, // nf-oct-archive
  notices: { label: "Notices", group: "session", icon: "\uF49A" }, // nf-oct-bell
  skills: { label: "Skills", group: "setup", icon: "\uF405" }, // nf-oct-book
  cm_catalog: { label: "Tool catalog", group: "setup", icon: "\uF451" }, // nf-oct-list_unordered
  baseline: { label: "System", group: "setup", icon: "\uF462" }, // nf-oct-sliders
  mcp: { label: "MCP instructions", group: "setup", icon: "\uF492" }, // nf-oct-plug
  agents_local: { label: "AGENTS.md (project)", group: "setup", icon: "\uF413" }, // nf-oct-file_directory
  agents_global: { label: "AGENTS.md (global)", group: "setup", icon: "\uF413" }, // nf-oct-file_directory
  unattributed: { label: "Unattributed", group: "setup", icon: "\uF475" }, // nf-oct-ellipsis
};

const KNOWN_BUCKETS = new Set<string>(Object.keys(BUCKET_META));

function asBucketID(raw: string): UsageBucketID {
  return KNOWN_BUCKETS.has(raw) ? (raw as UsageBucketID) : "baseline";
}

type RawMessage = SessionMessageInfo & {
  text?: string;
  summary?: string;
  content?: Array<{
    id?: string;
    callID?: string;
    type: string;
    text?: string;
    name?: string;
    state?: {
      input?: unknown;
      output?: unknown;
      content?: unknown;
      error?: unknown;
    };
  }>;
};

function prettyJson(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return raw;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return raw;
  }
}

function stringifyValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function resolveMessagePartText(ref: ContextUsageItemRef, messages: Map<string, RawMessage>): string | undefined {
  if (!ref.messageID) return undefined;
  const msg = messages.get(ref.messageID);
  if (!msg) return undefined;

  if (Array.isArray(msg.content) && msg.content.length > 0) {
    let part =
      ref.partID !== undefined ? msg.content.find((p) => p.id === ref.partID || p.callID === ref.partID) : undefined;
    if (!part && typeof ref.index === "number") part = msg.content[ref.index];
    if (part) {
      if (part.type === "tool") {
        const sections: string[] = [];
        if (part.name) sections.push(`Tool: ${part.name}`);
        if (part.state?.input !== undefined) sections.push(`Input:\n${stringifyValue(part.state.input)}`);
        const out =
          typeof part.state?.output === "string" && part.state.output
            ? part.state.output
            : part.state?.content !== undefined
              ? stringifyValue(part.state.content)
              : part.state?.error !== undefined
                ? stringifyValue(part.state.error)
                : "";
        if (out) sections.push(`Output:\n${out}`);
        if (sections.length > 0) return sections.join("\n\n");
      }
      if (typeof part.text === "string" && part.text.trim()) return part.text;
    }
  }

  if (typeof msg.text === "string" && msg.text.trim()) return msg.text;
  if (typeof msg.summary === "string" && msg.summary.trim()) return msg.summary;
  return undefined;
}

function resolvePromptSystemText(
  item: ContextUsageBucketItem,
  systemParts: readonly ContextUsagePromptPart[],
): string | undefined {
  const source = item.ref?.source;
  const name = item.ref?.name ?? item.label;
  const exact = systemParts.find(
    (entry) => (!source || entry.source === source) && (entry.label === name || entry.label === item.label),
  );
  if (exact?.text) return exact.text;
  if (source) {
    const bySource = systemParts.filter((entry) => entry.source === source && entry.text);
    if (bySource.length === 1) return bySource[0]!.text;
    if (bySource.length > 1) return bySource.map((e) => `--- ${e.label} ---\n${e.text}`).join("\n\n");
  }
  return undefined;
}

function expandBucketItems(
  bucket: ContextUsageBucket,
  systemParts: readonly ContextUsagePromptPart[],
  toolParts: readonly ContextUsagePromptPart[],
  messagesByID: Map<string, RawMessage>,
): UsageViewItem[] {
  const out: UsageViewItem[] = [];
  const rawItems = bucket.items ?? [];

  for (const [index, item] of rawItems.entries()) {
    // Expand the server's grouped "Tool definitions (N)" entry into individual tools
    // from prompt.tools[] so the user can see and inspect each tool schema directly.
    if (item.ref?.kind === "tools" && toolParts.length > 0) {
      const sortedTools = [...toolParts].sort((a, b) => safeNumber(b.tokens) - safeNumber(a.tokens));
      for (const tool of sortedTools) {
        out.push({
          id: `${bucket.id}:tool:${tool.label}`,
          label: tool.label,
          tokens: Math.max(0, Math.round(safeNumber(tool.tokens))),
          tag: "tool",
          text: tool.text ? prettyJson(tool.text) : undefined,
        });
      }
      continue;
    }

    let text: string | undefined;
    let tag: string | undefined;
    if (item.ref?.kind === "part") {
      text = resolveMessagePartText(item.ref, messagesByID);
      if (item.ref.toolName && bucket.id !== "shell" && bucket.id !== "skills") {
        tag = item.ref.toolName;
      }
    } else if (item.ref?.kind === "system" || item.ref?.kind === "instruction") {
      text = resolvePromptSystemText(item, systemParts);
      if (bucket.id === "cm_catalog") tag = "instructions";
    }

    out.push({
      id: item.id ?? `${bucket.id}:${index}:${item.label}`,
      label: item.label,
      tokens: Math.max(0, Math.round(safeNumber(item.tokens))),
      ...(tag ? { tag } : {}),
      ...(text ? { text } : {}),
    });
  }

  return out.sort((a, b) => b.tokens - a.tokens);
}

export function buildUsageViewModel(
  usage: SessionContextUsage,
  messages: readonly SessionMessageInfo[],
  totals: SessionTotals,
): UsageViewModel {
  const measured = Math.max(0, Math.round(safeNumber(usage.window?.measured)));
  const limit = Math.max(0, Math.round(safeNumber(usage.window?.limit)));
  const estimatedTotal = Math.max(0, Math.round(safeNumber(usage.estimatedTotal)));
  const usedPercent = limit > 0 ? Math.min(100, Math.round((measured / limit) * 100)) : undefined;
  const freeTokens = limit > 0 ? Math.max(0, limit - measured) : 0;

  const messagesByID = new Map<string, RawMessage>();
  for (const msg of messages) {
    if (msg?.id) messagesByID.set(msg.id, msg as RawMessage);
  }
  const systemParts = usage.prompt?.system ?? [];
  const toolParts = usage.prompt?.tools ?? [];

  const sessionBuckets: UsageViewBucket[] = [];
  const setupBuckets: UsageViewBucket[] = [];

  for (const raw of usage.buckets ?? []) {
    const tokens = Math.max(0, Math.round(safeNumber(raw.tokens)));
    if (tokens <= 0 && (raw.count ?? 0) <= 0) continue;
    const id = asBucketID(raw.id);
    const meta = BUCKET_META[id];
    const items = expandBucketItems(raw, systemParts, toolParts, messagesByID);
    const inTok = safeNumber(raw.inTok);
    const outTok = safeNumber(raw.outTok);
    const badge = inTok > 0 && inTok + outTok > 0 ? `${Math.round((inTok / (inTok + outTok)) * 100)}% in` : undefined;
    const viewBucket: UsageViewBucket = {
      id,
      group: meta.group,
      label: meta.label,
      tokens,
      count: Math.max(raw.count ?? 0, items.length),
      ...(badge ? { badge } : {}),
      items,
    };
    if (meta.group === "session") sessionBuckets.push(viewBucket);
    else setupBuckets.push(viewBucket);
  }

  sessionBuckets.sort((a, b) => b.tokens - a.tokens);
  setupBuckets.sort((a, b) => b.tokens - a.tokens);

  const sessionTotal = sessionBuckets.reduce((sum, b) => sum + b.tokens, 0);
  const setupTotal = setupBuckets.reduce((sum, b) => sum + b.tokens, 0);
  const unattributedTokens = Math.max(0, measured - estimatedTotal);

  const cacheSession = usage.cache?.session;
  let cacheHitPercent = totals.cacheHitPercent;
  if (cacheSession) {
    const denom =
      safeNumber(cacheSession.input) + safeNumber(cacheSession.cacheRead) + safeNumber(cacheSession.cacheWrite);
    if (denom > 0) cacheHitPercent = (safeNumber(cacheSession.cacheRead) / denom) * 100;
  }

  const allBuckets: UsageViewBucket[] = [
    ...sessionBuckets,
    ...setupBuckets,
    ...(unattributedTokens > 0
      ? [
          {
            id: "unattributed" as const,
            group: "setup" as const,
            label: BUCKET_META.unattributed.label,
            tokens: unattributedTokens,
            count: 0,
            items: [],
          },
        ]
      : []),
  ];

  const mergedTotals: SessionTotals = {
    ...totals,
    ...(cacheSession
      ? {
          input: safeNumber(cacheSession.input),
          cacheRead: safeNumber(cacheSession.cacheRead),
          cacheWrite: safeNumber(cacheSession.cacheWrite),
          cacheHitPercent,
        }
      : {}),
    compactions: Math.max(totals.compactions, safeNumber(usage.compactionCount)),
  };

  return {
    source: "server",
    measured,
    limit,
    usedPercent,
    freeTokens,
    compactionTrigger: usage.window?.compactionTrigger ? Math.round(usage.window.compactionTrigger) : undefined,
    reserve: usage.window?.reserve ? Math.round(usage.window.reserve) : undefined,
    cacheHitPercent,
    cacheMisses: usage.cache?.misses,
    sessionTotal,
    setupTotal,
    unattributedTokens,
    sessionBuckets,
    setupBuckets,
    allBuckets,
    steps: usage.steps ?? [],
    totals: mergedTotals,
  };
}

export function buildFallbackViewModel(breakdown: ContextBreakdown): UsageViewModel {
  const sessionBuckets: UsageViewBucket[] = [];
  const setupBuckets: UsageViewBucket[] = [];

  for (const part of breakdown.parts) {
    let id: UsageBucketID;
    let label: string;
    let group: BucketGroup;
    switch (part.kind) {
      case "system":
        id = "baseline";
        label = "System & tools";
        group = "setup";
        break;
      case "skills":
        id = "skills";
        label = "Skills";
        group = "setup";
        break;
      case "user":
        id = "chat";
        label = "Your messages";
        group = "session";
        break;
      case "replies":
        id = "chat";
        label = "Replies";
        group = "session";
        break;
      case "thinking":
        id = "reasoning";
        label = "Thinking";
        group = "session";
        break;
      case "calls":
        id = "codemode";
        label = "Tool calls";
        group = "session";
        break;
      case "results":
        id = "shell";
        label = "Tool results";
        group = "session";
        break;
      case "summaries":
        id = "compaction";
        label = "Summaries";
        group = "session";
        break;
    }

    const viewBucket: UsageViewBucket = {
      id,
      group,
      label,
      tokens: part.tokens,
      count: part.pieces.length,
      items: part.pieces.map((piece, i) => ({
        id: `${part.kind}:${i}`,
        label: piece.name,
        tokens: piece.tokens,
        text: piece.text,
      })),
    };
    if (group === "session") sessionBuckets.push(viewBucket);
    else setupBuckets.push(viewBucket);
  }

  sessionBuckets.sort((a, b) => b.tokens - a.tokens);
  setupBuckets.sort((a, b) => b.tokens - a.tokens);

  const usedPercent =
    breakdown.contextWindow > 0
      ? Math.min(100, Math.round((breakdown.usedTokens / breakdown.contextWindow) * 100))
      : undefined;

  return {
    source: "fallback",
    measured: breakdown.usedTokens,
    limit: breakdown.contextWindow,
    usedPercent,
    freeTokens: breakdown.freeTokens,
    cacheHitPercent: breakdown.totals.cacheHitPercent,
    sessionTotal: sessionBuckets.reduce((sum, b) => sum + b.tokens, 0),
    setupTotal: setupBuckets.reduce((sum, b) => sum + b.tokens, 0),
    unattributedTokens: 0,
    sessionBuckets,
    setupBuckets,
    allBuckets: [...sessionBuckets, ...setupBuckets],
    steps: [],
    totals: breakdown.totals,
  };
}
