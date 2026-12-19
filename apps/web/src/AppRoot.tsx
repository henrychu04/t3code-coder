import { RouterProvider } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useEffect } from "react";

import { startBackgroundThreadAnnouncements } from "./components/BackgroundThreadAnnouncer";
import { startLegacyThreadMigrationToast } from "./components/LegacyThreadMigrationToast";
import { startGuideRunNotifications } from "./components/pullRequest/guide/PullRequestGuideRunCoordinator";
import { installChatRouteCommands } from "./shortcuts/chatRouteCommands";
import { installCommandPaletteCommands } from "./shortcuts/commandPaletteCommands";
import { useStableCallback } from "./hooks/useStableCallback";
import { appAtomRegistry } from "./rpc/atomRegistry";

import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

function AppNotifications({ router }: { readonly router: AppRouter }) {
  const m = useStableCallback(useMessages());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep notification history and shortcut registrations across language changes.
  useEffect(() => {
    // Coder: no host-freeze toast, pairing-permission notice, or desktop update notice.
    const stop = [
      installChatRouteCommands(router, m),
      installCommandPaletteCommands(router, { messages: m }),
      startBackgroundThreadAnnouncements(appAtomRegistry, router, m),
      startLegacyThreadMigrationToast(m),
      startGuideRunNotifications(appAtomRegistry, router, m),
    ];
    return () => {
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [router, m]);
  return null;
}

export function AppRoot({ router }: { readonly router: AppRouter }) {
  return (
    <I18nProvider>
      <AppAtomRegistryProvider>
        <AppNotifications router={router} />
        <RouterProvider router={router} />
      </AppAtomRegistryProvider>
    </I18nProvider>
  );
}
