# @npv12/opencode-openrouter-free

Hides every [OpenRouter](https://openrouter.ai) model that is not free from OpenCode, so a paid one cannot be picked by
accident. It keeps models whose ID ends in `:free` and the `openrouter/free` router.

```jsonc
// opencode.jsonc
{
  "plugins": ["@npv12/opencode-openrouter-free"],
}
```

## License

MIT
