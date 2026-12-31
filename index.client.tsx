import type { PluginClientContext } from "@getpaseo/plugin/client";
import { observeAgents } from "./client/agents";
import { addChatControl } from "./client/footer";
import { createAnnotationsPanel } from "./client/panel";
import { createComposerPills } from "./client/pill";
import { createPlacement } from "./client/placement";
import { AnnotationStore } from "./client/store";
import { installWebAnnotations } from "./client/web";

export default function contribute(client: PluginClientContext) {
  const store = new AnnotationStore(client.rpc.bind(client));
  void store.load();
  const placement = createPlacement();
  const Panel = createAnnotationsPanel(store);
  const pills = createComposerPills(client, store, placement, Panel);
  const agents = observeAgents(client, pills);
  const removeChatControl = addChatControl(client, store, agents, placement, Panel);
  const removeWeb = installWebAnnotations(client, store, agents);
  return () => {
    removeWeb();
    removeChatControl();
    agents.dispose();
    pills.dispose();
    placement.dispose();
  };
}
