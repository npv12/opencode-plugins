/** @jsxImportSource @opentui/solid */
/**
 * Context usage widget for the OpenCode V2 TUI sidebar.
 *
 * Claimed as the first element inside `sidebar.content`, so it renders above
 * every section the host appends to the sidebar, regardless of enable order.
 */

import type { Plugin } from "@opencode/plugin/tui";
import { RGBA, TextAttributes } from "@opentui/core";
import { createMemo, createSignal, Index, Show } from "solid-js";
import { calculateCacheHitPercent, calculateUsage, safeNumber } from "./context";
import { loadSessionMessages } from "./database";
import { createSessionMessageCache } from "./history";

const sessionMessageCache = createSessionMessageCache(loadSessionMessages, 5_000);
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function formatTokens(value: number): string {
  return compact.format(Math.max(0, Math.round(safeNumber(value))));
}

function formatMoney(value: number): string {
  return `$${safeNumber(value).toFixed(2)}`;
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

function Row(props: { label: string; value: string; fg: RGBA; muted: RGBA }) {
  return (
    <box flexDirection="row" justifyContent="space-between">
      <text fg={props.muted}>{props.label}</text>
      <text fg={props.fg}>{props.value}</text>
    </box>
  );
}

function View(props: { context: Plugin.Context; sessionID: string }) {
  const sessionMessages = createMemo(() => props.context.data.session.message.list(props.sessionID));
  const historicalMessages = createMemo(() => sessionMessageCache.get(props.sessionID, sessionMessages()));
  const session = createMemo(() => props.context.data.session.get(props.sessionID));
  const cost = createMemo(() => props.context.data.session.cost(props.sessionID));
  const models = createMemo(() => props.context.data.location.model.list(session()?.location));
  const theme = () => props.context.theme;

  const usage = createMemo(() => {
    const messages = sessionMessages();
    return calculateUsage(messages, session()?.revert?.messageID, models(), session()?.model);
  });
  const cacheHitPercent = createMemo(() => calculateCacheHitPercent(historicalMessages(), session()?.revert?.messageID));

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

  // Each segment's color depends on its position, so the bar needs its laid-out width.
  const [barWidth, setBarWidth] = createSignal(0);
  const segments = createMemo(() => {
    const width = barWidth();
    const filled = fraction() > 0 ? Math.max(1, Math.round(fraction() * width)) : 0;
    const feedback = theme().text.feedback;
    return Array.from({ length: filled }, (_, index) => heat(feedback, width > 1 ? index / (width - 1) : 0));
  });

  return (
    <Show when={usage() || cost() > 0}>
      <box>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme().text.base} attributes={TextAttributes.BOLD}>
            Context
          </text>
          <text fg={percent() === undefined ? theme().text.muted : color()} attributes={TextAttributes.BOLD}>
            {percent() === undefined ? "--" : `${percent()}%`}
          </text>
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
        <Row label="Cost" value={formatMoney(cost())} fg={theme().text.base} muted={theme().text.muted} />
      </box>
    </Show>
  );
}

export default {
  id: "npv12.context-sidebar",
  setup(context) {
    return context.ui.slot({
      prepend: "sidebar.content",
      render: (props) => <View context={context} sessionID={props.sessionID} />,
    });
  },
} satisfies Plugin.Definition;
