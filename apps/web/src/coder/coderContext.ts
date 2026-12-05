import { createContext, useContext } from "react";

import type { CoderContextValue } from "./CoderBootstrap";

export const CoderContext = createContext<CoderContextValue | null>(null);

/** The saved configuration and its save action, stable between saves, for link opening. */
export type CoderForwardsValue = Pick<CoderContextValue, "config" | "saveConfig">;

/**
 * Kept apart from `CoderContext`, whose value changes with every workspace latency probe, so the
 * Markdown and terminal link handlers that read it do not re-render on each probe.
 */
export const CoderForwardsContext = createContext<CoderForwardsValue | null>(null);

/** The Coder context, or null where nothing provides it, as in component tests. */
export function useOptionalCoder(): CoderContextValue | null {
  return useContext(CoderContext);
}

/** The saved configuration for forwards, or null where nothing provides it. */
export function useOptionalCoderForwards(): CoderForwardsValue | null {
  return useContext(CoderForwardsContext);
}
