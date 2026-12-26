import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isWildcardHost } from "@t3tools/shared/hostClassification";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { msg, useMessages } from "gt-react";

import { readLocalApi } from "~/localApi";
import { useEnvironmentConnected } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
// Coder: a workspace's loopback reaches this computer only through a saved `coder port-forward`
// rule, the one the Servers panel's Forward button saves. There is no desktop forward and no
// private address to open instead.
import { useOptionalCoderForwards } from "~/coder/coderContext";
import type { CoderPortForwardProfile } from "~/coder/api";
import { coderWorkspaceIdForEnvironment } from "~/coder/environmentStore";
import {
  findServerForward,
  forwardedServerUrl,
  forwardServer,
  readyServerForward,
} from "~/coder/serverForwards";

/** The port of an http(s) URL on a loopback or wildcard host; null for any other URL. */
export function loopbackWebPort(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLoopbackHost(parsed.hostname) && !isWildcardHost(parsed.hostname)) return null;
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
  const m = useMessages();
  const connected = useEnvironmentConnected(environmentId);
  const coder = useOptionalCoderForwards();
  const forwardable =
    useEnvironmentScope(environmentId, AuthTerminalOperateScope) && connected && coder !== null;
  return async (url) => {
    const api = readLocalApi();
    if (!api) throw new Error(m(msg("Link opening is unavailable.")));
    const port = loopbackWebPort(url);
    if (environmentId === null || port === null) {
      await api.shell.openExternal(url);
      return;
    }
    // Coder: copied gateway links use loopback. Wildcard hosts always name workspace servers.
    if (port === gatewayPort() && !isWildcardHost(new URL(url).hostname)) {
      await api.shell.openExternal(url);
      return;
    }
    const unreachable = () =>
      new Error(
        m(
          msg`localhost:${{ port }} runs on another machine, and port forwarding isn't available for it right now.`,
        ),
      );
    // Coder: every environment is a workspace on another machine. Its saved forward for the port
    // is reused once Coder reports it running (a stopped or failed one is started again);
    // otherwise Forward's persistent rule is saved and opened once ready, keeping the link's path,
    // query and hash.
    const workspaceId = coderWorkspaceIdForEnvironment(environmentId);
    if (!forwardable || coder === null || workspaceId === null) throw unreachable();
    // Opened during the click, which a later window.open would lose, as Forward does.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    let forward: CoderPortForwardProfile;
    try {
      const existing = findServerForward(coder.config, workspaceId, port);
      if (existing !== undefined) {
        await readyServerForward(existing);
        forward = existing;
      } else {
        forward = await forwardServer({
          workspaceId,
          remotePort: port,
          updateConfig: async (update) => {
            await coder.saveConfig(await update(coder.config));
          },
        });
      }
    } catch (cause) {
      tab?.close();
      throw cause instanceof Error ? cause : unreachable();
    }
    const target = forwardedServerUrl(forward, url);
    if (tab) {
      tab.location.href = target;
      return;
    }
    // The browser blocked the tab; the forward is saved, so say where it is.
    throw new Error(
      m(msg`The browser blocked the new tab. localhost:${{ port }} is forwarded to ${{ target }}.`),
    );
  };
}

/** Coder: the loopback port this page is served from. */
function gatewayPort(): number {
  const { port, protocol } = window.location;
  return Number(port || (protocol === "https:" ? 443 : 80));
}
