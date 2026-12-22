import openrouterFree from "@npv12/opencode-openrouter-free";
import permissionReviewer from "@npv12/opencode-permission-reviewer";
import { Plugin } from "@opencode/plugin";
import { combine } from "./combine";

export default Plugin.define({
  id: "npv12.all",
  setup: combine<Plugin.Context>({
    // Loaded on its own: its native search model may not load everywhere, which must not stop the others.
    "memory-md": { setup: async (context) => (await import("@npv12/opencode-memory-md")).default.setup(context) },
    "openrouter-free": openrouterFree,
    "permission-reviewer": permissionReviewer,
  }),
});
