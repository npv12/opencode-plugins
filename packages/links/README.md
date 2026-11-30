# @npv12/opencode-links

A Links section for the OpenCode V2 sidebar. It collects GitHub, Jira, Linear, and
Notion links mentioned anywhere in the current session and shows them newest
first, grouped by service.

```jsonc
{
  "plugins": ["@npv12/opencode-links"]
}
```

Links are read only from visible message text. Tool calls, summaries, and
reasoning are ignored. URLs are deduplicated without query strings or trailing
slashes.

Services appear as segmented icon tabs above the list, and only services with
links are shown. Tabs use Nerd Font service glyphs: GitHub, Jira, Linear, and
Notion. Linear has no brand glyph, so it uses a chart icon. The selected
tab is bold and underlined. Click a tab to switch; each tab shows its link
count.

Each tab shows five rows. Click `▸ N more` to expand and `▴ less` to collapse.
Click a row to open it in the default browser.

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
