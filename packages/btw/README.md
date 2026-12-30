# @npv12/opencode-btw

Parallel `/btw` side conversation for the OpenCode V2 TUI, modeled after `pi-btw`.

## Features

- Persistent per-session side chat with multi-turn follow-ups that never pollute the main session context.
- `/btw [question]`, `/btw:new [question]`, `/btw:tangent [question]`, and `Alt+/` to open or continue anytime.
- `Side chat` sidebar section with a `>` button to reopen and review previous Q&As on demand.
- `context` mode (sees the main session) and `tangent` mode (standalone, no main context).
- `Send to chat` (`Ctrl+S`) injects the last answer into the main chat when you want it there.

## Replacing built-in `opencode.btw`

Disable the built-in plugin in `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["-opencode.btw"]
}
```
