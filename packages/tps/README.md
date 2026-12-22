# @npv12/opencode-tps

OpenCode V2 TUI plugin showing live TPS (tokens per second) and average TTFT
(time to first token) in the session prompt.

```text
42.5 TPS . 1.2s TTFT
```

## Features

- Live streaming TPS
- Average TTFT across the session
- Updates in real time as tokens stream

## Installation

```bash
opencode plugin add @npv12/opencode-tps
```

Or add to your `cli.json`:

```json
{
  "plugins": ["@npv12/opencode-tps"]
}
```

## Attribution

Adapted from [Tarquinen's oc-tps plugin](https://github.com/Tarquinen/oc-tps).

## Development

See the [repository README](https://github.com/npv12/opencode-plugins#development).

## License

MIT
