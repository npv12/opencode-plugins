# @npv12/opencode-links

A Links section for the OpenCode V2 sidebar. It collects GitHub, Jira, Linear, and
Notion links mentioned anywhere in the current session, plus every skill the
session has invoked, and shows them newest first, grouped by service.

```jsonc
{
  "plugins": ["@npv12/opencode-links"],
}
```

Links are read only from visible user and assistant message text. Tool calls,
skill content, summaries, and reasoning are ignored. URLs are deduplicated
without query strings, anchors, or trailing slashes. GitHub PR and issue
subpages, including `/changes` and `/files`, share one canonical entry.
GitHub code pointers, commits, gists, and repository links are skipped.

Services appear as segmented icon tabs above the list, and only services with
entries are shown. Tabs use Nerd Font glyphs: GitHub, Jira, Linear, Notion, and a
lightbulb for skills. Linear has no brand glyph, so it uses diagonal stripes like its logo. The
selected tab has a colored background. Click a tab to switch; each tab shows its
entry count. Skills appear last, after the link services.

Skills come from both invocation paths: `@skill` mentions and the agent's own
skill calls. Click a skill with a filesystem path or URL to open it in the
default application; internal registry skills are listed without a link.

Each tab shows five rows. Click `▸ N more` to expand and `▴ less` to collapse.
Click a link row to open it in the default browser.
Jira, Linear, and GitHub issue rows have an `×` control to hide that ticket for
the current session. Dismissals are kept only in memory, survive plugin
reloads, and are cleared when the TUI exits. The same ticket can appear in
another session.

GitHub pull requests and issues get a leading status glyph from the
authenticated `gh` CLI: `●` open, `✓` merged or completed, `✕` closed unmerged,
`◌` draft, and `⊘` closed as not planned. Titles come from the same call, so
rows read `#4821 Fix sidebar overflow` for the session repository's `origin`.
Other matching remotes use `remote #4821`, and unrelated repositories use
`org/repo #4821`. This also applies when titles or statuses are unavailable.
Remote matching uses the local Git checkout at the session directory; if it
cannot be read, the full repository name is shown.
GitHub Actions links use an orange `▶` and orange text to distinguish them
from PRs and issues. Unknown states and the other services use `›`.
Set `githubStatus: false` in the plugin options to skip the `gh` calls.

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

See the [repository README](https://github.com/npv12/opencode-plugins#development).

The TUI entry is deliberately a single file: OpenCode's hot reloader only
cache-busts the entry, so splitting the extractor into a module would load a
stale copy after edits.
