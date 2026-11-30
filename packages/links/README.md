# @npv12/opencode-links

A Links section for the OpenCode V2 sidebar. It collects GitHub, Jira, Linear, and
Notion links mentioned anywhere in the current session, plus every skill the
session has invoked, and shows them newest first, grouped by service.

```jsonc
{
  "plugins": ["@npv12/opencode-links"]
}
```

Links are read only from visible user and assistant message text. Tool calls,
skill content, summaries, and reasoning are ignored. URLs are deduplicated
without query strings or trailing slashes.

Services appear as segmented icon tabs above the list, and only services with
entries are shown. Tabs use Nerd Font glyphs: GitHub, Jira, Linear, Notion, and a
lightbulb for skills. Linear has no brand glyph, so it uses a chart icon. The
selected tab has a colored background. Click a tab to switch; each tab shows its
entry count.

Skills come from both invocation paths: `@skill` mentions and the agent's own
skill calls. Click a skill with a filesystem path or URL to open it in the
default application; internal registry skills are listed without a link.

Each tab shows five rows. Click `▸ N more` to expand and `▴ less` to collapse.
Click a link row to open it in the default browser.

GitHub pull requests and issues get a leading status glyph from the
authenticated `gh` CLI: `●` open, `✓` merged or completed, `✕` closed unmerged,
`◌` draft, and `⊘` closed as not planned. Titles come from the same call, so
rows read `#4821 Fix sidebar overflow`; the repo is repeated only when links
from more than one repo are present. Unknown states, files, commits, and the
other services use `›`. Set `githubStatus: false` in the plugin options to skip
the `gh` calls.

```json
{
  "plugins": [
    {
      "package": "@npv12/opencode-links",
      "options": { "githubStatus": false }
    }
  ]
}
```

## Development

```sh
bun install
bun run check
bun run build
```

The TUI entry is deliberately a single file: OpenCode's hot reloader only
cache-busts the entry, so splitting the extractor into a module would load a
stale copy after edits.
