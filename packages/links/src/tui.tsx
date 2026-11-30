/** @jsxImportSource @opentui/solid */

import type { Plugin } from "@opencode/plugin/tui";
import { TextAttributes } from "@opentui/core";
import { execFile, spawn } from "node:child_process";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

export const MAX_ROWS_PER_GROUP = 5;

type CachedMessage = {
  id?: string;
  type: string;
  time?: { created?: number };
  text?: string;
  summary?: string;
  skill?: string;
  name?: string;
  skills?: Array<{ id?: string; name?: string }>;
  content?: Array<{
    type: string;
    text?: string;
    name?: string;
    state?: { status: string; input?: unknown };
  }>;
};

export type LinkKind = "github" | "jira" | "linear" | "notion";

export type GroupKind = LinkKind | "skill";

export type LinkStatus = "merged" | "open" | "closed" | "draft" | "not-planned";

export type GithubInfo = { status?: LinkStatus; title?: string };

export type ExtractedLink = {
  kind: LinkKind;
  url: string;
  label: string;
  repo?: string;
  id?: string;
};

const LINK_KINDS: readonly LinkKind[] = ["github", "jira", "linear", "notion"];

const GROUP_STYLE: Record<GroupKind, { color: string }> = {
  skill: { color: "#f9e2af" },
  github: { color: "#a6e3a1" },
  jira: { color: "#89b4fa" },
  linear: { color: "#b4befe" },
  notion: { color: "#a6adc8" },
};

export const LINK_ICON: Record<LinkKind, string> = {
  github: "\uE717",
  jira: "\uE75C",
  linear: "\uE8FD",
  notion: "\uE848",
};

export const GROUP_ICON: Record<GroupKind, string> = {
  skill: "\uF0EB",
  ...LINK_ICON,
};

export type InvokedSkill = { id: string; name: string };

const STATUS_STYLE: Record<LinkStatus, { glyph: string; color: string }> = {
  merged: { glyph: "✓", color: "#cba6f7" },
  open: { glyph: "●", color: "#a6e3a1" },
  closed: { glyph: "✕", color: "#f38ba8" },
  draft: { glyph: "◌", color: "#7f849c" },
  "not-planned": { glyph: "⊘", color: "#7f849c" },
};

function linkChunks(message: CachedMessage): string[] {
  if (message.type !== "user" && message.type !== "assistant") return [];
  const chunks: string[] = [];
  if (message.text) chunks.push(message.text);
  for (const part of message.content ?? []) {
    if (part.type === "text" && part.text) chunks.push(part.text);
  }
  return chunks;
}

function linkKind(url: URL): LinkKind | undefined {
  const host = url.hostname.toLowerCase();
  if (host === "github.com" || host.endsWith(".github.com")) return "github";
  if (
    host === "notion.so" ||
    host.endsWith(".notion.so") ||
    host === "notion.site" ||
    host.endsWith(".notion.site") ||
    host === "notion.com" ||
    host.endsWith(".notion.com")
  ) {
    return "notion";
  }
  if (host === "linear.app" || host.endsWith(".linear.app")) return "linear";
  if (url.pathname.includes("/browse/") && (host.endsWith(".atlassian.net") || host.includes("jira"))) return "jira";
  return undefined;
}

function prettySlug(value: string) {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {}
  return decoded.replace(/-[0-9a-f]{32}$/i, "").replace(/-/g, " ").trim();
}

