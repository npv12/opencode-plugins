import memoryMd from "@npv12/opencode-memory-md";
import openrouterFree from "@npv12/opencode-openrouter-free";
import permissionReviewer from "@npv12/opencode-permission-reviewer";
import { Plugin } from "@opencode/plugin";
import { combine } from "./combine";

export default Plugin.define({
  id: "npv12.all",
  setup: combine<Plugin.Context>({
    "memory-md": memoryMd,
    "openrouter-free": openrouterFree,
    "permission-reviewer": permissionReviewer,
  }),
});
