/** @jsxImportSource @opentui/solid */
/**
 * Context usage widget for the OpenCode V2 TUI sidebar, with a chevron button
 * that opens an OpenCode-Web-style breakdown modal (Session buckets, Setup &
 * rules with individual System prompts & Tool catalog schemas, Added-over-time
 * chart, Unused window space, and verbatim item inspection).
 *
 * Claimed as the first element inside `sidebar.content`, so it renders above
 * every section the host appends to the sidebar, regardless of enable order.
 */

import type { SessionMessageInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin/tui";
import { RGBA, TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal, For, Index, onMount, Show } from "solid-js";
import { calculateContextBreakdown, calculateSessionTotals } from "./breakdown";
import { calculateCacheHitPercent, calculateUsage, safeNumber } from "./context";
import { loadSessionMessages } from "./database";
import { createSessionMessageCache } from "./history";
import {
  BUCKET_META,
  buildFallbackViewModel,
  buildUsageViewModel,
  type SessionContextUsage,
  type UsageBucketID,
  type UsageViewBucket,
  type UsageViewItem,
  type UsageViewModel,
} from "./usage";

const sessionMessageCache = createSessionMessageCache(loadSessionMessages, 5_000);
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

// Verified Nerd Font v3 Octicons codepoints.
export const ICON_CHEVRON_RIGHT = "\uF460"; // nf-oct-chevron_right
export const ICON_CHEVRON_LEFT = "\uF47D"; // nf-oct-chevron_left
export const ICON_CHEVRON_DOWN = "\uF47C"; // nf-oct-chevron_down

const SPARK_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;
const MINI_BAR_WIDTH = 10;
const INLINE_ITEM_LIMIT = 10;

type ContextUsageFn = (input: {
  sessionID: string;
  topItems?: number;
  includeText?: boolean;
}) => Promise<SessionContextUsage>;

type ClientWithContextUsage = {
  session?: {
    context?: (input: { sessionID: string }) => Promise<SessionMessageInfo[]>;
    contextUsage?: ContextUsageFn;
  };
  experimental?: {
    session?: {
      contextUsage?: ContextUsageFn;
    };
  };
};

function formatTokens(value: number): string {
  return compact.format(Math.max(0, Math.round(safeNumber(value))));
}

function formatShare(part: number, whole: number): string {
  if (whole <= 0) return "--";
  const share = (part / whole) * 100;
  if (share > 0 && share < 0.1) return "<0.1%";
  if (share >= 10) return `${Math.round(share)}%`;
  return `${share.toFixed(1)}%`;
}

function mix(from: RGBA, to: RGBA, t: number): RGBA {
  return RGBA.fromValues(from.r + (to.r - from.r) * t, from.g + (to.g - from.g) * t, from.b + (to.b - from.b) * t, 1);
}

// Warning sits at 70% so the gradient keeps the old success/warning/error thresholds.
function heat(feedback: Plugin.Context["theme"]["text"]["feedback"], t: number): RGBA {
  return t < 0.7
    ? mix(feedback.success.base, feedback.warning.base, t / 0.7)
    : mix(feedback.warning.base, feedback.error.base, Math.min(1, (t - 0.7) / 0.3));
}

function bucketColor(theme: Plugin.Context["theme"], id: UsageBucketID): RGBA {
  const syntax = theme.syntax;
  switch (id) {
    case "shell":
      return theme.text.feedback.success.base;
    case "codemode":
      return syntax?.function ?? theme.text.feedback.info.base;
    case "reasoning":
      return theme.text.feedback.warning.base;
    case "chat":
      return theme.text.base;
    case "files":
      return syntax?.type ?? theme.text.feedback.info.base;
    case "agents":
      return syntax?.keyword ?? theme.text.feedback.info.base;
    case "media":
      return syntax?.number ?? theme.text.feedback.warning.base;
    case "compaction":
      return theme.text.feedback.error.base;
    case "notices":
      return theme.text.muted;
    case "skills":
      return syntax?.operator ?? theme.text.feedback.info.base;
    case "cm_catalog":
      return syntax?.keyword ?? theme.text.feedback.info.base;
    case "baseline":
      return syntax?.number ?? theme.text.muted;
    case "mcp":
      return syntax?.type ?? theme.text.feedback.success.base;
    case "agents_local":
    case "agents_global":
      return syntax?.string ?? theme.text.feedback.warning.base;
    case "unattributed":
      return theme.text.muted;
  }
}

function miniBar(tokens: number, whole: number): { filled: string; rest: string } {
  const ratio = whole > 0 ? Math.max(0, Math.min(1, tokens / whole)) : 0;
  const count = tokens > 0 ? Math.max(1, Math.round(ratio * MINI_BAR_WIDTH)) : 0;
  return {
    filled: "━".repeat(count),
    rest: "─".repeat(Math.max(0, MINI_BAR_WIDTH - count)),
  };
}

function Row(props: { label: string; value: string; fg: RGBA; muted: RGBA }) {
  return (
    <box flexDirection="row" justifyContent="space-between" width="100%">
      <text fg={props.muted}>{props.label}</text>
      <text fg={props.fg}>{props.value}</text>
    </box>
  );
}

type TimelineMode = "added" | "total" | "cache";

type ModalPage =
  | { type: "overview" }
  | { type: "bucket"; bucket: UsageViewBucket }
  | { type: "item"; title: string; subtitle?: string; text: string; back: "overview" | UsageViewBucket };

export function ContextModal(props: {
  context: Plugin.Context;
  sessionID: string;
  initialMessages: readonly SessionMessageInfo[];
  historicalMessages: readonly SessionMessageInfo[];
  boundary?: string;
  reportedTokens: number;
  contextWindow: number;
}) {
  const theme = () => props.context.theme;
  const [page, setPage] = createSignal<ModalPage>({ type: "overview" });
  const [liveMessages, setLiveMessages] = createSignal<readonly SessionMessageInfo[]>(props.initialMessages);
  const [serverUsage, setServerUsage] = createSignal<SessionContextUsage | undefined>(undefined);
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set());
  const [timelineMode, setTimelineMode] = createSignal<TimelineMode>("added");
  const [barWidth, setBarWidth] = createSignal(64);
  const [hoveredKey, setHoveredKey] = createSignal<string | undefined>(undefined);

  onMount(() => {
    props.context.ui.dialog.set({ size: "xlarge", centered: true });
    const client = props.context.client as unknown as ClientWithContextUsage | undefined;
    const fetchContext = client?.session?.context;
    if (fetchContext) {
      void fetchContext({ sessionID: props.sessionID })
        .then((messages) => {
          if (Array.isArray(messages) && messages.length > 0) setLiveMessages(messages);
        })
        .catch(() => {});
    }
    const fetchUsage = client?.experimental?.session?.contextUsage ?? client?.session?.contextUsage;
    if (fetchUsage) {
      void fetchUsage({ sessionID: props.sessionID, topItems: 50, includeText: true })
        .then((usage) => {
          if (usage && Array.isArray(usage.buckets)) setServerUsage(usage);
        })
        .catch(() => {});
    }
  });

  const totals = createMemo(() => calculateSessionTotals(props.historicalMessages, props.boundary));

  const viewModel = createMemo<UsageViewModel>(() => {
    const usage = serverUsage();
    if (usage) return buildUsageViewModel(usage, liveMessages(), totals());
    return buildFallbackViewModel(
      calculateContextBreakdown({
        activeMessages: liveMessages(),
        historicalMessages: props.historicalMessages,
        boundary: props.boundary,
        reportedTokens: props.reportedTokens,
        contextWindow: props.contextWindow,
      }),
    );
  });

  const toggleBucket = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openItem = (item: UsageViewItem, back: "overview" | UsageViewBucket) => {
    if (!item.text) return;
    setPage({
      type: "item",
      title: item.label,
      subtitle: `${formatTokens(item.tokens)} tokens${item.tag ? ` · ${item.tag}` : ""}`,
      text: item.text,
      back,
    });
  };

  const stackedCells = createMemo(() => {
    const vm = viewModel();
    const width = Math.max(12, barWidth());
    const whole = vm.limit > 0 ? vm.limit : vm.measured;
    if (whole <= 0) return Array.from({ length: width }, () => ({ char: "▱", fg: theme().text.muted }));

    const cells: Array<{ char: string; fg: RGBA }> = [];
    for (const bucket of vm.allBuckets) {
      const count = bucket.tokens > 0 ? Math.max(1, Math.round((bucket.tokens / whole) * width)) : 0;
      const fg = bucketColor(theme(), bucket.id);
      for (let i = 0; i < count && cells.length < width; i++) {
        cells.push({ char: "▰", fg });
      }
    }
    const emptyColor = theme().border?.base ?? theme().text.muted;
    while (cells.length < width) {
      cells.push({ char: "▱", fg: emptyColor });
    }
    if (vm.compactionTrigger && vm.limit > 0 && vm.compactionTrigger < vm.limit) {
      const triggerIndex = Math.min(width - 1, Math.max(0, Math.round((vm.compactionTrigger / vm.limit) * width)));
      cells[triggerIndex] = { char: "│", fg: theme().text.muted };
    }
    return cells;
  });

  const timelineData = createMemo(() => {
    const steps = viewModel().steps;
    if (steps.length === 0) return undefined;
    const mode = timelineMode();
    const width = Math.max(12, barWidth());

    // Sample or stretch steps cleanly to fit available width.
    const values = steps.map((step) => {
      if (mode === "added") return Math.max(0, safeNumber(step.delta));
      if (mode === "total") return Math.max(0, safeNumber(step.prompt));
      const denom = safeNumber(step.input) + safeNumber(step.cacheRead) + safeNumber(step.cacheWrite);
      return denom > 0 ? (safeNumber(step.cacheRead) / denom) * 100 : 0;
    });

    const maxVal = Math.max(1, mode === "cache" ? 100 : Math.max(...values));
    const sampled =
      steps.length <= width
        ? steps.map((step, i) => ({ step, value: values[i]! }))
        : Array.from({ length: width }, (_, slot) => {
            const start = Math.floor((slot * steps.length) / width);
            const end = Math.max(start + 1, Math.floor(((slot + 1) * steps.length) / width));
            let best = start;
            for (let i = start + 1; i < end; i++) {
              if (values[i]! > values[best]!) best = i;
            }
            return { step: steps[best]!, value: values[best]! };
          });

    const cells = sampled.map(({ step, value }) => {
      const level = Math.min(SPARK_BLOCKS.length - 1, Math.max(0, Math.floor((value / maxVal) * SPARK_BLOCKS.length)));
      let fg: RGBA;
      if (mode === "cache") {
        fg = heat(theme().text.feedback, Math.max(0, Math.min(1, 1 - value / 100)));
      } else {
        const primary = step.primary && step.primary in BUCKET_META ? (step.primary as UsageBucketID) : "chat";
        fg = bucketColor(theme(), primary);
      }
      return { char: SPARK_BLOCKS[level]!, fg };
    });

    const first = steps[0]!;
    const last = steps[steps.length - 1]!;
    const peak = Math.max(...values);
    const leftLabel = `#1 · ${formatTokens(first.prompt)}`;
    const centerLabel =
      mode === "added"
        ? `peak +${formatTokens(peak)}`
        : mode === "total"
          ? `peak ${formatTokens(peak)}`
          : `avg ${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)}%`;
    const rightLabel = `#${steps.length} · ${formatTokens(last.prompt)}`;

    return { cells, leftLabel, centerLabel, rightLabel };
  });

  const goBack = () => {
    const current = page();
    if (current.type === "item") {
      if (current.back === "overview") setPage({ type: "overview" });
      else setPage({ type: "bucket", bucket: current.back });
    } else if (current.type === "bucket") {
      setPage({ type: "overview" });
    } else {
      props.context.ui.dialog.clear();
    }
  };

  useKeyboard((event) => {
    if (event.name === "escape" || event.name === "backspace") {
      event.preventDefault();
      goBack();
    }
  });

  const title = createMemo(() => {
    const current = page();
    if (current.type === "overview") return "Context";
    if (current.type === "bucket") return `${current.bucket.label} (${current.bucket.items.length})`;
    return current.title;
  });

  const renderBucketSection = (heading: string, totalTokens: number, buckets: UsageViewBucket[], wholeUsed: number) => (
    <Show when={buckets.length > 0}>
      <box flexDirection="column" width="100%">
        <box flexDirection="row" justifyContent="space-between" width="100%" paddingTop={1}>
          <text fg={theme().text.base} attributes={TextAttributes.BOLD}>
            {heading}
          </text>
          <text fg={theme().text.muted}>{formatTokens(totalTokens)}</text>
        </box>
        <For each={buckets}>
          {(bucket) => {
            const key = `${bucket.group}:${bucket.id}:${bucket.label}`;
            const isOpen = () => expanded().has(key);
            const hasItems = () => bucket.items.length > 0;
            const color = () => bucketColor(theme(), bucket.id);
            const bar = () => miniBar(bucket.tokens, wholeUsed);
            const visibleItems = () => bucket.items.slice(0, INLINE_ITEM_LIMIT);
            const hiddenCount = () => Math.max(0, bucket.items.length - INLINE_ITEM_LIMIT);

            return (
              <box flexDirection="column" width="100%">
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  gap={2}
                  width="100%"
                  backgroundColor={hoveredKey() === key ? theme().background.raised.base : undefined}
                  onMouseOver={() => setHoveredKey(key)}
                  onMouseOut={() => setHoveredKey(undefined)}
                  onMouseUp={(event) => {
                    if (event.button === 0 && hasItems()) toggleBucket(key);
                  }}
                >
                  <text flexGrow={1} flexShrink={1} minWidth={0} wrapMode="none" truncate selectable={false}>
                    <span style={{ fg: theme().text.muted }}>
                      {hasItems() ? (isOpen() ? ICON_CHEVRON_DOWN : ICON_CHEVRON_RIGHT) : " "}
                    </span>
                    <span style={{ fg: color() }}>{` ${BUCKET_META[bucket.id].icon} `}</span>
                    <span style={{ fg: theme().text.base }}>{bucket.label}</span>
                    <Show when={bucket.count > 0}>
                      <span style={{ fg: theme().text.muted }}>{` (${bucket.count})`}</span>
                    </Show>
                    <Show when={bucket.badge}>
                      <span style={{ fg: theme().text.muted }}>{` · ${bucket.badge}`}</span>
                    </Show>
                  </text>
                  <text flexShrink={0} wrapMode="none" selectable={false}>
                    <span style={{ fg: color() }}>{bar().filled}</span>
                    <span style={{ fg: theme().border?.base ?? theme().text.muted }}>{bar().rest}</span>
                    <span style={{ fg: theme().text.base }}>{formatTokens(bucket.tokens).padStart(7)}</span>
                    <span style={{ fg: theme().text.muted }}>{formatShare(bucket.tokens, wholeUsed).padStart(6)}</span>
                  </text>
                </box>

                <Show when={isOpen()}>
                  <box flexDirection="column" paddingLeft={3} width="100%">
                    <For each={visibleItems()}>
                      {(item) => {
                        const itemKey = `item:${key}:${item.id}`;
                        const clickable = Boolean(item.text);
                        return (
                          <box
                            flexDirection="row"
                            justifyContent="space-between"
                            gap={2}
                            width="100%"
                            backgroundColor={
                              clickable && hoveredKey() === itemKey ? theme().background.raised.base : undefined
                            }
                            onMouseOver={() => {
                              if (clickable) setHoveredKey(itemKey);
                            }}
                            onMouseOut={() => setHoveredKey(undefined)}
                            onMouseUp={(event) => {
                              if (event.button === 0 && clickable) openItem(item, "overview");
                            }}
                          >
                            <text flexGrow={1} flexShrink={1} minWidth={0} wrapMode="none" truncate selectable={false}>
                              <span style={{ fg: clickable ? theme().text.base : theme().text.muted }}>
                                {item.label}
                              </span>
                              <Show when={item.tag}>
                                <span style={{ fg: theme().text.muted }}>{` (${item.tag})`}</span>
                              </Show>
                            </text>
                            <text flexShrink={0} fg={theme().text.muted} wrapMode="none" selectable={false}>
                              {`${formatTokens(item.tokens).padStart(7)} ${clickable ? ICON_CHEVRON_RIGHT : " "}`}
                            </text>
                          </box>
                        );
                      }}
                    </For>
                    <Show when={hiddenCount() > 0}>
                      {(() => {
                        const moreKey = `more:${key}`;
                        return (
                          <box
                            flexDirection="row"
                            justifyContent="space-between"
                            width="100%"
                            backgroundColor={hoveredKey() === moreKey ? theme().background.raised.base : undefined}
                            onMouseOver={() => setHoveredKey(moreKey)}
                            onMouseOut={() => setHoveredKey(undefined)}
                            onMouseUp={(event) => {
                              if (event.button === 0) setPage({ type: "bucket", bucket });
                            }}
                          >
                            <text fg={theme().text.muted} selectable={false}>
                              {`Show all ${bucket.items.length} items ${ICON_CHEVRON_RIGHT}`}
                            </text>
                          </box>
                        );
                      })()}
                    </Show>
                  </box>
                </Show>
              </box>
            );
          }}
        </For>
      </box>
    </Show>
  );

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1} gap={1} width="100%">
      <box flexDirection="row" justifyContent="space-between" gap={2} width="100%">
        <box flexDirection="row" gap={1} flexGrow={1} flexShrink={1} minWidth={0}>
          <Show when={page().type !== "overview"}>
            <box
              flexShrink={0}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={hoveredKey() === "back" ? theme().background.raised.base : undefined}
              onMouseOver={() => setHoveredKey("back")}
              onMouseOut={() => setHoveredKey(undefined)}
              onMouseUp={(event) => {
                if (event.button === 0) goBack();
              }}
            >
              <text fg={hoveredKey() === "back" ? theme().text.base : theme().text.muted} selectable={false}>
                {ICON_CHEVRON_LEFT}
              </text>
            </box>
          </Show>
          <text
            fg={theme().text.base}
            attributes={TextAttributes.BOLD}
            flexGrow={1}
            flexShrink={1}
            minWidth={0}
            wrapMode="none"
            truncate
          >
            {title()}
          </text>
        </box>
        <text
          flexShrink={0}
          fg={hoveredKey() === "close" ? theme().text.base : theme().text.muted}
          selectable={false}
          onMouseOver={() => setHoveredKey("close")}
          onMouseOut={() => setHoveredKey(undefined)}
          onMouseUp={(event) => {
            if (event.button === 0) props.context.ui.dialog.clear();
          }}
        >
          esc
        </text>
      </box>

      <Show when={page().type === "overview"}>
        {(() => {
          const vm = viewModel;
          const wholeUsed = () => (vm().measured > 0 ? vm().measured : vm().sessionTotal + vm().setupTotal);
          const wholeWindow = () => (vm().limit > 0 ? vm().limit : wholeUsed());
          return (
            <box flexDirection="column" gap={1} width="100%">
              <box flexDirection="row" justifyContent="space-between" gap={2} width="100%">
                <text flexGrow={1} flexShrink={1} minWidth={0} wrapMode="none" truncate>
                  <span
                    style={{
                      fg:
                        vm().usedPercent === undefined
                          ? theme().text.muted
                          : heat(theme().text.feedback, (vm().usedPercent ?? 0) / 100),
                    }}
                  >
                    {vm().usedPercent === undefined ? "--" : `${vm().usedPercent}%`}
                  </span>
                  <span style={{ fg: theme().text.muted }}>
                    {vm().limit > 0
                      ? ` · ${formatTokens(vm().measured)} / ${formatTokens(vm().limit)}`
                      : ` · ${formatTokens(vm().measured)} used`}
                  </span>
                  <Show when={vm().cacheHitPercent !== undefined}>
                    <span
                      style={{ fg: theme().text.muted }}
                    >{` · Cache hit ${vm().cacheHitPercent!.toFixed(1)}%`}</span>
                  </Show>
                </text>
                <Show when={vm().limit > 0}>
                  <text flexShrink={0} fg={theme().text.muted} wrapMode="none">
                    {`${formatTokens(vm().freeTokens)} unused`}
                  </text>
                </Show>
              </box>

              <box
                height={1}
                width="100%"
                onSizeChange={function () {
                  if (this.width > 0) setBarWidth(this.width);
                }}
              >
                <text wrapMode="none">
                  <Index each={stackedCells()}>{(cell) => <span style={{ fg: cell().fg }}>{cell().char}</span>}</Index>
                </text>
              </box>

              <Show when={timelineData()}>
                {(tl) => (
                  <box flexDirection="column" width="100%">
                    <box flexDirection="row" justifyContent="space-between" width="100%">
                      <text fg={theme().text.muted}>Added over time</text>
                      <box flexDirection="row" gap={1}>
                        {(["added", "total", "cache"] as const).map((mode) => {
                          const label = mode === "added" ? "Added" : mode === "total" ? "Total" : "Cache";
                          const active = () => timelineMode() === mode;
                          return (
                            <text
                              fg={active() ? theme().text.base : theme().text.muted}
                              attributes={active() ? TextAttributes.BOLD : undefined}
                              selectable={false}
                              onMouseUp={(event) => {
                                if (event.button === 0) setTimelineMode(mode);
                              }}
                            >
                              {label}
                            </text>
                          );
                        })}
                      </box>
                    </box>
                    <text wrapMode="none">
                      <Index each={tl().cells}>{(cell) => <span style={{ fg: cell().fg }}>{cell().char}</span>}</Index>
                    </text>
                    <box flexDirection="row" justifyContent="space-between" width="100%">
                      <text fg={theme().text.muted}>{tl().leftLabel}</text>
                      <text fg={theme().text.muted}>{tl().centerLabel}</text>
                      <text fg={theme().text.muted}>{tl().rightLabel}</text>
                    </box>
                  </box>
                )}
              </Show>

              <scrollbox maxHeight={22} width="100%">
                <box flexDirection="column" width="100%" paddingRight={1}>
                  {renderBucketSection("Session", vm().sessionTotal, vm().sessionBuckets, wholeUsed())}
                  {renderBucketSection("Setup & rules", vm().setupTotal, vm().setupBuckets, wholeUsed())}

                  <Show when={vm().unattributedTokens > 0}>
                    {(() => {
                      const bar = miniBar(vm().unattributedTokens, wholeUsed());
                      return (
                        <box flexDirection="row" justifyContent="space-between" gap={2} width="100%">
                          <text
                            flexGrow={1}
                            flexShrink={1}
                            minWidth={0}
                            wrapMode="none"
                            truncate
                            fg={theme().text.muted}
                          >
                            {`  ${BUCKET_META.unattributed.icon} ${BUCKET_META.unattributed.label}`}
                          </text>
                          <text flexShrink={0} wrapMode="none">
                            <span style={{ fg: theme().text.muted }}>{bar.filled}</span>
                            <span style={{ fg: theme().border?.base ?? theme().text.muted }}>{bar.rest}</span>
                            <span style={{ fg: theme().text.muted }}>
                              {formatTokens(vm().unattributedTokens).padStart(7)}
                            </span>
                            <span style={{ fg: theme().text.muted }}>
                              {formatShare(vm().unattributedTokens, wholeUsed()).padStart(6)}
                            </span>
                          </text>
                        </box>
                      );
                    })()}
                  </Show>

                  <Show when={vm().limit > 0}>
                    <box flexDirection="column" width="100%" paddingTop={1}>
                      <box flexDirection="row" justifyContent="space-between" gap={2} width="100%">
                        <text fg={theme().text.muted}>□ Unused (free)</text>
                        <text flexShrink={0} fg={theme().text.muted} wrapMode="none">
                          {`${formatTokens(vm().freeTokens).padStart(7)}${formatShare(vm().freeTokens, wholeWindow()).padStart(6)}`}
                        </text>
                      </box>
                      <Show when={vm().compactionTrigger || vm().reserve}>
                        <text fg={theme().text.muted} wrapMode="none" truncate>
                          {[
                            vm().compactionTrigger ? `Compaction trigger ${formatTokens(vm().compactionTrigger!)}` : "",
                            vm().reserve ? `Reserve ${formatTokens(vm().reserve!)}` : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </text>
                      </Show>
                    </box>
                  </Show>

                  <box flexDirection="column" width="100%" paddingTop={1}>
                    <text fg={theme().text.base} attributes={TextAttributes.BOLD}>
                      This session
                    </text>
                    <Row
                      label="Uncached input"
                      value={formatTokens(vm().totals.input)}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                    <Row
                      label="Cache read"
                      value={formatTokens(vm().totals.cacheRead)}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                    <Row
                      label="Cache write"
                      value={formatTokens(vm().totals.cacheWrite)}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                    <Row
                      label="Cache hit rate"
                      value={(() => {
                        const hit = vm().totals.cacheHitPercent;
                        return hit === undefined ? "--" : `${hit.toFixed(1)}%`;
                      })()}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                    <Row
                      label="Output"
                      value={formatTokens(vm().totals.output)}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                    <Show when={vm().totals.reasoning > 0}>
                      <Row
                        label="Reasoning"
                        value={formatTokens(vm().totals.reasoning)}
                        fg={theme().text.base}
                        muted={theme().text.muted}
                      />
                    </Show>
                    <Row
                      label="Cost"
                      value={vm().totals.cost > 0 ? `$${vm().totals.cost.toFixed(3)}` : "--"}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                    <Row
                      label="Compactions"
                      value={String(vm().totals.compactions)}
                      fg={theme().text.base}
                      muted={theme().text.muted}
                    />
                  </box>
                </box>
              </scrollbox>
            </box>
          );
        })()}
      </Show>

      <Show when={page().type === "bucket"}>
        {(() => {
          const bucket = () => (page() as Extract<ModalPage, { type: "bucket" }>).bucket;
          return (
            <box flexDirection="column" gap={1} width="100%">
              <text fg={theme().text.muted}>
                {`${bucket().items.length} item${bucket().items.length === 1 ? "" : "s"}, largest first. Click an item to inspect its content.`}
              </text>
              <scrollbox maxHeight={22} width="100%">
                <box flexDirection="column" width="100%" paddingRight={1}>
                  <For each={bucket().items}>
                    {(item) => {
                      const key = `all:${item.id}`;
                      const clickable = Boolean(item.text);
                      return (
                        <box
                          flexDirection="row"
                          justifyContent="space-between"
                          gap={2}
                          width="100%"
                          backgroundColor={
                            clickable && hoveredKey() === key ? theme().background.raised.base : undefined
                          }
                          onMouseOver={() => {
                            if (clickable) setHoveredKey(key);
                          }}
                          onMouseOut={() => setHoveredKey(undefined)}
                          onMouseUp={(event) => {
                            if (event.button === 0 && clickable) openItem(item, bucket());
                          }}
                        >
                          <text
                            fg={clickable ? theme().text.base : theme().text.muted}
                            flexGrow={1}
                            flexShrink={1}
                            minWidth={0}
                            wrapMode="none"
                            truncate
                            selectable={false}
                          >
                            {item.label}
                          </text>
                          <text flexShrink={0} fg={theme().text.muted} wrapMode="none" selectable={false}>
                            {`${formatTokens(item.tokens).padStart(7)}${formatShare(item.tokens, bucket().tokens).padStart(6)} ${clickable ? ICON_CHEVRON_RIGHT : " "}`}
                          </text>
                        </box>
                      );
                    }}
                  </For>
                </box>
              </scrollbox>
            </box>
          );
        })()}
      </Show>

      <Show when={page().type === "item"}>
        {(() => {
          const current = () => page() as Extract<ModalPage, { type: "item" }>;
          return (
            <box flexDirection="column" gap={1} width="100%">
              <Show when={current().subtitle}>
                <text fg={theme().text.muted}>{current().subtitle}</text>
              </Show>
              <scrollbox maxHeight={22} width="100%">
                <box width="100%" paddingRight={1}>
                  <text fg={theme().text.muted} wrapMode="word">
                    {current().text}
                  </text>
                </box>
              </scrollbox>
            </box>
          );
        })()}
      </Show>
    </box>
  );
}

