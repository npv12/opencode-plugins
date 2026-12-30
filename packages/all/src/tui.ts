import btw from "@npv12/opencode-btw/tui";
import contextSidebar from "@npv12/opencode-context-sidebar/tui";
import ghost from "@npv12/opencode-ghost/tui";
import links from "@npv12/opencode-links/tui";
import permissionReviewer from "@npv12/opencode-permission-reviewer/tui";
import quickQuote from "@npv12/opencode-quick-quote/tui";
import recap from "@npv12/opencode-recap/tui";
import tps from "@npv12/opencode-tps/tui";
import { Plugin } from "@opencode/plugin/tui";
import { combine } from "./combine";

export default Plugin.define({
  id: "npv12.all.tui",
  setup: combine<Plugin.Context>({
    btw,
    "context-sidebar": contextSidebar,
    recap,
    links,
    "quick-quote": quickQuote,
    ghost,
    tps,
    "permission-reviewer": permissionReviewer,
  }),
});
