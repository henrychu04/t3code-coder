import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as CodexSchema from "effect-codex-app-server/schema";
import * as Schema from "effect/Schema";

import { ALL_RUNTIME_MODES, SAFE_RUNTIME_MODES } from "./runtimeModeCapabilities.ts";

export type CodexRuntimeModeConfig = {
  readonly approvalPolicy: CodexSchema.V2AskForApproval;
  readonly sandbox: CodexSchema.V2SandboxMode;
  readonly approvalsReviewer: CodexSchema.V2ApprovalsReviewer;
  readonly turnSandboxPolicy: CodexSchema.V2SandboxPolicy;
};

const CodexRuntimeRequirements = Schema.Struct({
  allowedApprovalPolicies: Schema.optionalKey(
    Schema.Union([Schema.Array(CodexSchema.V2AskForApproval), Schema.Null]),
  ),
  allowedApprovalsReviewers: Schema.optionalKey(
    Schema.Union([Schema.Array(CodexSchema.V2ApprovalsReviewer), Schema.Null]),
  ),
  allowedSandboxModes: Schema.optionalKey(
    Schema.Union([Schema.Array(CodexSchema.V2SandboxMode), Schema.Null]),
  ),
});

const CodexRuntimeRequirementsResponse = Schema.Struct({
  requirements: Schema.optionalKey(Schema.Union([CodexRuntimeRequirements, Schema.Null])),
});

export type CodexRuntimeRequirementsResponse = typeof CodexRuntimeRequirementsResponse.Type;
export const decodeCodexRuntimeRequirementsResponse = Schema.decodeUnknownEffect(
  CodexRuntimeRequirementsResponse,
);

export const CODEX_RUNTIME_MODE_CONFIG = {
  "approval-required": {
    approvalPolicy: "untrusted",
    sandbox: "read-only",
    approvalsReviewer: "user",
    turnSandboxPolicy: { type: "readOnly" },
  },
  "auto-accept-edits": {
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    approvalsReviewer: "user",
    turnSandboxPolicy: { type: "workspaceWrite" },
  },
  auto: {
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    approvalsReviewer: "auto_review",
    turnSandboxPolicy: { type: "workspaceWrite" },
  },
  "full-access": {
    approvalPolicy: "never",
    sandbox: "danger-full-access",
    approvalsReviewer: "user",
    turnSandboxPolicy: { type: "dangerFullAccess" },
  },
} as const satisfies Readonly<Record<RuntimeMode, CodexRuntimeModeConfig>>;

export function resolveCodexSupportedRuntimeModes(
  response: CodexRuntimeRequirementsResponse | undefined,
): ReadonlyArray<RuntimeMode> {
  if (response === undefined) return SAFE_RUNTIME_MODES;
  const requirements = response.requirements;
  if (!requirements) return ALL_RUNTIME_MODES;

  return ALL_RUNTIME_MODES.filter((mode) => {
    const config = CODEX_RUNTIME_MODE_CONFIG[mode];
    const approvalAllowed =
      requirements.allowedApprovalPolicies == null ||
      requirements.allowedApprovalPolicies.includes(config.approvalPolicy);
    const sandboxAllowed =
      requirements.allowedSandboxModes == null ||
      requirements.allowedSandboxModes.includes(config.sandbox);
    const reviewerAllowed =
      requirements.allowedApprovalsReviewers == null ||
      requirements.allowedApprovalsReviewers.includes(config.approvalsReviewer);
    return approvalAllowed && sandboxAllowed && reviewerAllowed;
  });
}
