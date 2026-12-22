# @npv12/opencode-permission-reviewer

Reviews the shell commands your OpenCode permission rules leave at `ask`. A decision model (Jev by default) answers a
fixed set of questions about each command; safe ones run without a prompt, and the rest ask you with a plain-English
reason shown above the prompt. Nothing is ever denied by the plugin, and your configured `deny` rules still apply.

A command asks when any check is true:

| Check                                                                                                     | Asks even if you asked for it             |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Changes a system other than this machine (git push, PRs, deploys, cloud, remote DBs, ssh)                 | yes, except a routine push or PR (below)  |
| Deletes or discards data outside the temp folders, or deletes at a path that cannot be worked out         | yes                                       |
| Runs a temp-folder script whose contents the reviewer cannot see                                          | yes                                       |
| Critical risk                                                                                             | yes                                       |
| High risk                                                                                                 | no, your recent messages can authorize it |
| Secrets, system or security settings, the agent's own config, git remotes, network scans, obfuscated code | no, your recent messages can authorize it |

Moving or renaming files and removing empty folders with `rmdir` do not count as deletes.

**Routine pushes and PRs.** A plain `git push` of a branch, `gh pr create` or `gh pr edit` runs without a prompt when
your latest message explicitly asks for it. Force pushes, tags, remote deletes, pushes to `main`, release and similar
branches, merges, and pushes whose target is unclear always ask. This is checked in code
(`commands.ts`), not by the model, and the rest of the command line must be something the check knows to be harmless:
`git commit` and `cat` are, a build script, `sudo` or a git alias is not, so those ask.

**What the reviewer sees.** The original command line, not the split pieces OpenCode matches rules against. Plain
variable assignments and `cd` are followed by reading the text; nothing is run to find a value, so `T=$(some command)`
stays unknown (a bare `mktemp` counts as temp). Commands over 20,000 characters ask.

**Temp scripts.** A script run from a system temp folder is read (up to 8 KB each, 3 per command; symlinks out of temp
and binaries are never read) so the other checks judge what it does. One that is cut off, missing or named through an
unknown variable stays unseen and asks.

If the reviewer fails or times out, the command asks.

**Turning it off.** Starting OpenCode with `OPENCODE_AUTO_ALLOW=1` allows every `ask`, for every tool, without review.
It is meant for throwaway sandboxes.

## Options

Set them on the plugin entry in `opencode.json(c)`. Every option is optional; a value of the wrong type or out of range
falls back to the default. The checks above are not configurable: every one is enforced unless
`OPENCODE_AUTO_ALLOW` is set.

```jsonc
{
  "plugins": [
    {
      "package": "@npv12/opencode-permission-reviewer",
      "options": {
        "policy": "adb devices count as this machine. A project's own tmp/ or temp/ folder is scratch space.",
      },
    },
  ],
}
```

| Option          | Default                        | Meaning                                                                                                                                                                                                      |
| --------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `policy`        | none                           | Your environment in plain English, such as devices or hosts that count as this machine and folders that are scratch space. Sent to the reviewer as trusted context, so a careless policy loosens the review. |
| `decisionModel` | `"opencode-go/jev-1.16"`       | Decision model, as `provider/model`                                                                                                                                                                          |
| `summaryModel`  | `"opencode-go/hy4-flash#none"` | Writes the reason, as `provider/model#variant`; `false` shows only the fixed reasons                                                                                                                         |
| `threshold`     | `0.5`                          | Probability, between 0 and 1, at or above which a check counts as true. Higher asks less.                                                                                                                    |

Out of the box, only localhost, `127.0.0.1` and local docker containers count as this machine, and only the system
temp folders count as scratch space.

The plugin only sees commands OpenCode would ask about, and OpenCode allows everything by default. Set `shell *` to `ask`
in `permissions` for it to have something to review.

## Audit log

Every decision is stored in the plugin's storage (the `kv` table of `opencode.db`, keys `plugin:<id>:decisions/*`),
with the commands, whether the original command line was found (`full`), verdict, reasons, model answers and, for asks, the message shown.

Licensing of the adapted Codex guardian text is in `NOTICE`.
