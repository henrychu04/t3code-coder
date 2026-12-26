import { useBroadcastMode } from "~/hooks/useBroadcastMode";
import { ThemeEditorHost } from "../components/settings/ThemeEditorHost";
import type { ServerConfig, ServerLifecycleWelcomePayload } from "@t3tools/contracts/server";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  Outlet,
  Link,
  useRouter,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { CommandPalette } from "../components/CommandPaletteHost";
import { CustomSnoozeDialogHost } from "../components/LazyRootDialogs";
import { ThreadWorkspaceDialogHost } from "../components/chat/ThreadWorkspaceDialog";
import { ThreadHandoffDialogHost } from "../components/chat/ThreadHandoffDialog";
import { ThreadGroupDialogHost } from "../components/ThreadGroupDialog";
import { ThreadPopoutHost } from "../components/ThreadPopoutHost";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { WorktreeLayoutApprovalDialogHost } from "../components/WorktreeLayoutApprovalDialogHost";
import { ReopenClosedViewShortcut } from "../components/ReopenClosedViewShortcut";
import { ProjectCloneToastCoordinator } from "../components/ProjectCloneToastCoordinator";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";
import { useClientSettings } from "../hooks/useSettings";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKeyFromPath,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useUiStateStore } from "../uiStateStore";
import { useAtomValue } from "@effect/atom-react";
import { environmentServerStatesAtom } from "../state/server";
import { initializeActiveEnvironmentId, readProject } from "../state/entities";
import { isChunkLoadError } from "../lib/chunkReloadGuard";

export const Route = createRootRoute({
  beforeLoad: () => ({}),
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Page not found</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>
            This link doesn't point to a page in <Var>{APP_DISPLAY_NAME}</Var>. Go home to choose a
            project or start a thread.
          </T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go home</T>
        </Button>
      </div>
    </main>
  );
}

function RootRouteView() {
  useBroadcastMode(window);
  const appShell = (
    <CommandPalette>
      <AppSidebarLayout>
        <Outlet />
      </AppSidebarLayout>
      {/* Beside the layout, so a pop-out does not read the main window's sidebar state. */}
      <ThreadPopoutHost />
    </CommandPalette>
  );

  return (
    <ToastProvider>
      <AnchoredToastProvider>
        {/* One tooltip for every trigger in the app: mounting a tooltip per trigger made opening a
            thread, panel or message pay for tooltips nobody hovers. */}
        <SharedTooltipProvider>
          <ReopenClosedViewShortcut />
          <ConfirmDialogHost />
          <WorktreeLayoutApprovalDialogHost />
          <CustomSnoozeDialogHost />
          <ThreadGroupDialogHost />
          <ThreadHandoffDialogHost />
          <ThreadWorkspaceDialogHost />
          <ProjectCloneToastCoordinator />
          <EventRouter />
          {appShell}
          <ThemeEditorHost />
        </SharedTooltipProvider>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  useBroadcastMode(window);
  const router = useRouter();
  const gt = useGT();
  const message = errorMessage(error, useMessages()) ?? gt`An unexpected router error occurred.`;
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);

  return (
    <StandalonePage>
      <StandalonePageHeader title={gt`Something went wrong.`} description={message} />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          <T>Try again</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <T>Reload app</T>
        </Button>
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
          <T>Error report</T>
        </p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? gt`Copied` : gt`Copy error`}
    </Button>
  );
}

function errorMessage(error: unknown, m: M): string | null {
  const detail = errorDisplayMessage(error, m);
  if (detail !== null) return detail;

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return null;
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}
/**
 * Coder: every workspace sends its own welcome. The first welcome picks the active (primary)
 * workspace, so welcomes are read per workspace rather than from the primary.
 */
function EventRouter() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const serverStates = useAtomValue(environmentServerStatesAtom);
  const readPathname = useEffectEvent(() => pathname);
  const handledBootstrapThreadsRef = useRef(new Set<string>());
  const rootBootstrapNavigationStartedRef = useRef(false);

  const handleWelcome = useEffectEvent(
    (payload: ServerLifecycleWelcomePayload | null, serverConfig: ServerConfig | null) => {
      if (!payload) return;
      const environmentId = payload.environment.environmentId;
      initializeActiveEnvironmentId(environmentId);

      void (async () => {
        if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {
          return;
        }
        const bootstrapThreadKey = `${environmentId}:${payload.bootstrapThreadId}`;
        if (handledBootstrapThreadsRef.current.has(bootstrapThreadKey)) {
          return;
        }
        handledBootstrapThreadsRef.current.add(bootstrapThreadKey);

        const bootstrapProject = readProject(
          scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
        );
        const bootstrapProjectKey =
          (bootstrapProject
            ? deriveLogicalProjectKeyFromSettings(bootstrapProject, projectGroupingSettings)
            : null) ??
          (serverConfig?.cwd
            ? derivePhysicalProjectKeyFromPath(payload.environment.environmentId, serverConfig.cwd)
            : null) ??
          scopedProjectKey(
            scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
          );
        useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);

        if (readPathname() !== "/" || rootBootstrapNavigationStartedRef.current) {
          return;
        }
        rootBootstrapNavigationStartedRef.current = true;
        await navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: payload.environment.environmentId,
            threadId: payload.bootstrapThreadId,
          },
          replace: true,
        });
      })().catch(() => undefined);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands the bootstrap project in the UI store and navigates the router on a server welcome
  useEffect(() => {
    for (const { config, welcome } of serverStates.values()) {
      handleWelcome(welcome, config);
    }
  }, [serverStates]);

  return null;
}
