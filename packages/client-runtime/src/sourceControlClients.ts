import type { PullRequestReferenceSigil } from "@t3tools/contracts/pullRequest";
import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";

// Coder: no hosted account or token settings (Coder and the workspace own credentials), so
// upstream's `readHostCredentialSettings` and its credential types are not carried.
export {
  isMonochromeSourceControlIcon,
  UNKNOWN_SOURCE_CONTROL_CLIENT,
  type ChangeRequestLink,
  type ChangeRequestTerminology,
  type ParsedChangeRequestUrl,
  type ReferenceAutolink,
  type SourceControlDefinition,
  type SourceControlIcon,
} from "@t3tools/source-control-core/shared/definition";

export const sourceControlClients = builtInSourceControlDefinitions;

/** What a host writes before a change request's number, as GitLab's `!12`. */
export function changeRequestSigil(kind: string | null | undefined): PullRequestReferenceSigil {
  // Coder: GitLab is the only host, so a request whose host is not known yet reads `!12` too.
  return sourceControlClients.get(kind).changeRequestSigil ?? "!";
}

/**
 * What a forge is called where someone chooses or sets it up. Older servers report "Bitbucket" for
 * one of its two products; a sentence about a repository keeps the definition's `label`.
 */
export function sourceControlProviderName(kind: string, reported?: string): string {
  const definition = sourceControlClients.find(kind);
  return definition?.edition === undefined
    ? (reported ?? sourceControlClients.get(kind).label)
    : definition.pickerLabel;
}

/** A host's change request term where it opens a sentence: "Merge request merged". */
export function capitalizeTerm(term: string): string {
  return term.charAt(0).toUpperCase() + term.slice(1);
}
