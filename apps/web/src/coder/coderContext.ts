import { createContext, useContext } from "react";

import type { CoderContextValue } from "./CoderBootstrap";

export const CoderContext = createContext<CoderContextValue | null>(null);

/** The Coder context, or null where nothing provides it, as in component tests. */
export function useOptionalCoder(): CoderContextValue | null {
  return useContext(CoderContext);
}
