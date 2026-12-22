import { expect, test } from "bun:test";
import { RGBA } from "@opentui/core";
import { testRender, type JSX } from "@opentui/solid";
import { createSignal } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin, {
  extractLinks,
  extractSkills,
  GROUP_ICON,
  LINK_ICON,
  linkRowParts,
  MAX_ROWS_PER_GROUP,
  parseGithubRemotes,
  ticketIdentity,
  visibleLinks,
  type LinkKind,
} from "../src/tui";

type Message = Parameters<typeof extractLinks>[0][number];

const user = (id: string, text: string, created = 1): Message => ({ id, type: "user", time: { created }, text });

const labels = (text: string, kind: LinkKind) => extractLinks([user("u", text)])[kind].map((link) => link.label);

test("keeps GitHub issues, PRs, and Actions but skips code links", () => {
  const text = [
    "Tracked in https://github.com/acme/app/issues/42.",
    "The fix is https://github.com/acme/app/pull/57",
    "Commit https://github.com/acme/app/commit/abcdef1234567890",
    "File https://github.com/acme/app/blob/main/src/app.ts",
    "Snippet https://gist.github.com/npv12/abcdef1234567890",
    "Run https://github.com/acme/app/actions/runs/123/job/456",
    "Workflow https://github.com/acme/app/actions/workflows/test.yml",
    "https://github.com/acme/app/tree/main",
    "https://github.com/acme/app",
  ].join("\n");
  expect(labels(text, "github")).toEqual([
    "acme/app #42",
    "acme/app #57",
    "acme/app Actions #123",
    "acme/app Actions test.yml",
  ]);
});

test("groups Jira, Linear, and Notion links", () => {
  const text = [
    "https://acme.atlassian.net/browse/ENG-123",
    "https://linear.app/acme/issue/ENG-42/fix-the-login-flow",
    "https://www.notion.so/Team/Design-notes-0123456789abcdef0123456789abcdef",
  ].join("\n");
  const groups = extractLinks([user("u", text)]);
  expect(groups.jira.map((link) => link.label)).toEqual(["ENG-123"]);
  expect(groups.linear.map((link) => link.label)).toEqual(["ENG-42 fix the login flow"]);
  expect(groups.notion.map((link) => link.label)).toEqual(["Design notes"]);
});

test("recognizes the /jira/browse/ path", () => {
  expect(labels("https://simbianai.atlassian.net/jira/browse/TDIR-340", "jira")).toEqual(["TDIR-340"]);
});

test("ignores other domains and reasoning", () => {
  const message: Message = {
    id: "a",
    type: "assistant",
    content: [
      { type: "text", text: "Docs live at https://example.com/guide" },
      { type: "reasoning", text: "Maybe https://github.com/acme/secret/issues/3" },
    ],
  };
  expect(extractLinks([message])).toEqual({ github: [], jira: [], linear: [], notion: [] });
});

test("reads only visible message text", () => {
  const message: Message = {
    id: "a",
    type: "assistant",
    summary: "Summary https://github.com/acme/app/pull/3",
    content: [
      { type: "text", text: "See https://github.com/acme/app/pull/1?tab=readme" },
      { type: "text", text: "Again https://github.com/acme/app/pull/1" },
      {
        type: "tool",
        name: "shell",
        state: { status: "completed", input: { cmd: "gh pr view https://github.com/acme/app/pull/2" } },
      },
    ],
  };
  expect(extractLinks([message]).github.map((link) => link.label)).toEqual(["acme/app #1"]);
});

test("lists the newest links first", () => {
  const messages = [
    user("u1", "Old https://github.com/acme/app/issues/1", 1),
    user("u2", "New https://github.com/acme/app/issues/2", 2),
  ];
  expect(extractLinks(messages).github.map((link) => link.label)).toEqual(["acme/app #2", "acme/app #1"]);
});

test("lists every invoked skill once, newest first", () => {
  const messages: Message[] = [
    { id: "s1", type: "skill", skill: "backend-review", name: "backend-review" },
    { id: "u", type: "user", text: "@design review", skills: [{ id: "design", name: "design" }] },
    {
      id: "a",
      type: "assistant",
      content: [{ type: "tool", name: "skill", state: { status: "completed", input: { id: "code-review" } } }],
    },
    { id: "s2", type: "skill", skill: "code-review", name: "code-review" },
  ];
  expect(extractSkills(messages)).toEqual([
    { id: "code-review", name: "code-review" },
    { id: "design", name: "design" },
    { id: "backend-review", name: "backend-review" },
  ]);
});

