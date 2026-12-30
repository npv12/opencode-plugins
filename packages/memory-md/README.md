# @npv12/opencode-memory-md

Markdown memory plugin for OpenCode with zero-dependency in-memory SQLite FTS5 search, outline/entry reading for long files, and automatic per-change Git commits.

## Installation

Add to `~/.config/opencode/opencode.jsonc`:

```json
{
  "plugins": ["@npv12/opencode-memory-md"]
}
```

Or enable it via `@npv12/opencode-all`.

## Tool: `memory`

| Action   | Does                                                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search` | Finds entries in daily logs and project files by words (`bm25` + 1.5× recency boost), optionally scoped to `period` (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`) |
| `read`   | Reads a file; long files return an outline and accept `entry` (timestamp or heading) to read one part                                                    |
| `update` | Appends timestamped `content` (default), or with `append: false` replaces exact `oldString` with `newString`                                             |

`type` selects which file: `daily`, `project`, `user`, or `memory`. `IDENTITY.md` is read-only.

## Files

Stored in `~/.config/opencode/memory` on macOS/Linux (`%APPDATA%/opencode/memory` on Windows), or override with `OPENCODE_MEMORY_DIR` / plugin option `memoryDir`:

| File                  | Holds                                                                        | In every session     |
| --------------------- | ---------------------------------------------------------------------------- | -------------------- |
| `MEMORY.md`           | Broad, long-lived principles                                                 | Yes                  |
| `USER.md`             | Who the user is and what they prefer                                         | Yes                  |
| `IDENTITY.md`         | Who the agent is                                                             | Yes                  |
| `project/<name>.md`   | Lasting knowledge about one project (resolved from Git repo root / worktree) | No, searched or read |
| `daily/YYYY-MM-DD.md` | Log of work done                                                             | No, searched or read |

Entries start with `<!-- YYYY-MM-DD HH:MM:SS -->`. Every change commits only the modified file to Git.

## Search

Uses Bun's built-in SQLite FTS5 (`unicode61` tokenizer, `bm25` ranking) with a recency boost up to 1.5×. The index is built lazily in memory and tracks file `mtime:size` changes — nothing is written to disk and no embedding model is downloaded or loaded.
