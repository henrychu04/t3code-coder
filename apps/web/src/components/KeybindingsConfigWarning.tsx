import type { ServerConfigIssue } from "@t3tools/contracts/server";
import { keybindingIssueReason } from "@t3tools/client-runtime/keybinding-issues";
import { useMessages, T, useGT } from "gt-react";

import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";

const MAX_LISTED_ISSUES = 3;

function KeybindingIssueSummary({ issue }: { issue: ServerConfigIssue }) {
  const m = useMessages();
  const gt = useGT();
  const reason = m(keybindingIssueReason(issue));
  if (issue.kind === "keybindings.malformed-config") return <span className="block">{reason}</span>;
  return (
    <span className="mt-1.5 block">
      <span className="flex min-w-0 items-center gap-1.5 text-foreground">
        <span className="truncate font-mono text-xs">
          {issue.entry?.command ?? gt`Entry ${{ position: issue.index + 1 }}`}
        </span>
        {issue.entry?.key ? (
          <span className="flex max-w-1/2 shrink-0">
            <Kbd>
              <span className="truncate">{issue.entry.key}</span>
            </Kbd>
          </span>
        ) : null}
      </span>
      <span className="block text-xs">{reason}</span>
    </span>
  );
}

// Coder: there are no local editors, so no button opens keybindings.json.
export function KeybindingsConfigWarning({
  issues,
  onShowInSettings,
}: {
  issues: ReadonlyArray<ServerConfigIssue>;
  onShowInSettings: () => void;
}) {
  const gt = useGT();
  const hiddenCount = issues.length - MAX_LISTED_ISSUES;

  return (
    <>
      {issues.slice(0, MAX_LISTED_ISSUES).map((issue) => (
        <KeybindingIssueSummary
          key={issue.kind === "keybindings.invalid-entry" ? issue.index : issue.kind}
          issue={issue}
        />
      ))}
      {hiddenCount > 0 ? (
        <span className="mt-1.5 block text-xs">{gt`${{ count: hiddenCount }} more`}</span>
      ) : null}
      <span className="mt-2.5 flex flex-wrap justify-end gap-1.5">
        <Button size="xs" onClick={onShowInSettings}>
          <T>Show in Settings</T>
        </Button>
      </span>
    </>
  );
}
