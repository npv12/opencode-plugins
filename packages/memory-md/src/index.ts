import { Plugin } from "@opencode/plugin";
import { perform, type Input } from "./actions";
import { DESCRIPTION, instructions } from "./instructions";
import { projectOf } from "./project";
import { Search } from "./search";
import { defaultMemoryDir, Store, TYPES } from "./store";

export default Plugin.define({
  id: "npv12.memory-md",
  setup: async (ctx) => {
    const configured =
      typeof ctx.options?.memoryDir === "string" && ctx.options.memoryDir.trim()
        ? ctx.options.memoryDir.trim()
        : undefined;
    const store = new Store(process.env.OPENCODE_MEMORY_DIR || configured || defaultMemoryDir());
    const search = new Search(store);

    // Serialize updates so parallel tool calls never edit the same file at once.
    let writeQueue: Promise<unknown> = Promise.resolve();
    const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = writeQueue.then(fn, fn);
      writeQueue = next.catch(() => {});
      return next;
    };

    // Session instructions reach every provider. claude-agent ignores `event.system` changes from the "context" hook.
    await ctx.session.hook("prompt", async ({ sessionID }) => {
      try {
        const value = instructions(store, true);
        if (!value) return;
        await ctx.session.instructions.entry.put({ sessionID, key: "memory", value });
      } catch (err) {
        // An error thrown here would stop the prompt from being sent.
        console.error("[memory] Failed to add memory to the session instructions:", (err as Error).message);
      }
    });

    await ctx.tool.transform((tools) => {
      tools.add({
        name: "memory",
        description: DESCRIPTION,
        input: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["search", "read", "update"],
            },
            type: {
              type: "string",
              enum: [...TYPES],
            },
            query: { type: "string", description: "search: words to look for" },
            max_results: { type: "number", description: "search: how many results, 8 by default" },
            period: { type: "string", description: "search: YYYY, YYYY-MM or YYYY-MM-DD" },
            entry: { type: "string", description: "read: timestamp or heading of the part to read" },
            append: { type: "boolean", description: "update: true (default) adds content, false edits" },
            content: { type: "string", description: "append: Markdown to add; the timestamp is added for you" },
            oldString: { type: "string", description: "edit: exact text to replace" },
            newString: { type: "string", description: "edit: replacement; empty removes the text" },
            date: { type: "string", description: "daily: YYYY-MM-DD, today by default" },
            projectName: { type: "string", description: "project: another project's name" },
          },
          required: ["action"],
          additionalProperties: false,
        },
        output: {
          type: "object",
          properties: {
            result: { type: "string" },
          },
          required: ["result"],
          additionalProperties: false,
        },
        execute: async (input, { sessionID }) => {
          const args = input as Input;
          let dir = process.cwd();
          try {
            const session = await ctx.session.get({ sessionID });
            if (session.location?.directory) dir = session.location.directory;
          } catch {
            // Fall back to process.cwd() when session lookup is unavailable.
          }
          const run = () => perform({ store, search, project: projectOf(dir) }, args);
          const result = args.action === "update" ? await serialize(run) : await run();
          return { output: { result }, content: result };
        },
      });
    });
  },
});
