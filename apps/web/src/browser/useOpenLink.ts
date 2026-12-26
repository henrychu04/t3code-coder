import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useOpenInSystemBrowser } from "./useOpenInSystemBrowser";

/**
 * Coder: upstream's link opener without the in-app browser preview, which Coder omits. Every link
 * goes to the system browser, a workspace's localhost link through a saved port forward.
 */
export function useOpenLink(threadRef: ScopedThreadRef | null | undefined): (
  url: string,
  options?: {
    readonly event?: {
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
      readonly button?: number | undefined;
    };
    readonly threadRef?: ScopedThreadRef | undefined;
  },
) => Promise<void> {
  const openInSystemBrowser = useOpenInSystemBrowser(threadRef?.environmentId ?? null);
  return async (url) => {
    await openInSystemBrowser(url);
  };
}
