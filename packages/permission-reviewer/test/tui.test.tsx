import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import type { SlotClaim } from "@opencode/plugin/tui/context";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { createSignal, type JSX } from "solid-js";
import plugin from "../src/tui";

const color = (hex: string) => RGBA.fromHex(hex);

async function mount() {
  const [requests, setRequests] = createSignal<{ message?: string }[]>([]);
  const synced: string[] = [];
  let asked: ((event: { data: { sessionID: string } }) => void) | undefined;
  let render: ((input: { sessionID: string }) => JSX.Element) | undefined;
  const context = {
    theme: {
      text: { base: color("#ffffff"), muted: color("#888888"), feedback: { warning: { base: color("#ffaa00") } } },
      background: { raised: { base: color("#222222") } },
    },
    renderer: { requestRender: () => {} },
    data: {
      on: (_type: string, handler: typeof asked) => {
        asked = handler;
        return () => (asked = undefined);
      },
      session: {
        family: (id: string) => [id, "child"],
        permission: {
          // Only the subagent has a pending request; it must surface in the parent.
          list: (id: string) => (id === "child" ? requests() : undefined),
          sync: async (id: string) => void synced.push(id),
        },
      },
    },
    ui: {
      slot: (claim: SlotClaim) => {
        render = claim.render as unknown as typeof render;
        return () => {};
      },
    },
  };
  const stop = (await plugin.setup(context as unknown as Plugin.Context)) as () => void;
  const ui = await testRender(() => render?.({ sessionID: "root" }), { width: 60, height: 14 });
  await ui.renderOnce();
  return { ui, stop, synced, setRequests, ask: (id: string) => asked?.({ data: { sessionID: id } }) };
}

test("shows the summary and the fixed reasons while a prompt is pending", async () => {
  const f = await mount();
  expect(f.ui.captureCharFrame()).not.toContain("Why this needs you");
  f.setRequests([{ message: "Reason: Deletes `build/` for good.\nIt deletes something." }, {}]);
  await f.ui.renderOnce();
  const frame = f.ui.captureCharFrame();
  expect(frame).toContain("Why this needs you");
  expect(frame).toContain("Deletes build/ for good.");
  expect(frame).toContain("It deletes something.");
  expect(frame).not.toContain("Reason:");
  const span = f.ui
    .captureSpans()
    .lines.flatMap((line) => line.spans)
    .find((item) => item.text.includes("build/"));
  expect(span?.fg.equals(color("#ffaa00"))).toBe(true);
  f.setRequests([]);
  await f.ui.renderOnce();
  expect(f.ui.captureCharFrame()).not.toContain("Why this needs you");
  f.stop();
  f.ui.renderer.destroy();
});

test("refetches the asking session's requests and stops after disposal", async () => {
  const f = await mount();
  f.ask("child");
  expect(f.synced).toEqual(["child"]);
  f.stop();
  f.ask("child");
  await Bun.sleep(1_100);
  expect(f.synced).toEqual(["child"]);
  f.ui.renderer.destroy();
});
