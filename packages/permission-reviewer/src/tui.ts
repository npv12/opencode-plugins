// TUI half of the permission reviewer. The server half writes a "Reason: ..." message into each permission
// request, but the stock permission prompt does not render that field, so this shows it as a card above the
// prompt while it is pending. Self-contained and JSX-free (compiled-Solid calls), because the TUI loads this
// file directly and hot-reload only cache-busts the entry file.
import { TextAttributes } from "@opentui/core";
import { createComponent, createElement, createTextNode, effect, insert, insertNode, setProp } from "@opentui/solid";
import { createMemo, For, Show } from "solid-js";

// A text line whose `backticked` spans are drawn in the highlight colour, without the backticks.
function line(content: string, color: () => unknown, highlight: () => unknown) {
  const text = createElement("text");
  setProp(text, "wrapMode", "word");
  effect(() => setProp(text, "fg", color()));
  content.split(/`([^`]+)`/).forEach((part, i) => {
    if (!part) return;
    if (i % 2 === 0) return insertNode(text, createTextNode(part));
    const span = createElement("span");
    insertNode(span, createTextNode(part));
    effect(() => setProp(span, "style", { fg: highlight() }));
    insertNode(text, span);
  });
  return text;
}

export default {
  id: "npv12.permission-reviewer.tui",
  setup(context: any) {
    // Theme roles differ between OpenCode versions; fall back to the base text colour rather than crash.
    const base = () => context.theme?.text?.base;
    const muted = () => context.theme?.text?.muted ?? base();
    const warning = () => context.theme?.text?.feedback?.warning?.base ?? base();
    const panel = () => context.theme?.background?.raised?.base;

    // The local permission list sometimes lacks the message even though the server has it (seen while the window
    // was focused), so refetch the asking session's requests when a prompt arrives, and once more shortly after.
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const refresh = (sessionID: string) => {
      context.data.session.permission
        .sync(sessionID)
        ?.then?.(() => context.renderer?.requestRender?.())
        .catch?.(() => {});
    };
    const stopListening = context.data.on("permission.asked", (event: { data?: { sessionID?: string } }) => {
      const sessionID = event?.data?.sessionID;
      if (!sessionID) return;
      refresh(sessionID);
      const timer = setTimeout(() => {
        timers.delete(timer);
        refresh(sessionID);
      }, 1_000);
      timers.add(timer);
    });

    const stopSlot = context.ui.slot({
      append: "session.composer.top",
      render: (input: { sessionID: string }) => {
        // Subagent prompts surface in the parent session, so read requests across the whole session family.
        const messages = createMemo(
          () =>
            (context.data.session.family(input.sessionID) ?? [input.sessionID])
              .flatMap((id: string) => context.data.session.permission.list(id) ?? [])
              .map((request: { message?: string }) => request.message?.replace(/^Reason:\s*/, "").trim())
              .filter(Boolean) as string[],
        );
        const list = createElement("box");
        setProp(list, "flexDirection", "column");
        insert(list, () =>
          createComponent(For, {
            get each() {
              return messages();
            },
            children: (message: string) => {
              const [summary, ...rest] = message.split("\n");
              // Row: a one-column warning bar, then the content, on the raised panel colour.
              const card = createElement("box");
              setProp(card, "flexDirection", "row");
              setProp(card, "marginBottom", 1);
              effect(() => {
                const bg = panel();
                if (bg) setProp(card, "backgroundColor", bg);
              });

              const bar = createElement("box");
              setProp(bar, "width", 1);
              setProp(bar, "flexShrink", 0);
              effect(() => setProp(bar, "backgroundColor", warning()));
              insertNode(card, bar);

              const content = createElement("box");
              setProp(content, "flexDirection", "column");
              setProp(content, "flexGrow", 1);
              setProp(content, "paddingLeft", 2);
              setProp(content, "paddingRight", 2);
              setProp(content, "paddingTop", 1);
              setProp(content, "paddingBottom", 1);
              insertNode(card, content);

              const title = createElement("text");
              insertNode(title, createTextNode("⚠ Why this needs you"));
              setProp(title, "attributes", TextAttributes.BOLD);
              effect(() => setProp(title, "fg", warning()));
              insertNode(content, title);

              const gap = createElement("box");
              setProp(gap, "height", 1);
              insertNode(content, gap);

              // With no model summary the message is only the fixed reasons, shown in the main colour.
              insertNode(content, line(summary, base, warning));
              if (rest.length) insertNode(content, line(rest.join(" "), muted, warning));
              return card;
            },
          }),
        );
        return createComponent(Show, {
          get when() {
            return messages().length > 0;
          },
          children: list,
        });
      },
    });
    return () => {
      stopSlot();
      stopListening();
      for (const timer of timers) clearTimeout(timer);
    };
  },
};
