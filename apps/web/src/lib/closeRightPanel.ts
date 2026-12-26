import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useRightPanelStore } from "../rightPanelStore";

// Coder: no floating device or browser to preserve on close.
export function closeRightPanel(threadRef: ScopedThreadRef): void {
  const panels = useRightPanelStore.getState();
  panels.setMaximized(threadRef, false);
  panels.close(threadRef);
}
