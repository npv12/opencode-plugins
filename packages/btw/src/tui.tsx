/** @jsxImportSource @opentui/solid */
/**
 * Parallel /btw side conversation plugin for the OpenCode V2 TUI.
 *
 * Replaces built-in `opencode.btw` (disable via `"-opencode.btw"` in cli.json)
 * with a Pi-style persistent multi-turn side chat:
 *   - `/btw [question]`, `/btw:new [question]`, `/btw:tangent [question]`, and `Alt+/`
 *   - `Side chat` sidebar section with `>` trigger to view or resume anytime
 *   - `session.panel` interactive view (panel or fullscreen) with follow-ups,
 *     `context`/`tangent` mode toggle, Stop, New, and Send-to-chat injection
 */

import type { Plugin } from "@opencode/plugin/tui";
import { RGBA, TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  buildBtwPrompt,
  buildSessionSnapshot,
  emptyThread,
  formatInjection,
  formatModelLabel,
  parseModelSelector,
  qaPairs,
  shortModelLabel,
  type BtwMode,
  type BtwModelSelector,
  type BtwOptions,
  type BtwThreadData,
} from "./thread";

const PANEL_NAME = "btw";
const BTW_TIMEOUT_MS = 120_000;
// Nerd Font icons: nf-oct-chevron_right/left, nf-fa-expand/compress.
export const ICON_CHEVRON_RIGHT = "\uF460";
export const ICON_CHEVRON_LEFT = "\uF47D";
const ICON_EXPAND = "\uF065";
const ICON_COMPRESS = "\uF066";

type StoredThreads = {
  sessions: Record<string, BtwThreadData>;
};

type RuntimeEntry = {
  running?: boolean;
  error?: string;
  notice?: string;
};

type RuntimeState = {
  sessions: Record<string, RuntimeEntry>;
};

type UpdateStored = (mutate: (draft: StoredThreads) => void) => Promise<void>;
type UpdateRuntime = (mutate: (draft: RuntimeState) => void) => void;

export interface BtwActions {
  ask(sessionID: string, text: string, options?: { mode?: BtwMode; fresh?: boolean }): void;
  stop(sessionID: string): void;
  clear(sessionID: string, mode?: BtwMode): void;
  setMode(sessionID: string, mode: BtwMode): void;
  inject(sessionID: string, kind?: "last" | "thread"): Promise<void>;
  open(sessionID: string): void;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Side chat request failed.";
}