test("orders parallel skill calls newest first and accepts migrated names", () => {
  const message: Message = {
    id: "a",
    type: "assistant",
    content: [
      { type: "tool", name: "skill", state: { status: "completed", input: { id: "first" } } },
      { type: "tool", name: "skill", state: { status: "completed", input: { name: "second" } } },
    ],
  };
  expect(extractSkills([message])).toEqual([
    { id: "second", name: "second" },
    { id: "first", name: "first" },
  ]);
});

test("does not read links out of skill content", () => {
  const message: Message = {
    id: "s",
    type: "skill",
    text: "See https://github.com/acme/hidden/issues/1",
    skill: "code-review",
    name: "code-review",
  };
  expect(extractLinks([message])).toEqual({ github: [], jira: [], linear: [], notion: [] });
});

test("caps each group at five rows until expanded", () => {
  const links = Array.from({ length: 7 }, (_, index) => index);
  expect(visibleLinks(links, false)).toEqual([0, 1, 2, 3, 4]);
  expect(visibleLinks(links, true)).toEqual(links);
  expect(MAX_ROWS_PER_GROUP).toBe(5);
});

test("labels issues and PRs using origin, named remotes, or the full repository", () => {
  const link = {
    kind: "github" as const,
    url: "https://github.com/acme/app/issues/42",
    label: "acme/app #42",
    repo: "acme/app",
    id: "#42",
  };
  for (const area of ["issues", "pull"]) {
    const target = { ...link, url: `https://github.com/acme/app/${area}/42` };
    for (const [remotes, expected] of [
      [[], "acme/app #42"],
      [[{ name: "origin", repo: "other/app" }], "acme/app #42"],
      [[{ name: "upstream", repo: "ACME/App" }], "upstream #42"],
      [
        [
          { name: "upstream", repo: "acme/app" },
          { name: "origin", repo: "acme/app" },
        ],
        "#42",
      ],
    ] as const) {
      expect(linkRowParts(target, { title: "Fix the overflow" }, remotes)).toEqual({
        id: expected,
        title: "Fix the overflow",
      });
      expect(linkRowParts(target, undefined, remotes)).toEqual({ label: expected });
    }
  }
});

test("parses GitHub fetch and push remotes without duplicates", () => {
  expect(
    parseGithubRemotes(
      [
        "origin\tgit@github.com:Acme/App.git (fetch)",
        "origin\tgit@github.com:Acme/App.git (push)",
        "upstream\thttps://github.com/other/app.git (fetch)",
        "ssh\tssh://git@github.com/acme/ssh.git (fetch)",
        "port\tssh://git@github.com:22/acme/port.git (fetch)",
        "local\t/some/local/path (fetch)",
        "external\thttps://gitlab.com/acme/app.git (fetch)",
      ].join("\n"),
    ),
  ).toEqual([
    { name: "origin", repo: "acme/app" },
    { name: "upstream", repo: "other/app" },
    { name: "ssh", repo: "acme/ssh" },
    { name: "port", repo: "acme/port" },
  ]);
});

test("deduplicates GitHub subpages and strips query strings and anchors", () => {
  const groups = extractLinks([
    user("u1", "https://github.com/acme/app/pull/42 https://github.com/acme/app/issues/7"),
    user(
      "u2",
      [
        "https://github.com/Acme/App/pull/42/changes?x=1#diff",
        "https://github.com/acme/app/pull/42/files",
        "https://github.com/acme/app/issues/7/timeline",
        "https://github.com/acme/app/actions/runs/99/job/123#step",
        "https://github.com/acme/app/actions/runs/99",
      ].join(" "),
    ),
  ]);
  expect(groups.github.map((link) => link.url)).toEqual([
    "https://github.com/Acme/App/pull/42",
    "https://github.com/acme/app/issues/7",
    "https://github.com/acme/app/actions/runs/99",
  ]);
  expect(groups.github.map((link) => Boolean(link.action))).toEqual([false, false, true]);
});

test("identifies tickets independently of Jira path aliases and Linear slugs", () => {
  const groups = extractLinks([
    user(
      "u",
      [
        "https://acme.atlassian.net/jira/browse/eng-12?x=1",
        "https://acme.atlassian.net/browse/ENG-12",
        "https://linear.app/acme/issue/ENG-42/old-title",
        "https://linear.app/acme/issue/ENG-42/new-title",
        "https://github.com/acme/app/issues/7#comment",
        "https://github.com/acme/app/pull/8",
        "https://github.com/acme/app/actions/runs/9",
      ].join(" "),
    ),
  ]);
  expect(groups.jira).toHaveLength(1);
  expect(groups.linear).toHaveLength(1);
  expect(ticketIdentity(groups.jira[0]!)).toBe("https://acme.atlassian.net/browse/ENG-12");
  expect(ticketIdentity(groups.linear[0]!)).toBe("https://linear.app/acme/issue/ENG-42");
  expect(groups.github.map(ticketIdentity)).toEqual(["https://github.com/acme/app/issues/7", undefined, undefined]);
  expect(ticketIdentity({ ...groups.github[0]!, url: "https://github.com/Acme/App/issues/7" })).toBe(
    "https://github.com/acme/app/issues/7",
  );
});

