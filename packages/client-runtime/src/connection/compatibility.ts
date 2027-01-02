import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts/environment";
import { withSearchParams } from "@t3tools/shared/url";

import { ConnectionBlockedError } from "./model.ts";

export function orchestrationProtocolCompatibilityError(
  descriptor: ExecutionEnvironmentDescriptor,
): ConnectionBlockedError | null {
  // Servers shipped before negotiation use the original wire protocol.
  const serverProtocolVersion = descriptor.orchestrationProtocolVersion ?? 1;
  if (serverProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION) {
    return null;
  }
  // Coder: no server self-update, so an older helper is never marked `serverUpdateRequired`.
  return new ConnectionBlockedError({
    reason: "unsupported",
    ...translatableDetail(
      serverProtocolVersion > ORCHESTRATION_PROTOCOL_VERSION
        ? msg`This client is not supported by this server. Update your app or use a compatible release to connect to ${{ host: descriptor.label }}.`
        : msg`This client requires a newer server. Update T3 Coder on ${{ host: descriptor.label }} to connect.`,
    ),
  });
}

export function appendOrchestrationProtocol(socketUrl: string): string {
  return withSearchParams(socketUrl, {
    [ORCHESTRATION_PROTOCOL_QUERY_PARAM]: String(ORCHESTRATION_PROTOCOL_VERSION),
    [CLIENT_CAPABILITIES_QUERY_PARAM]: SETTINGS_SECRET_REFERENCES_CAPABILITY,
  });
}
