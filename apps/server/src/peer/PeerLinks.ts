/**
 * Coder: upstream's PeerLinks pairs with other environments over MCP OAuth and stores their
 * session tokens. Here the user sets workspace link rules in T3 Coder's gateway, which knows
 * whether each linked workspace is connected; this service reads them through the gateway hub
 * (`coderHub.ts`). It keeps upstream's service tag and the members `PeerForwarding` and
 * `RemoteDelegation` read, so both stay upstream's. Nothing is stored here.
 *
 * @module peer/PeerLinks
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type PeerLink,
  PeerLinkError,
  type PeerLinkName,
  type PeerLinkSummary,
} from "@t3tools/contracts/peerLink";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { CoderHubLink } from "@t3tools/coder-cli/rpc";
import * as CoderHub from "../coderHub.ts";

/** Link rules do not expire and record no linking time; these stand in for upstream's fields. */
const LINK_RULE_LINKED_AT = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");
const LINK_RULE_EXPIRES_AT = DateTime.makeUnsafe("9999-12-31T00:00:00.000Z");

export class PeerLinks extends Context.Service<
  PeerLinks,
  {
    /** Never set: upstream's managed policy is not carried, and link rules decide in the gateway. */
    readonly disabled?: string | undefined;
    readonly list: Effect.Effect<ReadonlyArray<PeerLinkSummary>, PeerLinkError>;
    /** One link as `list` shows it. */
    readonly summary: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PeerLinkSummary>, PeerLinkError>;
    /** The links' names, without asking whether they answer. */
    readonly names: Effect.Effect<ReadonlyArray<PeerLinkName>, PeerLinkError>;
    /** The link rule to `environmentId`, without asking whether it answers. */
    readonly get: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PeerLink>, PeerLinkError>;
  }
>()("t3/peer/PeerLinks") {}

const toSummary = (link: CoderHubLink): PeerLinkSummary => ({
  environmentId: link.environmentId,
  label: link.label,
  urls: [],
  access: link.access,
  linkedAt: LINK_RULE_LINKED_AT,
  expiresAt: LINK_RULE_EXPIRES_AT,
  lastReachedAt: null,
  lastError: link.connected ? null : "That workspace is not connected in T3 Coder.",
  status: link.connected ? "reachable" : "unreachable",
});

const make = Effect.gen(function* () {
  const hub = yield* CoderHub.CoderHub;

  const list: PeerLinks["Service"]["list"] = hub.listLinks.pipe(
    Effect.map((links) => links.map(toSummary)),
    Effect.mapError(
      (failure) => new PeerLinkError({ reason: "unreachable", message: failure.message }),
    ),
  );

  const summary: PeerLinks["Service"]["summary"] = (environmentId) =>
    list.pipe(
      Effect.map((links) =>
        Option.fromNullishOr(links.find((link) => link.environmentId === environmentId)),
      ),
    );

  const names = list.pipe(
    Effect.map((links) => links.map(({ environmentId, label }) => ({ environmentId, label }))),
  );

  const get: PeerLinks["Service"]["get"] = (environmentId) =>
    summary(environmentId).pipe(
      Effect.map(Option.map(({ status: _status, ...link }): PeerLink => link)),
    );

  return PeerLinks.of({
    list,
    summary,
    names,
    get,
  });
});

export const layer = Layer.effect(PeerLinks, make);
