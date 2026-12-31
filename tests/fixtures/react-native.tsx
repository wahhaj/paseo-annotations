/*
 * React Native as far as the plugin's components use it, on plain DOM elements.
 * jsdom has no layout, so each element carries its flattened style in
 * `data-style` for the tests to read.
 */

import { forwardRef, type ReactNode } from "react";

type Style = Record<string, unknown> | false | null | undefined | readonly Style[];

const flatten = (style: Style): Record<string, unknown> =>
  Array.isArray(style)
    ? Object.assign({}, ...style.map(flatten))
    : { ...((style || {}) as Record<string, unknown>) };

export const styleData = (style: Style) => ({ "data-style": JSON.stringify(flatten(style)) });

interface ViewProps {
  children?: ReactNode;
  style?: Style;
}

export const View = forwardRef<HTMLDivElement, ViewProps>(function View({ children, style }, ref) {
  return (
    <div ref={ref} {...styleData(style)}>
      {children}
    </div>
  );
});

export function Text({ children, style, numberOfLines }: ViewProps & { numberOfLines?: number }) {
  return (
    <span data-lines={numberOfLines} {...styleData(style)}>
      {children}
    </span>
  );
}

const IDLE = { pressed: false, hovered: false };
type ByState<Value> = Value | ((state: typeof IDLE) => Value);
const atRest = <Value,>(value: ByState<Value>): Value =>
  typeof value === "function" ? (value as (state: typeof IDLE) => Value)(IDLE) : value;

export function Pressable(props: {
  children?: ByState<ReactNode>;
  style?: ByState<Style>;
  accessibilityLabel?: string;
  "aria-expanded"?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-expanded={props["aria-expanded"]}
      disabled={props.disabled}
      onClick={props.onPress}
      {...styleData(atRest(props.style))}
    >
      {atRest(props.children)}
    </button>
  );
}

export const Platform = { OS: "web" };
export const useWindowDimensions = () => ({ width: 1280, height: 800, scale: 1, fontScale: 1 });
