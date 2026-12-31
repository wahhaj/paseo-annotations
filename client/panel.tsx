import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/react-native";
import { useMemo, useState, useSyncExternalStore, type ComponentType } from "react";
import { Platform, Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import type { Annotation } from "../shared/annotations";
import { sendMessage, type Unconfirmed } from "./actions";
import { excerpt, formatAnnotations } from "./format";
import type { AnnotationStore } from "./store";
import { defaultSendBehavior, editAnnotationInChat } from "./web";
import { BADGE_COLOR } from "./web/theme";

export type Theme = PluginSurfaceProps["theme"];

export interface AnnotationsPanelProps {
  agentId: string;
  theme: Theme;
  /** An element of the chat the panel was opened from, where a pressed annotation is shown. */
  chat: () => unknown;
  /** Caps the list where nothing around the panel does. A popover bounds it already. */
  maxListHeight?: number;
  /** The annotations were sent or cleared. */
  close: () => void;
  /** An annotation's card opened in the chat, which a popover would cover. */
  onReveal?: () => void;
}

/** What each annotation shows before it is cut off; pressing it opens the whole of it. */
const COMMENT_LINES = 4;
const QUOTE_LINES = 2;
const QUOTE_LIMIT = 240;
const UNRECORDED = "The annotations were sent, but that could not be saved. Clear them if they still show as waiting.";

/** The agent's waiting annotations, the same in the pill's popover and in an embedded chat. */
export function createAnnotationsPanel(store: AnnotationStore): ComponentType<AnnotationsPanelProps> {
  const subscribe = (listener: () => void) => store.subscribe(listener);
  const unconfirmed: Unconfirmed = new Map();

  return function AnnotationsPanel({ agentId, theme, chat, maxListHeight, close, onReveal }: AnnotationsPanelProps) {
    const pending = usePending(store, agentId);
    const paseo = usePaseo();
    const toast = useToast();
    const [sending, setSending] = useState(false);
    const [editing, setEditing] = useState<string | null>(null);
    const styles = useMemo(() => createStyles(theme), [theme]);

    const report = (fallback: string) => (error: unknown) =>
      toast.error(error instanceof Error ? error.message : fallback);

    const sendNow = async () => {
      const annotations = store.sendable(agentId);
      if (annotations.length === 0) {
        // Otherwise another panel of this agent is sending them.
        if (store.hasUnrecorded(agentId)) toast.error(UNRECORDED);
        return;
      }
      const ids = annotations.map((annotation) => annotation.id);
      const release = store.hold(ids);
      setSending(true);
      try {
        const text = formatAnnotations(annotations);
        const message = { key: JSON.stringify([ids, text]), text };
        const { queuedAs } = await sendMessage(paseo, agentId, message, defaultSendBehavior(), unconfirmed).catch(
          (error: unknown) => {
            release();
            throw error;
          },
        );
        await store.markSent(agentId, ids, queuedAs).catch(() => {
          throw new Error(UNRECORDED);
        });
        if (queuedAs) toast.show("Queued, sends when the current turn ends");
        close();
      } catch (error) {
        report("Could not send the annotations")(error);
      } finally {
        setSending(false);
      }
    };

    const busy = sending || pending.length === 0;
    return (
      <View style={styles.panel}>
        <ScrollView
          // An embedded chat puts the list inside its own scrolling conversation, which on Android takes the drag otherwise.
          nestedScrollEnabled
          style={[styles.list, maxListHeight === undefined ? null : { maxHeight: maxListHeight }]}
          contentContainerStyle={styles.listContent}
        >
          {pending.map((annotation, index) =>
            editing === annotation.id ? (
              <EditRow
                key={annotation.id}
                annotation={annotation}
                theme={theme}
                onDone={(comment) => {
                  setEditing(null);
                  store.setComment(annotation, comment).catch(report("Could not save"));
                }}
              />
            ) : (
              <AnnotationRow
                key={annotation.id}
                annotation={annotation}
                number={index + 1}
                theme={theme}
                onPress={() => {
                  // On the web the card opens at the passage; elsewhere, or when the
                  // passage is not on screen, the comment is edited here.
                  if (editAnnotationInChat(annotation, chat())) onReveal?.();
                  else setEditing(annotation.id);
                }}
                onRemove={() => store.remove(agentId, [annotation.id]).catch(report("Could not delete"))}
              />
            ),
          )}
        </ScrollView>
        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Remove all annotations"
            disabled={busy}
            onPress={() => {
              store.remove(agentId, pending.map((annotation) => annotation.id)).catch(report("Could not clear"));
              close();
            }}
            style={(state) => [styles.button, state.pressed && styles.pressed, busy && styles.disabled]}
          >
            {(state) => (
              <Text style={isHovered(state) ? styles.ghostTextHovered : styles.ghostText}>Clear all</Text>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send the annotations now"
            disabled={busy}
            onPress={() => void sendNow()}
            style={(state) => [styles.button, styles.primary, state.pressed && styles.pressed, busy && styles.disabled]}
          >
            <Text style={styles.primaryText}>{sending ? "Sending…" : "Send now"}</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  function usePending(from: AnnotationStore, agentId: string): readonly Annotation[] {
    const all = useSyncExternalStore(subscribe, () => from.get(agentId));
    return useMemo(() => all.filter((annotation) => annotation.status === "pending"), [all]);
  }
}

/** One annotation: the comment first, the passage it is about below it. */
function AnnotationRow({
  annotation,
  number,
  theme,
  onPress,
  onRemove,
}: {
  annotation: Annotation;
  number: number;
  theme: Theme;
  onPress: () => void;
  onRemove: () => void;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [hovered, setHovered] = useState(false);
  const comment = annotation.comment.trim();
  const passage = excerpt(annotation.anchorText || annotation.quote, QUOTE_LIMIT);
  return (
    <View
      style={[styles.row, hovered && styles.rowActive]}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Annotation ${number}: ${comment || passage}`}
        onPress={onPress}
        style={styles.rowMain}
      >
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{number}</Text>
        </View>
        <View style={styles.rowText}>
          {comment ? (
            <Text style={styles.comment} numberOfLines={COMMENT_LINES}>
              {comment}
            </Text>
          ) : null}
          <View style={styles.quote}>
            <Text style={styles.quoteText} numberOfLines={QUOTE_LINES}>
              {passage}
            </Text>
          </View>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete annotation ${number}`}
        onPress={onRemove}
        hitSlop={Platform.OS === "web" ? 0 : 8}
        style={styles.remove}
      >
        {(state) => (
          <Icon
            name="Trash2"
            size={14}
            color={isHovered(state) || state.pressed ? theme.colors.foreground : theme.colors.foregroundMuted}
          />
        )}
      </Pressable>
    </View>
  );
}

function EditRow({
  annotation,
  theme,
  onDone,
}: {
  annotation: Annotation;
  theme: Theme;
  onDone: (comment: string) => void;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [draft, setDraft] = useState(annotation.comment);
  return (
    <View style={styles.editRow}>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onBlur={() => onDone(draft.trim())}
        onSubmitEditing={() => onDone(draft.trim())}
        placeholder="Message to the agent about this selection…"
        placeholderTextColor={theme.colors.foregroundMuted}
        autoFocus
        multiline
        accessibilityLabel="Comment"
        style={styles.input}
      />
    </View>
  );
}

/** React Native Web reports hover in the state callback; native platforms do not. */
function isHovered(state: PressableStateCallbackType): boolean {
  return "hovered" in state && state.hovered === true;
}

/**
 * The panel brings its own inset: Paseo hands popover content the bare surface.
 * The list gives way first, so the footer stays whole however little room there is.
 */
function createStyles(theme: Theme) {
  const { colors } = theme;
  return {
    panel: { flexShrink: 1, minHeight: 0 },
    list: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    listContent: { padding: 8, gap: 4 },
    row: { flexDirection: "row" as const, alignItems: "flex-start" as const, borderRadius: 6 },
    rowActive: { backgroundColor: colors.surface2 },
    rowMain: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      minWidth: 0,
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: 10,
      paddingLeft: 8,
      paddingVertical: 8,
    },
    rowText: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: 4 },
    comment: { fontSize: 14, lineHeight: 20, color: colors.foreground },
    quote: { borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 8 },
    quoteText: { fontSize: 12, lineHeight: 17, color: colors.foregroundMuted },
    badge: {
      minWidth: 18,
      height: 18,
      marginTop: 1,
      paddingHorizontal: 4,
      borderRadius: 9,
      backgroundColor: BADGE_COLOR,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    badgeText: { fontSize: 11, lineHeight: 18, fontWeight: "600" as const, color: "#ffffff" },
    remove: { padding: 10, borderRadius: 6, alignItems: "center" as const, justifyContent: "center" as const },
    editRow: { padding: 4 },
    input: {
      minHeight: 64,
      paddingHorizontal: 8,
      paddingVertical: 8,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      fontSize: 14,
      color: colors.foreground,
      textAlignVertical: "top" as const,
    },
    // Paseo's small buttons: 32px tall, 12px radius, 14px text.
    footer: {
      flexShrink: 0,
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      justifyContent: "flex-end" as const,
      gap: 8,
      padding: 12,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    button: {
      minHeight: 32,
      paddingHorizontal: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: "transparent",
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    primary: { backgroundColor: colors.accent, borderColor: colors.accent },
    pressed: { opacity: 0.85 },
    disabled: { opacity: 0.5 },
    primaryText: { fontSize: 14, color: colors.accentForeground },
    ghostText: { fontSize: 14, color: colors.foregroundMuted },
    ghostTextHovered: { fontSize: 14, color: colors.foreground },
  };
}