function memoryStorage() {
  const [state, setState] = createStore<Record<string, string[]>>({});
  return { memory: () => [state, (mutation: (draft: typeof state) => void) => setState(produce(mutation))] };
}

test("reads remotes from the session checkout and refreshes when switching sessions", async () => {
  const directories = [
    mkdtempSync(join(tmpdir(), "opencode-links-origin-")),
    mkdtempSync(join(tmpdir(), "opencode-links-upstream-")),
  ];
  const [sessionID, setSessionID] = createSignal("origin");
  let sidebar!: (props: { sessionID: string }) => JSX.Element;
  for (const [index, directory] of directories.entries()) {
    execFileSync("git", ["init", "--quiet", directory]);
    execFileSync("git", [
      "-C",
      directory,
      "remote",
      "add",
      index === 0 ? "origin" : "upstream",
      "git@github.com:acme/app.git",
    ]);
  }
  const context = {
    options: { githubStatus: false },
    storage: memoryStorage(),
    location: { directory: "/nonexistent" },
    theme: {
      text: { base: "#ffffff", muted: "#999999" },
      background: { raised: { base: "#313244" } },
    },
    data: {
      session: {
        get: (id: string) => ({ location: { directory: directories[id === "origin" ? 0 : 1] } }),
        message: { list: () => [user("u", "https://github.com/acme/app/pull/123")] },
      },
      location: { skill: { list: () => [] } },
    },
    ui: {
      slot: (slot: { append: string; render: typeof sidebar }) => {
        sidebar = slot.render;
        return () => {};
      },
    },
  } as unknown as import("@opencode/plugin/tui").Plugin.Context;
  const dispose = plugin.setup(context);
  const setup = await testRender(
    () =>
      sidebar({
        get sessionID() {
          return sessionID();
        },
      }),
    { width: 60, height: 20 },
  );
  // The remotes come from a real git process, so wait on time rather than on a number of render passes.
  const waitForFrame = async (predicate: (frame: string) => boolean) => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      if (predicate(frame)) return;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for:\n${frame}`);
      await Bun.sleep(10);
    }
  };
  try {
    await waitForFrame((frame) => frame.includes("#123") && !frame.includes("acme/app"));
    setSessionID("upstream");
    await waitForFrame((frame) => frame.includes("upstream #123"));
    setSessionID("origin");
    await waitForFrame((frame) => frame.includes("#123") && !frame.includes("upstream") && !frame.includes("acme/app"));
  } finally {
    dispose();
    setup.renderer.destroy();
    for (const directory of directories) rmSync(directory, { recursive: true });
  }
});

test("renders grouped links in the sidebar", async () => {
  const messages = [
    { type: "skill", skill: "design", name: "design" },
    { type: "user", text: "Tracking in https://github.com/acme/app/issues/42." },
    {
      type: "assistant",
      content: [{ type: "text", text: "See https://linear.app/acme/issue/ENG-7/fix-login." }],
    },
  ];
  let sidebar!: (props: { sessionID: string }) => JSX.Element;
  const context = {
    options: { githubStatus: false },
    storage: memoryStorage(),
    theme: {
      text: { base: "#ffffff", muted: "#999999" },
      background: { raised: { base: "#313244" } },
    },
    data: {
      session: { get: () => undefined, message: { list: () => messages } },
      location: { default: () => ({ directory: "/nonexistent" }), skill: { list: () => [] } },
    },
    ui: {
      slot: (slot: { append: string; render: typeof sidebar }) => {
        if (slot.append === "sidebar.content") sidebar = slot.render;
        return () => {};
      },
    },
  } as unknown as import("@opencode/plugin/tui").Plugin.Context;
  const dispose = plugin.setup(context);
  const setup = await testRender(() => sidebar({ sessionID: "root" }), { width: 60, height: 20 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain(LINK_ICON.github);
    expect(frame).toContain(LINK_ICON.linear);
    expect(frame).toContain("acme/app #42");
    expect(frame).not.toContain("ENG-7 fix login");
    expect(frame.indexOf(GROUP_ICON.skill)).toBeGreaterThan(frame.indexOf(LINK_ICON.linear));
    expect(frame).not.toContain("design");
  } finally {
    dispose();
    setup.renderer.destroy();
  }
});

for (const url of [
  "https://acme.atlassian.net/browse/ENG-123",
  "https://linear.app/acme/issue/ENG-123/fix-login",
  "https://github.com/acme/app/issues/123",
]) {
  test(`dismisses ${url} only in the current session`, async () => {
    const [sessionID, setSessionID] = createSignal("first");
    const [messages, setMessages] = createSignal([user("u", url)]);
    let sidebar!: (props: { sessionID: string }) => JSX.Element;
    const storage = memoryStorage();
    const context = {
      options: { githubStatus: false },
      storage,
      theme: {
        text: { base: "#ffffff", muted: "#999999" },
        background: { raised: { base: "#313244" } },
      },
      data: {
        session: { get: () => undefined, message: { list: messages } },
        location: { default: () => ({ directory: "/nonexistent" }), skill: { list: () => [] } },
      },
      ui: {
        slot: (slot: { append: string; render: typeof sidebar }) => {
          sidebar = slot.render;
          return () => {};
        },
      },
    } as unknown as import("@opencode/plugin/tui").Plugin.Context;
    const dispose = plugin.setup(context);
    const setup = await testRender(
      () =>
        sidebar({
          get sessionID() {
            return sessionID();
          },
        }),
      { width: 60, height: 20 },
    );
    const label = url.includes("github") ? "acme/app #123" : "ENG-123";
    try {
      await setup.renderOnce();
      const rows = setup.captureCharFrame().split("\n");
      const y = rows.findIndex((row) => row.includes("×"));
      const x = rows[y]!.indexOf("×");
      expect(y).toBeGreaterThan(0);
      await setup.mockMouse.click(x, y);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).not.toContain(label);
      expect(storage.memory()[0]).toEqual({ first: [url.replace(/\/fix-login$/, "")] });

      setMessages((existing) => [...existing, user("u2", `${url}?new=1`, 2)]);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).not.toContain(label);

      setSessionID("second");
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain(label);
      expect(setup.captureCharFrame()).toContain("×");

      setSessionID("first");
      await setup.renderOnce();
      expect(setup.captureCharFrame()).not.toContain(label);
    } finally {
      dispose();
      setup.renderer.destroy();
    }
  });
}

test("renders Actions with a distinct glyph and without a dismissal control", async () => {
  let sidebar!: (props: { sessionID: string }) => JSX.Element;
  const context = {
    options: { githubStatus: false },
    storage: memoryStorage(),
    theme: {
      text: { base: "#ffffff", muted: "#999999" },
      background: { raised: { base: "#313244" } },
    },
    data: {
      session: {
        get: () => undefined,
        message: { list: () => [user("u", "https://github.com/acme/app/actions/runs/123")] },
      },
      location: { default: () => ({ directory: "/nonexistent" }), skill: { list: () => [] } },
    },
    ui: {
      slot: (slot: { append: string; render: typeof sidebar }) => {
        sidebar = slot.render;
        return () => {};
      },
    },
  } as unknown as import("@opencode/plugin/tui").Plugin.Context;
  const dispose = plugin.setup(context);
  const setup = await testRender(() => sidebar({ sessionID: "root" }), { width: 60, height: 20 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("▶ acme/app Actions #123");
    expect(frame).not.toContain("×");
    const action = setup
      .captureSpans()
      .lines.flatMap((line) => line.spans)
      .find((span) => span.text.includes("Actions #123"));
    expect(action?.fg).toEqual(RGBA.fromHex("#fab387"));
  } finally {
    dispose();
    setup.renderer.destroy();
  }
});

test("renders invoked skills in the sidebar", async () => {
  const messages = [
    {
      type: "assistant",
      content: [{ type: "tool", name: "skill", state: { status: "completed", input: { id: "code-review" } } }],
    },
    {
      type: "assistant",
      content: [{ type: "tool", name: "skill", state: { status: "completed", input: { id: "design" } } }],
    },
  ];
  let sidebar!: (props: { sessionID: string }) => JSX.Element;
  const context = {
    options: { githubStatus: false },
    storage: memoryStorage(),
    theme: {
      text: { base: "#ffffff", muted: "#999999" },
      background: { raised: { base: "#313244" } },
    },
    data: {
      session: { get: () => undefined, message: { list: () => messages } },
      location: {
        default: () => ({ directory: "/nonexistent" }),
        skill: {
          list: () => [{ id: "code-review", name: "code-review", path: "/tmp/code-review/SKILL.md" }],
        },
      },
    },
    ui: {
      slot: (slot: { append: string; render: typeof sidebar }) => {
        if (slot.append === "sidebar.content") sidebar = slot.render;
        return () => {};
      },
    },
  } as unknown as import("@opencode/plugin/tui").Plugin.Context;
  const dispose = plugin.setup(context);
  const setup = await testRender(() => sidebar({ sessionID: "root" }), { width: 60, height: 20 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain(GROUP_ICON.skill);
    expect(frame).toContain("2");
    expect(frame).toContain("design");
    expect(frame).toContain("code-review");
  } finally {
    dispose();
    setup.renderer.destroy();
  }
});