function createBtwController(
  context: Plugin.Context,
  stored: StoredThreads,
  updateStored: UpdateStored,
  runtime: RuntimeState,
  updateRuntime: UpdateRuntime,
): { actions: BtwActions; dispose: () => void } {
  const controllers = new Map<string, AbortController>();
  const runSeq = new Map<string, number>();
  const opts = (context.options ?? {}) as BtwOptions;
  const configuredModel = parseModelSelector(opts.model);

  // Clear any orphaned spinners after a hot reload.
  updateRuntime((draft) => {
    for (const entry of Object.values(draft.sessions)) {
      if (entry.running) entry.running = false;
    }
  });

  const getThread = (sessionID: string): BtwThreadData => stored.sessions[sessionID] ?? emptyThread("context");

  const resolveModel = (sessionID: string): BtwModelSelector | undefined => {
    if (configuredModel) return configuredModel;
    const current = context.ui.model.current();
    if (current) {
      return {
        providerID: current.providerID,
        id: current.modelID,
        ...(current.variant ? { variant: current.variant } : {}),
      };
    }
    const sessionModel = context.data.session.get(sessionID)?.model;
    if (sessionModel) {
      return {
        providerID: sessionModel.providerID,
        id: sessionModel.id,
        ...(sessionModel.variant ? { variant: sessionModel.variant } : {}),
      };
    }
    return undefined;
  };

  const setRuntime = (sessionID: string, patch: Partial<RuntimeEntry>) =>
    updateRuntime((draft) => {
      draft.sessions[sessionID] = { ...draft.sessions[sessionID], ...patch };
    });

  const cancel = (sessionID: string) => {
    controllers.get(sessionID)?.abort();
    controllers.delete(sessionID);
    runSeq.set(sessionID, (runSeq.get(sessionID) ?? 0) + 1);
  };

  const actions: BtwActions = {
    open(sessionID: string) {
      const current = context.ui.panel.current();
      if (current?.name === PANEL_NAME && current.sessionID === sessionID) return;
      context.ui.panel.open(PANEL_NAME);
    },

    stop(sessionID: string) {
      if (!runtime.sessions[sessionID]?.running) return;
      cancel(sessionID);
      setRuntime(sessionID, { running: false, notice: "Stopped." });
    },

    clear(sessionID: string, mode?: BtwMode) {
      cancel(sessionID);
      const nextMode = mode ?? getThread(sessionID).mode;
      setRuntime(sessionID, { running: false, error: undefined, notice: undefined });
      void updateStored((draft) => {
        draft.sessions[sessionID] = emptyThread(nextMode);
      });
    },

    setMode(sessionID: string, mode: BtwMode) {
      if (runtime.sessions[sessionID]?.running) {
        setRuntime(sessionID, { notice: "Stop the current answer before switching modes." });
        return;
      }
      setRuntime(sessionID, { notice: undefined, error: undefined });
      void updateStored((draft) => {
        const cur = draft.sessions[sessionID] ?? emptyThread(mode);
        draft.sessions[sessionID] = { ...cur, mode };
      });
    },

    ask(sessionID: string, rawText: string, options = {}) {
      const question = rawText.trim();
      if (!question) return;

      if (options.fresh) {
        cancel(sessionID);
      } else if (runtime.sessions[sessionID]?.running) {
        setRuntime(sessionID, { notice: "Wait for the current answer or press Ctrl+X to stop." });
        return;
      }

      const existing = options.fresh ? emptyThread(options.mode ?? getThread(sessionID).mode) : getThread(sessionID);
      const mode: BtwMode =
        options.fresh || existing.messages.length === 0 ? (options.mode ?? existing.mode) : existing.mode;
      const priorHistory = existing.messages.map((m) => ({ ...m }));
      const model = resolveModel(sessionID);
      const modelLabel = formatModelLabel(model) ?? existing.model;
      const now = Date.now();

      const nextMessages = [...priorHistory, { role: "user" as const, text: question, at: now }];
      void updateStored((draft) => {
        draft.sessions[sessionID] = {
          mode,
          model: modelLabel,
          messages: nextMessages,
        };
      });

      const seq = (runSeq.get(sessionID) ?? 0) + 1;
      runSeq.set(sessionID, seq);
      const controller = new AbortController();
      controllers.set(sessionID, controller);
      setRuntime(sessionID, { running: true, error: undefined, notice: undefined });

      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(BTW_TIMEOUT_MS)]);

      void (async () => {
        try {
          let answer = "";
          if (mode === "context" && !configuredModel && context.client.session?.generate) {
            const prompt = buildBtwPrompt({ mode: "context", history: priorHistory, question });
            const res = await context.client.session.generate({ sessionID, prompt }, { signal });
            answer = (res.text ?? "").trim();
          } else {
            const generateText = context.client.generate?.text;
            if (!generateText) throw new Error("This OpenCode build does not support side generation.");
            const snapshot =
              mode === "context"
                ? buildSessionSnapshot(
                    context.data.session.message.list(sessionID) as unknown as Parameters<
                      typeof buildSessionSnapshot
                    >[0],
                  )
                : undefined;
            const prompt = buildBtwPrompt({ mode, history: priorHistory, question, sessionSnapshot: snapshot });
            const res = await generateText({ prompt, ...(model ? { model } : {}) }, { signal });
            answer = (res.text ?? "").trim();
          }

          if (runSeq.get(sessionID) !== seq) return;
          controllers.delete(sessionID);
          if (!answer) throw new Error("The model returned an empty answer.");

          await updateStored((draft) => {
            const cur = draft.sessions[sessionID] ?? { mode, model: modelLabel, messages: nextMessages };
            draft.sessions[sessionID] = {
              ...cur,
              mode,
              model: modelLabel,
              messages: [...cur.messages, { role: "assistant", text: answer, at: Date.now() }],
            };
          });
          setRuntime(sessionID, { running: false, error: undefined });
        } catch (error) {
          if (runSeq.get(sessionID) !== seq) return;
          controllers.delete(sessionID);
          if (controller.signal.aborted) {
            setRuntime(sessionID, { running: false });
            return;
          }
          setRuntime(sessionID, { running: false, error: errorMessage(error) });
        }
      })();
    },

    async inject(sessionID: string, kind = "last") {
      if (runtime.sessions[sessionID]?.running) return;
      const thread = getThread(sessionID);
      try {
        const text = formatInjection(thread.messages, kind);
        const busy = context.data.session.status(sessionID) === "running";
        await context.client.session.prompt({
          sessionID,
          text,
          ...(busy ? { delivery: "queue" as const } : {}),
        });
        setRuntime(sessionID, {
          notice: kind === "thread" ? "Sent full side thread to main chat." : "Sent last answer to main chat.",
          error: undefined,
        });
      } catch (error) {
        setRuntime(sessionID, { error: errorMessage(error) });
      }
    },
  };

  return {
    actions,
    dispose: () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    },
  };
}

