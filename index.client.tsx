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
  const gone = new Set<string>();
  const agents = observeAgents(client, {
    upsert(agent) {
      // While it was archived, the daemon may have put its queued annotations back.
      if (gone.delete(agent.id)) void store.load();
      pills.upsert(agent);
    },
    remove(agentId) {
      gone.add(agentId);
      pills.remove(agentId);
    },
  });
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
