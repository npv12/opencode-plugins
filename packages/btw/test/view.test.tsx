/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import {
  BtwPanelView,
  ICON_CHEVRON_LEFT,
  ICON_CHEVRON_RIGHT,
  SidebarView,
  type BtwActions,
  type BtwPanelInput,
} from "../src/tui";

const context = {
  theme: {
    text: {
      base: RGBA.fromInts(255, 255, 255, 255),
      muted: RGBA.fromInts(150, 150, 150, 255),
      action: { primary: { base: RGBA.fromInts(130, 180, 255, 255) } },
      feedback: {
        warning: { base: RGBA.fromInts(240, 200, 80, 255) },
        error: { base: RGBA.fromInts(240, 90, 90, 255) },
        info: { base: RGBA.fromInts(130, 180, 255, 255) },
      },
    },
    background: { raised: { base: RGBA.fromInts(40, 40, 40, 255) } },
  },
} as unknown as Plugin.Context;

test("sidebar shows Side chat with > button and opens panel on click", async () => {
  let opened = false;
  const setup = await testRender(
    () => (
      <SidebarView
        context={context}
        sessionID="s1"
        thread={{
          mode: "context",
          messages: [
            { role: "user", text: "Why did proxy fail?", at: 1 },
            { role: "assistant", text: "Duplicate subdomain ACL.", at: 2 },
          ],
        }}
        onOpen={() => {
          opened = true;
        }}
      />
    ),
    { width: 34, height: 8 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const header = frame.split("\n")[0]!;
    expect(header).toContain("Side chat");
    expect(header).toContain(ICON_CHEVRON_RIGHT);
    expect(frame).toContain("Why did proxy fail?");
    expect(frame).toContain("context · 1 turn");
    await setup.mockMouse.click(header.lastIndexOf(ICON_CHEVRON_RIGHT), 0);
    expect(opened).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

test("panel renders multi-turn thread and action buttons", async () => {
  let injected = false;
  let toggledMode: string | undefined;
  const actions: BtwActions = {
    ask: () => {},
    stop: () => {},
    clear: () => {},
    setMode: (_id, mode) => {
      toggledMode = mode;
    },
    inject: async () => {
      injected = true;
    },
    open: () => {},
  };
  const panel: BtwPanelInput = {
    name: "btw",
    sessionID: "s1",
    width: 80,
    presentation: "panel",
    focused: true,
    focus: () => {},
    close: () => {},
    toggleFullscreen: () => {},
  };

  const setup = await testRender(
    () => (
      <BtwPanelView
        context={context}
        panel={panel}
        thread={{
          mode: "context",
          model: "claude-agent/opus",
          messages: [
            { role: "user", text: "First question", at: 1 },
            { role: "assistant", text: "First answer", at: 2 },
            { role: "user", text: "Follow-up question", at: 3 },
            { role: "assistant", text: "Follow-up answer", at: 4 },
          ],
        }}
        actions={actions}
      />
    ),
    { width: 84, height: 20 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("BTW");
    expect(frame).toContain("First question");
    expect(frame).toContain("Follow-up answer");
    expect(frame).toContain("Send to chat");
    const headerRow = frame.split("\n").findIndex((line) => line.includes("Send to chat"));
    const headerLine = frame.split("\n")[headerRow]!;
    expect(headerLine).toContain(ICON_CHEVRON_LEFT);
    expect(headerLine).not.toContain("Back");
    await setup.mockMouse.click(headerLine.indexOf("Send to chat") + 2, headerRow);
    expect(injected).toBe(true);
    await setup.mockMouse.click(headerLine.indexOf("context") + 1, headerRow);
    expect(toggledMode).toBe("tangent");
  } finally {
    setup.renderer.destroy();
  }
});