function ActionButton(props: { label: string; fg: RGBA; hoverBg: RGBA; onClick: () => void }) {
  const [hovered, setHovered] = createSignal(false);
  return (
    <box
      flexShrink={0}
      backgroundColor={hovered() ? props.hoverBg : undefined}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        if (event.button === 0) props.onClick();
      }}
    >
      <text fg={props.fg} wrapMode="none" selectable={false}>
        {` ${props.label} `}
      </text>
    </box>
  );
}

export function SidebarView(props: {
  context: Plugin.Context;
  sessionID: string;
  thread?: BtwThreadData;
  runtime?: RuntimeEntry;
  onOpen: () => void;
}) {
  const theme = () => props.context.theme;
  const [arrowHovered, setArrowHovered] = createSignal(false);
  const [bodyHovered, setBodyHovered] = createSignal(false);

  const thread = () => props.thread ?? emptyThread("context");
  const userMessages = createMemo(() => thread().messages.filter((m) => m.role === "user"));
  const lastQuestion = createMemo(() => {
    const last = userMessages().at(-1)?.text ?? "";
    return last.replace(/\s+/g, " ").trim();
  });
  const meta = createMemo(() => {
    const turns = userMessages().length;
    const parts = [thread().mode, `${turns} turn${turns === 1 ? "" : "s"}`];
    if (props.runtime?.running) parts.push("answering");
    else if (props.runtime?.error) parts.push("error");
    return parts.join(" · ");
  });

  return (
    <box width="100%" paddingRight={1} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <text
          fg={props.runtime?.running ? theme().text.feedback.warning.base : theme().text.base}
          attributes={TextAttributes.BOLD}
          selectable={false}
          onMouseUp={(event) => {
            if (event.button === 0) props.onOpen();
          }}
        >
          Side chat
        </text>
        <text
          fg={arrowHovered() ? theme().text.base : theme().text.muted}
          selectable={false}
          onMouseOver={() => setArrowHovered(true)}
          onMouseOut={() => setArrowHovered(false)}
          onMouseUp={(event) => {
            if (event.button === 0) props.onOpen();
          }}
        >
          {` ${ICON_CHEVRON_RIGHT}`}
        </text>
      </box>
      <box
        paddingLeft={1}
        width="100%"
        backgroundColor={bodyHovered() ? theme().background.raised.base : undefined}
        onMouseOver={() => setBodyHovered(true)}
        onMouseOut={() => setBodyHovered(false)}
        onMouseUp={(event) => {
          if (event.button === 0) props.onOpen();
        }}
      >
        <Show
          when={userMessages().length > 0}
          fallback={
            <text fg={theme().text.muted} wrapMode="none" truncate selectable={false}>
              Ask with /btw or Alt+/
            </text>
          }
        >
          <text fg={theme().text.base} minWidth={0} wrapMode="none" truncate selectable={false}>
            {lastQuestion()}
          </text>
          <text
            fg={
              props.runtime?.running
                ? theme().text.feedback.warning.base
                : props.runtime?.error
                  ? theme().text.feedback.error.base
                  : theme().text.muted
            }
            minWidth={0}
            wrapMode="none"
            truncate
            selectable={false}
          >
            {meta()}
          </text>
        </Show>
      </box>
    </box>
  );
}

