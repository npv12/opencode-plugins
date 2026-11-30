import { expect, test } from "bun:test";
import { testRender, type JSX } from "@opentui/solid";
import plugin, {
  extractLinks,
  extractSkills,
  GROUP_ICON,
  LINK_ICON,
  linkRowParts,
  MAX_ROWS_PER_GROUP,
  visibleLinks,
  type LinkKind,
} from "../src/tui";

type Message = Parameters<typeof extractLinks>[0][number];

const user = (id: string, text: string, created = 1): Message => ({ id, type: "user", time: { created }, text });

const labels = (text: string, kind: LinkKind) =>
  extractLinks([user("u", text)])[kind].map((link) => link.label);

test("groups GitHub links and labels issues, pulls, commits, files, and gists", () => {
  const text = [
    "Tracked in https://github.com/acme/app/issues/42.",
    "The fix is https://github.com/acme/app/pull/57",
    "Commit https://github.com/acme/app/commit/abcdef1234567890",
    "File https://github.com/acme/app/blob/main/src/app.ts",
    "Snippet https://gist.github.com/npv12/abcdef1234567890",
  ].join("\n");
  expect(labels(text, "github")).toEqual([
    "acme/app#42",
    "acme/app#57",
    "acme/app@abcdef1",
    "acme/app/src/app.ts",
    "gist abcdef1",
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
      { type: "reasoning", text: "Maybe https://github.com/acme/secret" },
    ],
  };
  expect(extractLinks([message])).toEqual({ github: [], jira: [], linear: [], notion: [] });
});

test("reads only visible message text", () => {
  const message: Message = {
    id: "a",
    type: "assistant",
    summary: "Summary https://github.com/acme/summary",
    content: [
      { type: "text", text: "See https://github.com/acme/app?tab=readme" },
      { type: "text", text: "Again https://github.com/acme/app" },
      { type: "tool", name: "shell", state: { status: "completed", input: { cmd: "gh repo view https://github.com/acme/tool" } } },
    ],
  };
  expect(extractLinks([message]).github.map((link) => link.label)).toEqual(["acme/app"]);
});

test("lists the newest links first", () => {
  const messages = [
    user("u1", "Old https://github.com/acme/old", 1),
    user("u2", "New https://github.com/acme/new", 2),
  ];
  expect(extractLinks(messages).github.map((link) => link.label)).toEqual(["acme/new", "acme/old"]);
});

test("lists every invoked skill once, newest first", () => {
  const messages: Message[] = [
    { id: "s1", type: "skill", skill: "backend-review", name: "backend-review" },
    { id: "u", type: "user", text: "@design review", skills: [{ id: "design", name: "design" }] },
    {
      id: "a",
      type: "assistant",
      content: [
        { type: "tool", name: "skill", state: { status: "completed", input: { id: "code-review" } } },
      ],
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
    text: "See https://github.com/acme/hidden",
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

test("splits the GitHub id from the title and only repeats the repo when needed", () => {
  const link = {
    kind: "github" as const,
    url: "https://github.com/acme/app/issues/42",
    label: "acme/app#42",
    repo: "acme/app",
    id: "#42",
  };
  expect(linkRowParts(link, { title: "Fix the overflow" }, false)).toEqual({ id: "#42", title: "Fix the overflow" });
  expect(linkRowParts(link, { title: "Fix the overflow" }, true)).toEqual({
    id: "acme/app#42",
    title: "Fix the overflow",
  });
  expect(linkRowParts(link, undefined, false)).toEqual({ label: "acme/app#42" });
});

test("renders grouped links in the sidebar", async () => {
  const messages = [
    { type: "user", text: "Tracking in https://github.com/acme/app/issues/42." },
    {
      type: "assistant",
      content: [{ type: "text", text: "See https://linear.app/acme/issue/ENG-7/fix-login." }],
    },
  ];
  let sidebar!: (props: { sessionID: string }) => JSX.Element;
  const context = {
    options: { githubStatus: false },
    theme: {
      text: { base: "#ffffff", muted: "#999999" },
      background: { raised: { base: "#313244" } },
    },
    data: {
      session: { message: { list: () => messages } },
      location: { skill: { list: () => [] } },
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
    expect(frame).toContain("acme/app#42");
    expect(frame).not.toContain("ENG-7 fix login");
    expect(frame).not.toContain(GROUP_ICON.skill);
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
    theme: {
      text: { base: "#ffffff", muted: "#999999" },
      background: { raised: { base: "#313244" } },
    },
    data: {
      session: { message: { list: () => messages } },
      location: {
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
