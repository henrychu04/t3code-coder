import "./browserPolyfills";
import "./i18n/initializeI18n";
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { trackKeyboardLayout } from "@t3tools/shared/keyboardLayout";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { whenLocaleReady } from "./i18n/runtime";
import { chunkLoadState } from "./lib/chunkReloadGuard";
// Coder: the Coder deployment/workspace manager wraps the app, and handled failures are reported
// to the browser console. There is no Electron shell, managed auth, or provider auth delivery.
import { CoderBootstrap } from "./coder/CoderBootstrap";
import { reportErrorDiagnostic } from "@t3tools/client-runtime/errors";
import { installConsoleDiagnostics } from "./consoleDiagnostics";

const disposeDiagnostics = installConsoleDiagnostics();
if (import.meta.hot) import.meta.hot.dispose(disposeDiagnostics);

const stopTrackingKeyboardLayout = trackKeyboardLayout();
import.meta.hot?.dispose(stopTrackingKeyboardLayout);

const router = startAppServices();

export const startup = router
  .load()
  // Chained so settings have usually hydrated; English resolves without a chunk load.
  .then(whenLocaleReady)
  .then(() => {
    // Route chunk failures resolve router.load() and surface later through the error boundary.
    if (chunkLoadState.reloadScheduled) return;
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement, {
      onCaughtError: (error) => reportErrorDiagnostic("react.caught", error),
      onUncaughtError: (error) => reportErrorDiagnostic("react.uncaught", error),
      onRecoverableError: (error) => reportErrorDiagnostic("react.recoverable", error),
    }).render(
      <React.StrictMode>
        <CoderBootstrap app={<AppRoot router={router} />} />
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    if (chunkLoadState.reloadScheduled) return;
    throw error;
  });