function decodedPath(url: URL) {
  const path = url.pathname.slice(1);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function linkLabel(kind: LinkKind, url: URL): string {
  const segments = url.pathname.split("/").filter(Boolean);
  if (kind === "github") {
    if (url.hostname.toLowerCase() === "gist.github.com") return `gist ${segments[1]?.slice(0, 7) ?? "link"}`;
    const [owner, repo, area, id] = segments;
    if (!owner || !repo) return decodedPath(url) || url.hostname;
    const base = `${owner}/${repo}`;
    if ((area === "issues" || area === "pull") && id) return `${base}#${id}`;
    if (area === "commit" && id) return `${base}@${id.slice(0, 7)}`;
    if ((area === "blob" || area === "tree") && segments.length > 4) return `${base}/${segments.slice(4).join("/")}`;
    return base;
  }
  if (kind === "jira") {
    const key = url.pathname.match(/\/browse\/([A-Z][A-Z0-9_]*-\d+)/i)?.[1];
    return key?.toUpperCase() ?? (decodedPath(url) || url.hostname);
  }
  if (kind === "linear") {
    const match = url.pathname.match(/\/issue\/([A-Z][A-Z0-9_]*-\d+)(?:\/([^/?#]+))?/i);
    const key = match?.[1];
    if (!match || !key) return decodedPath(url) || url.hostname;
    const slug = match[2] ? prettySlug(match[2]) : "";
    return `${key.toUpperCase()}${slug ? ` ${slug}` : ""}`;
  }
  const last = segments.at(-1);
  return last ? prettySlug(last) || "Untitled page" : "Untitled page";
}

function githubMeta(url: URL): Pick<ExtractedLink, "repo" | "id"> {
  const [owner, repo, area, id] = url.pathname.split("/").filter(Boolean);
  if (!owner || !repo || url.hostname.toLowerCase() === "gist.github.com") return {};
  const reference = `${owner}/${repo}`;
  if ((area === "issues" || area === "pull") && id) return { repo: reference, id: `#${id}` };
  if (area === "commit" && id) return { repo: reference, id: `@${id.slice(0, 7)}` };
  return { repo: reference };
}

/**
 * Every GitHub, Jira, Linear, and Notion URL mentioned in visible user or
 * assistant text, newest first. Tool calls, skill content, summaries, and
 * reasoning are not scanned.
 */
export function extractLinks(messages: readonly CachedMessage[]): Record<LinkKind, ExtractedLink[]> {
  const groups: Record<LinkKind, ExtractedLink[]> = { github: [], jira: [], linear: [], notion: [] };
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message) continue;
    for (const chunk of linkChunks(message)) {
      for (const match of chunk.match(/https?:\/\/[^\s<>"'`]+/gi) ?? []) {
        const raw = match.replace(/[)\].,;:!?*_]+$/, "");
        let url: URL;
        try {
          url = new URL(raw);
        } catch {
          continue;
        }
        const kind = linkKind(url);
        if (!kind) continue;
        const key = `${url.host.toLowerCase()}${url.pathname.replace(/\/$/, "")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        groups[kind].push({
          kind,
          url: url.href,
          label: linkLabel(kind, url),
          ...(kind === "github" ? githubMeta(url) : {}),
        });
      }
    }
  }
  return groups;
}

/**
 * Skills invoked in the session, newest first, from both paths: a `@skill`
 * mention arrives as a skill message or a user attachment, while an agent's own
 * skill tool call arrives as a tool part whose input names the skill.
 */
export function extractSkills(messages: readonly CachedMessage[]): InvokedSkill[] {
  const skills: InvokedSkill[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined, name: string | undefined) => {
    const key = id?.trim() || name?.trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    skills.push({ id: key, name: name?.trim() || key });
  };
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message) continue;
    if (message.type === "skill") {
      add(message.skill, message.name);
      continue;
    }
    if (message.type === "user") {
      for (const skill of message.skills ?? []) add(skill.id, skill.name);
      continue;
    }
    const parts = message.content ?? [];
    for (let part = parts.length - 1; part >= 0; part--) {
      const value = parts[part];
      if (!value || value.type !== "tool" || value.name !== "skill") continue;
      const input = value.state?.input;
      if (input === null || typeof input !== "object") continue;
      const id = "id" in input && typeof input.id === "string" ? input.id : undefined;
      const name = "name" in input && typeof input.name === "string" ? input.name : undefined;
      add(id ?? name, name);
    }
  }
  return skills;
}

export function visibleLinks<T>(links: readonly T[], expanded: boolean): readonly T[] {
  return expanded ? links : links.slice(0, MAX_ROWS_PER_GROUP);
}

/** Split the live GitHub title from the id so the row can use two tones. */
export function linkRowParts(
  link: ExtractedLink,
  info: GithubInfo | undefined,
  multipleRepos: boolean,
): { id?: string; title?: string; label?: string } {
  if (link.kind !== "github" || !info?.title || !link.id) return { label: link.label };
  const prefix = multipleRepos && link.repo ? `${link.repo}${link.id}` : link.id;
  return { id: prefix, title: info.title };
}

function gh(args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("gh", args, { timeout: 4_000, maxBuffer: 1_024 * 1_024 }, (error, stdout) => {
      resolve(error ? undefined : stdout);
    });
  });
}

async function fetchGithubInfo(url: string): Promise<GithubInfo | undefined> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return undefined;
  }
  const match = target.pathname.match(/^\/[^/]+\/[^/]+\/(pull|issues)\/\d+(?:[/?#]|$)/);
  if (!match) return undefined;
  const kind = match[1];
  const stdout = kind === "pull"
    ? await gh(["pr", "view", url, "--json", "state,mergedAt,isDraft,title"])
    : await gh(["issue", "view", url, "--json", "state,stateReason,title"]);
  if (!stdout) return undefined;
  try {
    const data = JSON.parse(stdout) as {
      state?: string;
      stateReason?: string | null;
      mergedAt?: string | null;
      isDraft?: boolean;
      title?: string;
    };
    const title = data.title?.trim() || undefined;
    const state = data.state?.toUpperCase();
    if (kind === "pull") {
      if (data.mergedAt || state === "MERGED") return { status: "merged", title };
      if (data.isDraft) return { status: "draft", title };
      if (state === "OPEN") return { status: "open", title };
      if (state === "CLOSED") return { status: "closed", title };
    } else {
      if (state === "OPEN") return { status: "open", title };
      if (state === "MERGED") return { status: "merged", title };
      if (state === "CLOSED") {
        return { status: data.stateReason === "NOT_PLANNED" ? "not-planned" : "merged", title };
      }
    }
    return { title };
  } catch {}
  return undefined;
}

const githubInfos = new Map<string, Promise<GithubInfo | undefined>>();

function githubInfo(url: string) {
  const cached = githubInfos.get(url);
  if (cached) return cached;
  const pending = fetchGithubInfo(url).catch(() => undefined);
  githubInfos.set(url, pending);
  return pending;
}

/** Skills resolve to files on disk, URLs, or internal `skill://` registry URIs. */
function openablePath(path: string | undefined) {
  return path !== undefined && /^(?:\/|~\/|[A-Za-z]:[\\/]|file:|https?:)/.test(path);
}

function openTarget(target: string) {
  const [command, args] = process.platform === "darwin"
    ? ["open", [target]]
    : process.platform === "win32"
      ? ["cmd", ["/c", "start", "", target]]
      : ["xdg-open", [target]];
  try {
    spawn(command, args, { detached: true, stdio: "ignore" }).unref();
  } catch {}
}

function Links(props: { context: Plugin.Context; sessionID: string }) {
  const messages = createMemo(() => {
    const cached = props.context.data.session.message.list(props.sessionID) as unknown as CachedMessage[];
    return cached.slice().sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0));
  });
  const groups = createMemo(() => extractLinks(messages()));
  const skills = createMemo(() => extractSkills(messages()));
  const skillFiles = createMemo<Record<string, string>>(() => {
    const entries = props.context.data.location.skill.list(props.context.location) ?? [];
    return Object.fromEntries(entries.map((skill) => [skill.id, skill.path]));
  });
  const services = createMemo<GroupKind[]>(() => {
    const available: GroupKind[] = LINK_KINDS.filter((kind) => groups()[kind].length > 0);
    if (skills().length > 0) available.unshift("skill");
    return available;
  });
  const [active, setActive] = createSignal<GroupKind>("github");
  const current = createMemo<GroupKind | undefined>(() => {
    const available = services();
    return available.includes(active()) ? active() : available[0];
  });
  const [expanded, setExpanded] = createSignal<ReadonlySet<GroupKind>>(new Set());
  const [infos, setInfos] = createSignal<Record<string, GithubInfo>>({});
  const [hovered, setHovered] = createSignal<string>();
  const statusEnabled = props.context.options?.githubStatus !== false;
  const multipleRepos = createMemo(() => {
    const repos = new Set(groups().github.map((link) => link.repo).filter(Boolean));
    return repos.size > 1;
  });
  const currentKind = () => current() ?? "github";
  const countOf = (kind: GroupKind) => kind === "skill" ? skills().length : groups()[kind].length;
  const currentLinks = () => {
    const kind = current();
    return kind && kind !== "skill" ? groups()[kind] : [];
  };
  const moreKey = () => `more:${currentKind()}`;

  createEffect(() => {
    if (!statusEnabled || current() !== "github") return;
    const urls = visibleLinks(groups().github, expanded().has("github")).map((link) => link.url);
    let cancelled = false;
    void Promise.all(urls.map(async (url) => [url, await githubInfo(url)] as const)).then((entries) => {
      if (cancelled) return;
      setInfos((existing) => {
        const next = { ...existing };
        for (const [url, info] of entries) if (info) next[url] = info;
        return next;
      });
    });
    onCleanup(() => { cancelled = true; });
  });

  const toggle = (kind: GroupKind) => {
    setExpanded((existing) => {
      const next = new Set(existing);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  return (
    <Show when={services().length > 0}>
      <box width="100%" paddingRight={1} paddingBottom={1}>
        <box flexDirection="row" flexWrap="wrap">
          <For each={services()}>
            {(kind) => {
              const selected = () => current() === kind;
              const highlighted = () => selected() || hovered() === kind;
              return (
                <box
                  marginRight={1}
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={selected() ? GROUP_STYLE[kind].color : props.context.theme.background.raised.base}
                  onMouseOver={() => setHovered(kind)}
                  onMouseOut={() => setHovered((value) => value === kind ? undefined : value)}
                  onMouseUp={(event) => {
                    if (event.button === 0) setActive(kind);
                  }}
                >
                  <text
                    fg={selected() ? "#1e1e2e" : highlighted() ? GROUP_STYLE[kind].color : props.context.theme.text.muted}
                    attributes={TextAttributes.BOLD}
                  >
                    {GROUP_ICON[kind]} {countOf(kind)}
                  </text>
                </box>
              );
            }}
          </For>
        </box>
        <Show when={current()}>
          <box paddingLeft={1}>
            <Show when={current() === "skill"}>
              <For each={visibleLinks(skills(), expanded().has("skill"))}>
                {(skill) => {
                  const key = () => `skill:${skill.id}`;
                  const file = () => {
                    const path = skillFiles()[skill.id];
                    return openablePath(path) ? path : undefined;
                  };
                  return (
                    <box
                      flexDirection="row"
                      width="100%"
                      backgroundColor={hovered() === key() ? props.context.theme.background.raised.base : undefined}
                    >
                      <text flexShrink={0} fg={props.context.theme.text.muted}>{file() ? "›" : "·"} </text>
                      <text
                        flexGrow={1}
                        flexShrink={1}
                        minWidth={0}
                        wrapMode="none"
                        truncate
                        fg={props.context.theme.text.base}
                        attributes={hovered() === key() && file() ? TextAttributes.UNDERLINE : undefined}
                        onMouseOver={() => setHovered(key())}
                        onMouseOut={() => setHovered((value) => value === key() ? undefined : value)}
                        onMouseUp={(event) => {
                          if (event.button !== 0) return;
                          setHovered(undefined);
                          const path = file();
                          if (path) openTarget(path);
                        }}
                      >
                        {skill.name}
                      </text>
                    </box>
                  );
                }}
              </For>
            </Show>
            <Show when={current() !== "skill"}>
              <For each={visibleLinks(currentLinks(), expanded().has(currentKind()))}>
                {(link: ExtractedLink) => {
                  const info = () => link.kind === "github" ? infos()[link.url] : undefined;
                  const parts = () => linkRowParts(link, info(), multipleRepos());
                  const visual = () => {
                    const status = info()?.status;
                    return status ? STATUS_STYLE[status] : { glyph: "›", color: props.context.theme.text.muted };
                  };
                  return (
                    <box
                      flexDirection="row"
                      width="100%"
                      backgroundColor={hovered() === link.url ? props.context.theme.background.raised.base : undefined}
                    >
                      <text flexShrink={0} fg={visual().color}>{visual().glyph} </text>
                      <Show
                        when={parts().title}
                        fallback={
                          <text
                            flexGrow={1}
                            flexShrink={1}
                            minWidth={0}
                            wrapMode="none"
                            truncate
                            fg={props.context.theme.text.base}
                            attributes={hovered() === link.url ? TextAttributes.UNDERLINE : undefined}
                            onMouseOver={() => setHovered(link.url)}
                            onMouseOut={() => setHovered((value) => value === link.url ? undefined : value)}
                            onMouseUp={(event) => {
                              if (event.button !== 0) return;
                              setHovered(undefined);
                              openTarget(link.url);
                            }}
                          >
                            {parts().label}
                          </text>
                        }
                      >
                        <text
                          flexShrink={0}
                          fg={GROUP_STYLE.github.color}
                          attributes={hovered() === link.url ? TextAttributes.UNDERLINE : undefined}
                          onMouseOver={() => setHovered(link.url)}
                          onMouseOut={() => setHovered((value) => value === link.url ? undefined : value)}
                          onMouseUp={(event) => {
                            if (event.button !== 0) return;
                            setHovered(undefined);
                            openTarget(link.url);
                          }}
                        >
                          {parts().id}{" "}
                        </text>
                        <text
                          flexGrow={1}
                          flexShrink={1}
                          minWidth={0}
                          wrapMode="none"
                          truncate
                          fg={props.context.theme.text.base}
                        >
                          {parts().title}
                        </text>
                      </Show>
                    </box>
                  );
                }}
              </For>
            </Show>
            <Show when={countOf(currentKind()) > MAX_ROWS_PER_GROUP}>
              <box
                flexDirection="row"
                width="100%"
                backgroundColor={hovered() === moreKey() ? props.context.theme.background.raised.base : undefined}
                onMouseOver={() => setHovered(moreKey())}
                onMouseOut={() => setHovered((value) => value === moreKey() ? undefined : value)}
                onMouseUp={(event) => {
                  if (event.button === 0) toggle(currentKind());
                }}
              >
                <text flexShrink={0} fg={props.context.theme.text.muted}>{expanded().has(currentKind()) ? "▴" : "▸"} </text>
                <text fg={hovered() === moreKey() ? props.context.theme.text.base : props.context.theme.text.muted}>
                  {expanded().has(currentKind()) ? "less" : `${countOf(currentKind()) - MAX_ROWS_PER_GROUP} more`}
                </text>
              </box>
            </Show>
          </box>
        </Show>
      </box>
    </Show>
  );
}

export default {
  id: "npv12.links",
  setup(context: Plugin.Context) {
    const dispose = context.ui.slot({
      append: "sidebar.content",
      render: (props) => <Links context={context} sessionID={props.sessionID} />,
    });
    return () => dispose();
  },
} satisfies Plugin.Definition;
