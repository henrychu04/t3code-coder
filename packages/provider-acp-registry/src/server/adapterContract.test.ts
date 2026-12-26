import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { makeAcpContractDriver } from "@t3tools/provider-acp/testing";
import * as AdapterContract from "@t3tools/provider-testing/adapterContract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { ACP_REGISTRY_PROVIDER, makeAcpRegistryAdapter } from "./adapter.ts";

// Coder: the local Kilo Code command, so no registry index stub, agent ID, or self invocation.
const FIXTURE_SETTINGS = Schema.decodeSync(AcpRegistrySettings)({ enabled: true });

AdapterContract.suite("AcpRegistryAdapter", {
  ...makeAcpContractDriver({
    driver: ACP_REGISTRY_PROVIDER,
    defaultModel: "default",
    makeAdapter: ({ attach }) =>
      makeAcpRegistryAdapter({
        instanceId: ProviderInstanceId.make("acp-registry-contract"),
        settings: FIXTURE_SETTINGS,
        environment: {},
        makeRuntime: (input) => Effect.succeed(attach(input)),
      }),
  }),
  layer: AcpRegistrySupport.layerFromHost,
});