export type BtwPanelInput = Parameters<
  Extract<Parameters<Plugin.Context["ui"]["slot"]>[0], { append: "session.panel" }>["render"]
>[0];

export function BtwPanelView(props: {
  context: Plugin.Context;
  panel: BtwPanelInput;
  thread?: BtwThreadData;
  runtime?: RuntimeEntry;
  actions: BtwActions;
}) {
  const theme = () => props.context.theme;
  const [draft, setDraft] = createSignal("");

  const thread = () => props.thread ?? emptyThread("context");
  const running = () => props.runtime?.running === true;
  const hasAnswers = createMemo(() => qaPairs(thread().messages).length > 0);
  const turns = createMemo(() => thread().messages.filter((m) => m.role === "user").length);
  const accent = () => theme().text.action?.primary?.base ?? theme().text.feedback.info.base;

  const submit = (value?: string) => {
    const text = (value ?? draft()).trim();
    if (!text) return;
    if (running()) return;
    setDraft("");
    props.actions.ask(props.panel.sessionID, text);
  };

  const toggleMode = () => {
    const next: BtwMode = thread().mode === "context" ? "tangent" : "context";
    props.actions.setMode(props.panel.sessionID, next);
  };

  useKeyboard((event) => {
    if (!props.panel.focused) return;
    if (event.name === "escape") {
      event.preventDefault();
      if (draft()) setDraft("");
      else props.panel.close();
      return;
    }
    if (event.ctrl && event.name === "x") {
      event.preventDefault();
      props.actions.stop(props.panel.sessionID);
    } else if (event.ctrl && event.name === "n") {
      event.preventDefault();
      setDraft("");
      props.actions.clear(props.panel.sessionID);
    } else if (event.ctrl && event.name === "t") {
      event.preventDefault();
      toggleMode();
    } else if (event.ctrl && event.name === "s") {
      event.preventDefault();
      if (!running() && hasAnswers()) void props.actions.inject(props.panel.sessionID, "last");
    } else if (event.ctrl && event.name === "f") {
      event.preventDefault();
      props.panel.toggleFullscreen();
    }
  });

  const narrow = () => props.panel.width < 56;
  const compactHints = () => props.panel.width < 88;

  const hintText = createMemo(() => {
    if (compactHints()) {
      const parts = [
        running() ? "^x stop" : "enter send",
        "^n new",
        ...(running() ? [] : ["^t mode"]),
        ...(!running() && hasAnswers() ? ["^s send"] : []),
        "^f full",
        "esc",
      ];
      return parts.join(" · ");
    }
    const parts = [
      running() ? "ctrl+x stop" : "enter send",
      "ctrl+n new",
      ...(running() ? [] : ["ctrl+t mode"]),
      ...(!running() && hasAnswers() ? ["ctrl+s send to chat"] : []),
      "ctrl+f fullscreen",
      "esc close",
    ];
    return parts.join("  ·  ");
  });

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      paddingLeft={1}
      paddingRight={1}
      paddingTop={1}
      paddingBottom={1}
      gap={1}
      onMouseDown={() => props.panel.focus()}
    >
      <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
        <box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
          <ActionButton
            label={ICON_CHEVRON_LEFT}
            fg={theme().text.muted}
            hoverBg={theme().background.raised.base}
            onClick={() => props.panel.close()}
          />
          <text flexShrink={0} fg={theme().text.base} attributes={TextAttributes.BOLD}>
            BTW
          </text>
          <ActionButton
            label={thread().mode}
            fg={thread().mode === "context" ? accent() : theme().text.muted}
            hoverBg={theme().background.raised.base}
            onClick={toggleMode}
          />
          <Show when={!narrow() && thread().model}>
            <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={theme().text.muted}>
              {shortModelLabel(thread().model)}
            </text>
          </Show>
        </box>
        <box flexDirection="row" gap={1} flexShrink={0}>
          <Show when={!narrow() && turns() > 0}>
            <text flexShrink={0} fg={theme().text.muted}>{`${turns()}t`}</text>
          </Show>
          <Show when={!running() && hasAnswers()}>
            <ActionButton
              label={narrow() ? "Send" : "Send to chat"}
              fg={accent()}
              hoverBg={theme().background.raised.base}
              onClick={() => void props.actions.inject(props.panel.sessionID, "last")}
            />
          </Show>
          <Show when={thread().messages.length > 0}>
            <ActionButton
              label="New"
              fg={theme().text.muted}
              hoverBg={theme().background.raised.base}
              onClick={() => {
                setDraft("");
                props.actions.clear(props.panel.sessionID);
              }}
            />
          </Show>
          <Show when={running()}>
            <ActionButton
              label="Stop"
              fg={theme().text.feedback.error.base}
              hoverBg={theme().background.raised.base}
              onClick={() => props.actions.stop(props.panel.sessionID)}
            />
          </Show>
          <ActionButton
            label={props.panel.presentation === "fullscreen" ? ICON_COMPRESS : ICON_EXPAND}
            fg={theme().text.muted}
            hoverBg={theme().background.raised.base}
            onClick={() => props.panel.toggleFullscreen()}
          />
        </box>
      </box>

      <scrollbox flexGrow={1} stickyScroll stickyStart="bottom" width="100%">
        <box flexDirection="column" gap={1} width="100%" paddingRight={1}>
          <Show
            when={thread().messages.length > 0}
            fallback={
              <box flexDirection="column" gap={1}>
                <text fg={theme().text.muted} wrapMode="word">
                  Ask a side question without interrupting the main agent. Follow-ups stay in this thread and never
                  enter the main context unless you send them.
                </text>
                <text fg={theme().text.muted} wrapMode="word">
                  {thread().mode === "context"
                    ? "Mode: context (sees your main session)."
                    : "Mode: tangent (no main session context)."}
                </text>
              </box>
            }
          >
            <For each={thread().messages}>
              {(message) => (
                <Show
                  when={message.role === "user"}
                  fallback={
                    <text fg={theme().text.base} wrapMode="word">
                      {message.text}
                    </text>
                  }
                >
                  <box border={["left"]} borderColor={accent()} paddingLeft={1} width="100%">
                    <text fg={theme().text.base} attributes={TextAttributes.BOLD} wrapMode="word">
                      {message.text}
                    </text>
                  </box>
                </Show>
              )}
            </For>
          </Show>

          <Show when={running()}>
            <text fg={theme().text.feedback.warning.base}>Answering...</text>
          </Show>
          <Show when={props.runtime?.error}>
            <text fg={theme().text.feedback.error.base} wrapMode="word">
              {props.runtime?.error}
            </text>
          </Show>
          <Show when={props.runtime?.notice}>
            <text fg={theme().text.muted} wrapMode="word">
              {props.runtime?.notice}
            </text>
          </Show>
        </box>
      </scrollbox>

      <box flexDirection="column" width="100%">
        <box backgroundColor={theme().background.raised.base} paddingLeft={1} paddingRight={1} width="100%">
          <input
            focused={props.panel.focused}
            value={draft()}
            placeholder={running() ? "Answering... (Ctrl+X to stop)" : "Ask a follow-up..."}
            onInput={(value) => setDraft(value)}
            onSubmit={(value) => submit(typeof value === "string" ? value : undefined)}
            width="100%"
          />
        </box>
        <text fg={theme().text.muted} wrapMode="word">
          {hintText()}
        </text>
      </box>
    </box>
  );
}

