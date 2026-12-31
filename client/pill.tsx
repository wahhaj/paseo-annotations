import type {
  PluginButtonContentProps,
  PluginButtonIconProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useLayoutEffect, useRef, type ComponentType } from "react";
import { View } from "react-native";
import type { AgentObserver } from "./agents";
import { annotationLabel } from "./format";
import type { AnnotationsPanelProps } from "./panel";
import type { Placement } from "./placement";
import type { AnnotationStore } from "./store";

export const ANNOTATIONS_ICON = "MessageSquareQuote";

/** The title is what screen readers say, so it carries the count as well. */
function countText(count: number): { title: string; label: string } {
  const label = annotationLabel(count);
  return { title: label, label };
}

export interface ComposerPills extends AgentObserver {
  dispose(): void;
}

/**
 * One "N annotations" pill per agent in the composer track, shown while that
 * agent has annotations waiting for its next message. It opens the panel in a
 * popover. Chats without a track get the control in `footer.tsx`.
 */
export function createComposerPills(
  client: PluginClientContext,
  store: AnnotationStore,
  placement: Placement,
  Panel: ComponentType<AnnotationsPanelProps>,
): ComposerPills {
  const pills = new Map<string, { registration: PluginButtonRegistration; workspaceId: string; count: number }>();
  let disposed = false;

  const remove = (agentId: string) => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };

  const unsubscribe = store.subscribe(() => {
    for (const [agentId, pill] of pills) {
      const count = store.pending(agentId).length;
      if (count === pill.count) continue;
      pill.count = count;
      pill.registration.update({ ...countText(count), visible: count > 0 });
    }
  });

  function Content({ theme, close, ...context }: PluginButtonContentProps) {
    if (context.context !== "agent") return null;
    const { agentId } = context;
    return (
      <Panel
        agentId={agentId}
        theme={theme}
        chat={() => placement.pills(agentId)[0]}
        close={close}
        onReveal={close}
      />
    );
  }

  /** Mounted exactly where the pill is on screen, so it also reports which chats have one. */
  function PillIcon({ size, color, ...context }: PluginButtonIconProps) {
    const ref = useRef<View>(null);
    const agentId = context.context === "agent" ? context.agentId : null;
    // A layout effect, because the web app freezes hidden tabs: that ends layout effects, not others.
    useLayoutEffect(() => (agentId ? placement.addPill(agentId, ref.current) : undefined), [agentId]);
    return (
      <View ref={ref} onLayout={placement.changed}>
        <Icon name={ANNOTATIONS_ICON} size={size} color={color} />
      </View>
    );
  }

  return {
    upsert(agent) {
      if (disposed) return;
      const existing = pills.get(agent.id);
      if (existing?.workspaceId === agent.workspaceId) return;
      existing?.registration.remove();
      const count = store.pending(agent.id).length;
      const registration = client.addComposerPill({
        id: "annotations",
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        button: {
          ...countText(count),
          icon: PillIcon,
          visible: count > 0,
          behavior: { kind: "popover", Content },
        },
      });
      pills.set(agent.id, { registration, workspaceId: agent.workspaceId, count });
    },
    remove,
    dispose() {
      disposed = true;
      unsubscribe();
      for (const agentId of [...pills.keys()]) remove(agentId);
    },
  };
}