export function View(props: { context: Plugin.Context; sessionID: string }) {
  const sessionMessages = createMemo(() => props.context.data.session.message.list(props.sessionID));
  const historicalMessages = createMemo(() => sessionMessageCache.get(props.sessionID, sessionMessages()));
  const session = createMemo(() => props.context.data.session.get(props.sessionID));
  const models = createMemo(() => props.context.data.location.model.list(session()?.location));
  const theme = () => props.context.theme;

  const usage = createMemo(() => {
    const messages = sessionMessages();
    return calculateUsage(messages, session()?.revert?.messageID, models(), session()?.model);
  });
  const cacheHitPercent = createMemo(() =>
    calculateCacheHitPercent(historicalMessages(), session()?.revert?.messageID),
  );

  const percent = createMemo(() => {
    const state = usage();
    return state && state.contextWindow > 0 ? Math.round((state.tokens / state.contextWindow) * 100) : undefined;
  });

  const tokensText = createMemo(() => {
    const state = usage();
    const used = formatTokens(state?.tokens ?? 0);
    return state && state.contextWindow > 0 ? `${used} / ${formatTokens(state.contextWindow)}` : used;
  });

  const cacheText = createMemo(() => {
    const value = cacheHitPercent();
    return value === undefined ? "--" : `${value.toFixed(1)}%`;
  });

  const fraction = createMemo(() => Math.max(0, Math.min(100, percent() ?? 0)) / 100);
  const color = createMemo(() => heat(theme().text.feedback, fraction()));
  const [openHovered, setOpenHovered] = createSignal(false);

  // Each segment's color depends on its position, so the bar needs its laid-out width.
  const [barWidth, setBarWidth] = createSignal(0);
  const segments = createMemo(() => {
    const width = barWidth();
    const filled = fraction() > 0 ? Math.max(1, Math.round(fraction() * width)) : 0;
    const feedback = theme().text.feedback;
    return Array.from({ length: filled }, (_, index) => heat(feedback, width > 1 ? index / (width - 1) : 0));
  });

  const openDetails = () => {
    const state = usage();
    if (!state) return;
    props.context.ui.dialog.show(() => (
      <ContextModal
        context={props.context}
        sessionID={props.sessionID}
        initialMessages={sessionMessages()}
        historicalMessages={historicalMessages()}
        boundary={session()?.revert?.messageID}
        reportedTokens={state.tokens}
        contextWindow={state.contextWindow}
      />
    ));
  };

  return (
    <Show when={usage()}>
      <box>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme().text.base} attributes={TextAttributes.BOLD}>
            Context
          </text>
          <box flexDirection="row" gap={1}>
            <text fg={percent() === undefined ? theme().text.muted : color()} attributes={TextAttributes.BOLD}>
              {percent() === undefined ? "--" : `${percent()}%`}
            </text>
            <text
              fg={openHovered() ? theme().text.base : theme().text.muted}
              selectable={false}
              onMouseOver={() => setOpenHovered(true)}
              onMouseOut={() => setOpenHovered(false)}
              onMouseUp={(event) => {
                if (event.button === 0) openDetails();
              }}
            >
              {ICON_CHEVRON_RIGHT}
            </text>
          </box>
        </box>
        <box
          height={1}
          onSizeChange={function () {
            setBarWidth(this.width);
          }}
        >
          <text wrapMode="none">
            <Index each={segments()}>{(fg) => <span style={{ fg: fg() }}>▰</span>}</Index>
          </text>
        </box>
        <Row label="Tokens" value={tokensText()} fg={theme().text.base} muted={theme().text.muted} />
        <Row label="Cache hit" value={cacheText()} fg={theme().text.base} muted={theme().text.muted} />
      </box>
    </Show>
  );
}

