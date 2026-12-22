# @npv12/opencode-all

Every [@npv12 OpenCode plugin](https://github.com/npv12/opencode-plugins) in one install.

```jsonc
// opencode.jsonc
{
  "plugins": ["@npv12/opencode-all"],
}
```

That one entry loads the server and terminal parts. Remove the separate entries for these plugins from
`opencode.json(c)` and `cli.json`, or they load twice.

## Choosing and configuring plugins

All are on by default. Use a plugin's name to turn it off with `false`, or to give it the options from its own README.
OpenCode reads options for the server and the terminal from different files, so where they go depends on the plugin.

Server plugins, in `opencode.json(c)`:

```jsonc
{
  "plugins": [{ "package": "@npv12/opencode-all", "options": { "openrouter-free": false } }],
}
```

| Name                                          | Worth knowing                                                 |
| --------------------------------------------- | ------------------------------------------------------------- |
| [memory-md](../memory-md)                     | Downloads a 1.2 GB search model                               |
| [openrouter-free](../openrouter-free)         | Hides every paid OpenRouter model                             |
| [permission-reviewer](../permission-reviewer) | Can approve shell commands set to `ask` without prompting you |

Terminal plugins, in `cli.json`. Add this entry only if you want to change something; the bundle still loads once:

```json
{
  "plugins": [{ "package": "@npv12/opencode-all", "options": { "recap": false, "ghost": { "automatic": false } } }]
}
```

| Name                                  | Worth knowing                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| [context-sidebar](../context-sidebar) | Add `"-opencode.sidebar.context"` to `plugins` in `cli.json` to hide the built-in one |
| [ghost](../ghost)                     | Sends what you type to a model as you pause                                           |
| [links](../links)                     | Reads pull request status through `gh`                                                |
| [quick-quote](../quick-quote)         |                                                                                       |
| [recap](../recap)                     | Sends the session to a model to summarize it                                          |
| [tps](../tps)                         |                                                                                       |

The `-<id>` entries OpenCode uses to turn plugins off only work for the whole bundle, as `-npv12.all` and
`-npv12.all.tui`.

## License

MIT, except the plugins it installs, which keep their own licenses.
