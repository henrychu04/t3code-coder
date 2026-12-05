import { AuthTerminalOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
// Coder: a workspace's loopback reaches this computer only through a saved `coder port-forward`
// rule, the one the Servers panel's Forward button saves. There is no desktop forward and no
// private address to open instead.
import { useOptionalCoder } from "~/coder/coderContext";
import type { CoderPortForwardProfile } from "~/coder/api";
import { coderWorkspaceIdForEnvironment } from "~/coder/environmentStore";
import { findServerForward, forwardedServerUrl, forwardServer } from "~/coder/serverForwards";

/** The port of an http(s) URL on localhost, 127.0.0.1 or ::1; null for any other URL. */
export function loopbackWebPort(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLoopbackHost(parsed.hostname)) return null;
    return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

/**
 * Opens a URL from an environment's output in the system browser. That browser reaches another
 * machine's loopback only through a forward, so those URLs open through one or not at all.
 */
export function useOpenInSystemBrowser(
  environmentId: EnvironmentId | null,
): (url: string) => Promise<void> {
  const environment = useEnvironment(environmentId);
  const coder = useOptionalCoder();
  const forwardable =
    useEnvironmentScope(environmentId, AuthTerminalOperateScope) &&
    environment?.connection.phase === "connected" &&
    coder !== null;
  return async (url) => {
    const api = readLocalApi();
    if (!api) throw new Error(m(msg("Link opening is unavailable.")));
    const port = loopbackWebPort(url);
    if (environmentId === null || port === null) {
      await api.shell.openExternal(url);
      return;
    }
    const unreachable = () =>
      new Error(
        m(
          msg(
            "localhost:{port} runs on another machine, and port forwarding isn't available for it right now.",
            { port },
          ),
        ),
      );
    // Coder: every environment is a workspace on another machine. Its saved forward for the port
    // is reused; otherwise Forward's persistent rule is saved and opened once Coder reports it
    // ready, keeping the link's path, query and hash.
    const workspaceId = coderWorkspaceIdForEnvironment(environmentId);
    if (!forwardable || coder === null || workspaceId === null) throw unreachable();
    const existing = findServerForward(coder.config, workspaceId, port);
    if (existing !== undefined) {
      await api.shell.openExternal(forwardedServerUrl(existing, url));
      return;
    }
    // Opened during the click, which a later window.open would lose, as Forward does.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    let forward: CoderPortForwardProfile;
    try {
      forward = await forwardServer({
        workspaceId,
        remotePort: port,
        updateConfig: async (update) => {
          await coder.saveConfig(await update(coder.config));
        },
      });
    } catch {
      tab?.close();
      throw unreachable();
    }
    const target = forwardedServerUrl(forward, url);
    if (tab) tab.location.href = target;
    else await api.shell.openExternal(target);
  };
}