export default {
  id: "npv12.context-sidebar",
  setup(context) {
    context.keymap.layer(() => {
      const route = context.ui.router.current();
      const sessionID = route.type === "session" ? route.sessionID : undefined;
      return {
        mode: "global",
        commands: [
          {
            id: "session.context.details",
            title: "Inspect context breakdown",
            description: "Show what is using the context window and how much is unused",
            group: "Session",
            palette: true,
            enabled: Boolean(sessionID),
            run: () => {
              if (!sessionID) return;
              const sessionMessages = context.data.session.message.list(sessionID);
              const historicalMessages = sessionMessageCache.get(sessionID, sessionMessages);
              const session = context.data.session.get(sessionID);
              const models = context.data.location.model.list(session?.location);
              const state = calculateUsage(sessionMessages, session?.revert?.messageID, models, session?.model);
              if (!state) return;
              context.ui.dialog.show(() => (
                <ContextModal
                  context={context}
                  sessionID={sessionID}
                  initialMessages={sessionMessages}
                  historicalMessages={historicalMessages}
                  boundary={session?.revert?.messageID}
                  reportedTokens={state.tokens}
                  contextWindow={state.contextWindow}
                />
              ));
            },
          },
        ],
      };
    });

    return context.ui.slot({
      prepend: "sidebar.content",
      render: (props) => <View context={context} sessionID={props.sessionID} />,
    });
  },
} satisfies Plugin.Definition;
