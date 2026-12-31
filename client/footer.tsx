import type { PluginChatFooterItemProps, PluginClientContext } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import type { AgentDirectory } from "./agents";
import { annotationLabel } from "./format";
import type { AnnotationsPanelProps, Theme } from "./panel";
import { ANNOTATIONS_ICON } from "./pill";
import type { Placement } from "./placement";
import type { AnnotationStore } from "./store";

/**
 * Keeps the open panel in view between the app's header and the message box,
 * with room for at least one annotation. Longer lists scroll.
 */
function maxListHeight(windowHeight: number): number {
  return Math.min(260, Math.max(96, windowHeight - 440));
}

/**
 * The annotations pill for chats without a composer track: those another plugin
 * embeds. It closes the conversation, right above the message box, and opens the
 * same panel in place, since footer items have no popover. An archived agent
 * has no control, as it has no pill: a message would unarchive it. Returns cleanup.
 */
export function addChatControl(
  client: PluginClientContext,
  store: AnnotationStore,
  agents: AgentDirectory,
  placement: Placement,
  Panel: ComponentType<AnnotationsPanelProps>,
): () => void {
  // Older apps have neither footer items nor embedded chats.
  if (!client.addChatFooterItem) return () => {};

  const subscribe = (listener: () => void) => store.subscribe(listener);

  function ChatControl({ agentId, theme }: PluginChatFooterItemProps) {
    const count = useSyncExternalStore(subscribe, () => store.pending(agentId).length);
    const active = useSyncExternalStore(agents.subscribe, () => agents.has(agentId));
    return active && count > 0 ? <Waiting agentId={agentId} theme={theme} count={count} /> : null;
  }

  function Waiting({ agentId, theme, count }: { agentId: string; theme: Theme; count: number }) {
    const ref = useRef<View>(null);
    const [open, setOpen] = useState(false);
    const { height } = useWindowDimensions();
    const styles = useMemo(() => createStyles(theme), [theme]);
    useLayoutEffect(() => placement.addFooter(agentId, ref.current), [agentId]);
    const shown = useSyncExternalStore(placement.subscribe, () => placement.needsControl(ref.current));
    const label = annotationLabel(count);

    // Always mounted, so the chat can be told apart even while its own pill is showing.
    return (
      <View ref={ref}>
        {shown ? (
          <View style={styles.control}>
            {open ? (
              <View style={styles.surface}>
                <Panel
                  agentId={agentId}
                  theme={theme}
                  chat={() => ref.current}
                  maxListHeight={maxListHeight(height)}
                  close={() => setOpen(false)}
                />
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label}
              aria-expanded={open}
              onPress={() => setOpen(!open)}
              style={[styles.pill, open && styles.pillOpen]}
            >
              <Icon name={ANNOTATIONS_ICON} size={14} color={theme.colors.foregroundMuted} />
              <Text style={styles.label}>{label}</Text>
              <Icon name={open ? "ChevronDown" : "ChevronUp"} size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  }

  return client.addChatFooterItem({ id: "annotations", Component: ChatControl });
}

/** Paseo's composer pill and popover surface. */
function createStyles({ colors }: Theme) {
  return {
    control: { marginTop: 12, gap: 8, alignItems: "flex-start" as const },
    surface: {
      alignSelf: "stretch" as const,
      maxWidth: 480,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      overflow: "hidden" as const,
    },
    pill: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      minHeight: 32,
      paddingHorizontal: 12,
      paddingVertical: 4,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
    },
    pillOpen: { backgroundColor: colors.surface2 },
    label: { fontSize: 14, color: colors.foregroundMuted },
  };
}
