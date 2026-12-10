import { msg } from "gt-i18n";

// Coder: no "usage" entry; the usage page is not carried.
export const OPTIONAL_NAVIGATION_ENTRIES = ["pullRequests", "issues"] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Merge requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
};
