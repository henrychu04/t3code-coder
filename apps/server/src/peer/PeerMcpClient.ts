/**
 * Coder: upstream's PeerMcpClient calls a linked environment's `/mcp` over HTTP with an OAuth
 * session. Here the call goes through the gateway hub instead (`coderHub.ts`): the laptop
 * gateway runs it on the other workspace's helper as that link's caller, which applies the
 * same access and fence. The service tag and `call` are upstream's, so `PeerForwarding` and
 * `RemoteDelegation` stay upstream's.
 *
 * @module peer/PeerMcpClient
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkedSender } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as CoderHub from "../coderHub.ts";

/**
 * A title can be any length; the header carrying it stays well under HTTP header limits.
 * Coder: the hub carries the sender in the call, cut to upstream's header length.
 */
const SENDER_TITLE_MAX_LENGTH = 200;

/** The limits a call carries to the peer: the calling agent's modes here. */
export interface PeerCallLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/**
 * Calls a linked workspace's T3 tools for an agent here. Each call carries the calling
 * agent's limits, so the other workspace enforces the narrower of those and the link's access.
 */
export class PeerMcpClient extends Context.Service<
  PeerMcpClient,
  {
    /** Calls `tool` on the peer and decodes its result with `success`. */
    readonly call: <S extends Schema.Decoder<unknown>>(input: {
      readonly environmentId: EnvironmentId;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly limits: PeerCallLimits;
      readonly questionCursor?: string | undefined;
      /** The thread here the call is made for, sent as `T3-Sender-Thread`. */
      readonly sender?: OrchestrationV2LinkedSender;
      readonly success: S;
    }) => Effect.Effect<S["Type"], OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerMcpClient") {}

const make = Effect.gen(function* () {
  const hub = yield* CoderHub.CoderHub;

  const call: PeerMcpClient["Service"]["call"] = (input) =>
    hub
      .call({
        environmentId: input.environmentId,
        tool: input.tool,
        arguments: input.arguments,
        limits: input.limits,
        ...(input.sender === undefined
          ? {}
          : {
              sender: {
                ...input.sender,
                // Whole code points, so a cut never leaves half an emoji.
                title: Array.from(input.sender.title).slice(0, SENDER_TITLE_MAX_LENGTH).join(""),
              },
            }),
        ...(input.questionCursor === undefined ? {} : { questionCursor: input.questionCursor }),
      })
      .pipe(
        Effect.flatMap((outcome) =>
          outcome._tag === "Failure"
            ? Effect.fail(outcome.failure)
            : Schema.decodeUnknownEffect(input.success)(outcome.value).pipe(
                Effect.mapError(
                  () =>
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message:
                        "The linked workspace's answer did not match this version. Reconnect both workspaces so they run the same helper.",
                    }),
                ),
              ),
        ),
        Effect.withSpan("PeerMcpClient.call"),
      );

  return PeerMcpClient.of({ call });
});

export const layer = Layer.effect(PeerMcpClient, make);
