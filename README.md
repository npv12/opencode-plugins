# opencode-plugins

[OpenCode](https://opencode.ai) V2 plugins, published to npm as `@npv12/opencode-<name>`.

To get all of them with one entry, use [@npv12/opencode-all](packages/all).

| Plugin                                              | What it does                                                   |
| --------------------------------------------------- | -------------------------------------------------------------- |
| [context-sidebar](packages/context-sidebar)         | Context window usage in the sidebar                            |
| [ghost](packages/ghost)                             | Ghost text completion in the prompt                            |
| [links](packages/links)                             | Links and skills from the session in the sidebar               |
| [memory-md](packages/memory-md)                     | Persistent memory in Markdown files                            |
| [openrouter-free](packages/openrouter-free)         | Hides OpenRouter models that are not free                      |
| [permission-reviewer](packages/permission-reviewer) | Reviews shell permission prompts and asks only when it matters |
| [quick-quote](packages/quick-quote)                 | Quote a paragraph of the last reply                            |
| [recap](packages/recap)                             | Session recaps in the sidebar                                  |
| [tps](packages/tps)                                 | Live tokens per second and time to first token                 |

## Development

[mise](https://mise.jdx.dev) installs the right Bun and Node versions.

```sh
bun install
bun run check                          # formatting, types, build and tests for every plugin
cd packages/tps && bun run build       # one plugin
```

Every plugin has the same shape, which `test/packages.test.ts` enforces:

- `src/index.ts` (server), `src/tui.ts(x)` (terminal) and `src/gui.ts` (desktop) are the entry points. The shared
  `scripts/build.ts` bundles whichever exist into `dist/`.
- Shared dependency versions live in the `catalog` of the root `package.json`. Development dependencies, TypeScript and
  Prettier settings live only in the root.

To try local changes, build the plugin and put its absolute folder path in `plugins` instead of the package name.

## Publishing

Run the [Publish to npm](https://github.com/npv12/opencode-plugins/actions/workflows/publish.yml) workflow, or:

```sh
gh workflow run publish.yml                       # every plugin with an update
gh workflow run publish.yml -f dry_run=true       # only show what would be published
gh workflow run publish.yml -f plugins="tps links"  # only these
```

A plugin has an update when a commit since its version on npm touches its folder with one of these types. The highest one
sets the version, so there is no version to bump by hand.

| Commit type                                 | Bump                     |
| ------------------------------------------- | ------------------------ |
| `feat!:`, or `BREAKING CHANGE:` in the body | major (minor before 1.0) |
| `feat:`                                     | minor                    |
| `fix:`, `perf:`, `refactor:`, `revert:`     | patch                    |
| anything else, such as `docs:` or `chore:`  | none                     |

The `all` bundle also gets a patch release whenever one of its plugins has a new version.

Changes outside `packages/`, such as a shared dependency bump, do not count. Name the plugins to publish those.

### Adding a plugin

Add it to `packages/all` too: its dependencies and `src/index.ts` or `src/tui.ts`.

npm only accepts the workflow for packages that already exist, so the first version is published by hand:

```sh
npm login
bun run release <folder>
npx npm@latest trust github @npv12/opencode-<folder> --repo npv12/opencode-plugins --file publish.yml --allow-publish
```

A package that was published from another repository needs its old trusted publisher removed first: find its ID with
`npx npm@latest trust list <package>` and pass it to `npx npm@latest trust revoke <package> --id=<id>`.

## History

These plugins used to live in one repository each. Their commits were moved here with their authors, dates and messages,
and their release tags became `<plugin>@<version>`.
