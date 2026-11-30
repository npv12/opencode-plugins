# @npv12/opencode-quick-quote

Inline quote completion for OpenCode V2, forked from
[vimtor/opencode-plugins](https://github.com/vimtor/opencode-plugins/tree/main/packages/opencode-quick-quote).

This fork adds one thing: quoted paragraphs longer than `maxQuoteChars` are
truncated at a word boundary and end with `...` instead of inserting the whole
paragraph. Everything else follows upstream.

Type `>` at the start of any prompt line to browse paragraphs from the latest
assistant response group. Replies to the same user prompt stay together, including
follow-ups after background notifications, in conversation order. While a new
prompt is unanswered, the last available response group stays quotable.

Type `>search words` to filter, use ↑/↓ to choose, then Enter to insert the
Markdown blockquote. The cursor moves to a blank reply line. Repeat to quote
several paragraphs in one draft.

Escape dismisses the list and leaves your draft intact. Enter with no matches
keeps the search open. List items are individually selectable; code blocks and
tables stay together. Completion is disabled inside fenced code and shell mode.

## Truncation

Quotes are capped at 500 characters by default. When a paragraph is longer, the
quote is cut at the last word that fits, then suffixed with `...`. Search still
runs against the full paragraph, and the dialog preview is truncated too.

Set a different limit with the object form of the plugin entry:

```json
{
  "plugins": [
    {
      "package": "@npv12/opencode-quick-quote",
      "options": { "maxQuoteChars": 800 }
    }
  ]
}
```

`maxQuoteChars` must be a positive number; invalid values fall back to 500.
Code blocks and tables are truncated the same way once they exceed the limit.

## OpenCode Desktop

OpenCode Desktop 2.2.0 or later has no inline list. Run `/quote`, or
**Quote the last reply** from the command palette, to pick a paragraph from the
same response group. Add words after `/quote` to filter, such as `/quote cache`.
The paragraph is attached to your prompt as a quote, and its comment editor
opens so you can reply to it. Truncation applies here too.

## Install

Add the package to your global `~/.config/opencode/opencode.json` to use it in
both the TUI and OpenCode Desktop:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["@npv12/opencode-quick-quote"]
}
```

OpenCode Desktop only loads plugins from the global `opencode.json`. To use the
plugin in the TUI alone, list it in `~/.config/opencode/cli.json` instead. Use
one file or the other, not both.

## Try locally

```sh
bun install
bun run build
```

Add the absolute package directory to `plugins` in `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["/Users/you/.local/share/opencode/plugins-local/opencode-quick-quote"]
}
```

The inline list uses OpenTUI renderables and the focused prompt's edit-buffer
events. It is plugin-owned; OpenCode's native mention dropdown is internal.
The current plugin API exposes no prompt-editor handle, so the plugin locates
the editor through the `prompt.footer` slot's renderable ancestors.

## Development

```sh
bun run typecheck
bun run build
bun run test
```

Package tests use `bun:test`. The test scripts enable Solid's `browser`
condition so UI lifecycle hooks run as they do in the CLI.

## Credits

Upstream code and documentation by [vimtor](https://github.com/vimtor), MIT
licensed. See [LICENSE](./LICENSE).
