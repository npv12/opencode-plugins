// TUI half of the permission reviewer. The server half writes a "Reason: ..." message into each permission
// request, but the stock permission prompt does not render that field, so this shows it as a card above the
// prompt while it is pending.
import { Plugin } from "@opencode/plugin/tui";
import { TextAttributes } from "@opentui/core";
import { createMemo, For, Show } from "solid-js";

// Text whose `backticked` spans are drawn in the highlight colour, without the backticks.
function Line(props: { context: Plugin.Context; content: string; muted?: boolean }) {
  const text = () => props.context.theme.text;
  return (
    <text wrapMode="word" fg={props.muted ? text().muted : text().base}>
      <For each={props.content.split(/`([^`]+)`/)}>
        {(part, index) =>
          index() % 2 ? <span style={{ fg: text().feedback.warning.base }}>{part}</span> : <span>{part}</span>
        }
      </For>
    </text>
  );
}

function Card(props: { context: Plugin.Context; message: string }) {
  // With no model summary the message is only the fixed reasons, shown in the main colour.
  const summary = () => props.message.split("\n")[0] ?? "";
  const reasons = () => props.message.split("\n").slice(1).join(" ");
  const warning = () => props.context.theme.text.feedback.warning.base;
  // Row: a one-column warning bar, then the content, on the raised panel colour.
  return (
    <box flexDirection="row" marginBottom={1} backgroundColor={props.context.theme.background.raised.base}>
      <box width={1} flexShrink={0} backgroundColor={warning()} />
      <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
        <text fg={warning()} attributes={TextAttributes.BOLD}>
          ⚠ Why this needs you
        </text>
        <box height={1} />
        <Line context={props.context} content={summary()} />
        <Show when={reasons()}>
          <Line context={props.context} content={reasons()} muted />
        </Show>
      </box>
    </box>
  );
}

function Reasons(props: { context: Plugin.Context; sessionID: string }) {
  // Subagent prompts surface in the parent session, so read requests across the whole session family.
  const messages = createMemo(() => {
    const session = props.context.data.session;
    return session
      .family(props.sessionID)
      .flatMap((id) => session.permission.list(id) ?? [])
      .flatMap((request) => request.message?.replace(/^Reason:\s*/, "").trim() || []);
  });
  return (
    <Show when={messages().length > 0}>
      <box flexDirection="column">
        <For each={messages()}>{(message) => <Card context={props.context} message={message} />}</For>
      </box>
    </Show>
  );
}

export default Plugin.define({
  id: "npv12.permission-reviewer.tui",
  setup(context) {
    // The local permission list sometimes lacks the message even though the server has it (seen while the window
    // was focused), so refetch the asking session's requests when a prompt arrives, and once more shortly after.
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const refresh = (sessionID: string) =>
      void context.data.session.permission.sync(sessionID).then(
        () => context.renderer.requestRender(),
        () => {},
      );
    const stopListening = context.data.on("permission.asked", ({ data }) => {
      refresh(data.sessionID);
      const timer = setTimeout(() => {
        timers.delete(timer);
        refresh(data.sessionID);
      }, 1_000);
      timers.add(timer);
    });
    const stopSlot = context.ui.slot({
      append: "session.composer.top",
      render: (input) => <Reasons context={context} sessionID={input.sessionID} />,
    });
    return () => {
      stopSlot();
      stopListening();
      for (const timer of timers) clearTimeout(timer);
    };
  },
});