export default {
  id: "npv12.btw",
  setup(context: Plugin.Context) {
    const [stored, updateStored] = context.storage.store<StoredThreads>("btw-threads-v1", {
      initial: { sessions: {} },
    });
    const [runtime, updateRuntime] = context.storage.memory<RuntimeState>("btw-runtime-v1", {
      initial: { sessions: {} },
    });

    const controller = createBtwController(context, stored, updateStored, runtime, updateRuntime);

    const activeSession = () => {
      const route = context.ui.router.current();
      return route.type === "session" ? route.sessionID : undefined;
    };

    const runCommand = (input: string | undefined, opts: { mode?: BtwMode; fresh?: boolean } = {}) => {
      const sessionID = activeSession();
      if (!sessionID) return;
      const question = (input ?? "").trim();
      const currentPanel = context.ui.panel.current();
      // Toggle closed when invoked bare via Alt+/ while already open with no question.
      if (!question && !opts.fresh && !opts.mode && currentPanel?.name === PANEL_NAME) {
        context.ui.panel.close();
        return;
      }
      if (question) {
        controller.actions.ask(sessionID, question, opts);
      } else if (opts.fresh) {
        controller.actions.clear(sessionID, opts.mode);
      } else if (opts.mode) {
        controller.actions.setMode(sessionID, opts.mode);
      }
      controller.actions.open(sessionID);
    };

    context.keymap.layer(() => {
      const sessionID = activeSession();
      return {
        mode: "global",
        commands: [
          {
            id: "btw.open",
            title: "Side chat (/btw)",
            description: "Open or continue the parallel /btw side conversation",
            group: "Session",
            bind: "alt+/",
            palette: true,
            slash: { name: "btw", arguments: true },
            enabled: Boolean(sessionID),
            run: (input) => runCommand(input),
          },
          {
            id: "btw.new",
            title: "New side chat (/btw:new)",
            description: "Start a fresh /btw side conversation with main session context",
            group: "Session",
            palette: true,
            slash: { name: "btw:new", arguments: true },
            enabled: Boolean(sessionID),
            run: (input) => runCommand(input, { mode: "context", fresh: true }),
          },
          {
            id: "btw.tangent",
            title: "Tangent side chat (/btw:tangent)",
            description: "Start a contextless /btw side conversation",
            group: "Session",
            palette: true,
            slash: { name: "btw:tangent", arguments: true },
            enabled: Boolean(sessionID),
            run: (input) => runCommand(input, { mode: "tangent", fresh: true }),
          },
        ],
      };
    });

    const disposeSidebar = context.ui.slot({
      append: "sidebar.content",
      render: (props) => (
        <SidebarView
          context={context}
          sessionID={props.sessionID}
          thread={stored.sessions[props.sessionID]}
          runtime={runtime.sessions[props.sessionID]}
          onOpen={() => controller.actions.open(props.sessionID)}
        />
      ),
    });

    const disposePanel = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL_NAME}>
          <BtwPanelView
            context={context}
            panel={panel}
            thread={stored.sessions[panel.sessionID]}
            runtime={runtime.sessions[panel.sessionID]}
            actions={controller.actions}
          />
        </Show>
      ),
    });

    return () => {
      disposeSidebar();
      disposePanel();
      controller.dispose();
    };
  },
} satisfies Plugin.Definition;
