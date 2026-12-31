/** Paseo's plugin UI as far as the plugin uses it; see `react-native.tsx`. */

import type { ReactNode } from "react";
import { styleData } from "./react-native";

type Style = Parameters<typeof styleData>[0];

export const Icon = ({ name }: { name: string }) => <i data-icon={name} />;

export function ScrollView(props: {
  children?: ReactNode;
  style?: Style;
  contentContainerStyle?: Style;
  nestedScrollEnabled?: boolean;
}) {
  return (
    <div data-scroll data-nested-scroll={props.nestedScrollEnabled} {...styleData(props.style)}>
      <div {...styleData(props.contentContainerStyle)}>{props.children}</div>
    </div>
  );
}

export function TextInput(props: { value: string; onChangeText(text: string): void; accessibilityLabel?: string }) {
  return (
    <textarea
      value={props.value}
      aria-label={props.accessibilityLabel}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  );
}

/** The errors shown to the user. */
export const toasts: string[] = [];

export const useToast = () => ({ show() {}, error: (message: string) => void toasts.push(message) });
