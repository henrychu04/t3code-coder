// Coder: upstream's testkit also stubs the peer HTTP endpoints; links here run through `coderHub.ts`.
import { EnvironmentId, type ExecutionEnvironmentDescriptor } from "@t3tools/contracts";

export const descriptorOf = (
  environmentId: string,
  label: string,
  capabilities: Partial<ExecutionEnvironmentDescriptor["capabilities"]> = {},
): ExecutionEnvironmentDescriptor => ({
  environmentId: EnvironmentId.make(environmentId),
  label,
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
    linkFence: true,
    ...capabilities,
  },
});
