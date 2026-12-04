import type { Element, Root } from "hast";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast } from "~/markdown/wordsHast";
import {
  pullRequestCommentPreview,
  pullRequestMarkdownExtensions,
} from "./pullRequestMarkdown.logic";

// Coder: GitLab is the only host, so the autolinks follow GitLab's grammar (upstream's
// `referenceAutolinks.test.ts` covers qualified references such as `team!42`).
function links(markdown: string) {
  const extensions = pullRequestMarkdownExtensions({
    provider: "gitlab",
    url: "https://gitlab.example/group/project/-/merge_requests/8",
  });
  const tree = wordsHast(markdown, {
    math: false,
    breaks: false,
    escapeHtml: false,
    insights: false,
    extensions,
  });
  const found: Array<[string, unknown, unknown]> = [];
  const visit = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== "element") continue;
      if (child.tagName === "a") {
        const label = child.children[0];
        found.push([
          label?.type === "text" ? label.value : "",
          child.properties.href,
          child.properties.dataPullRequestAutolink,
        ]);
      }
      visit(child);
    }
  };
  visit(tree);
  return found;
}

describe("pullRequestMarkdownExtensions", () => {
  it("links the host's references in prose and leaves links and code alone", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    expect(links(`See !42, #17, and **${commit}**. [!13](https://example.com) \`#14\``)).toEqual([
      ["!42", "https://gitlab.example/group/project/-/merge_requests/42", "reference"],
      ["#17", "https://gitlab.example/group/project/-/issues/17", "reference"],
      ["0123456", `https://gitlab.example/group/project/-/commit/${commit}`, "commit"],
      ["!13", "https://example.com", undefined],
    ]);
  });
  // Coder: upstream's GitHub emoji shortcode case is not carried; only GitLab's definition is
  // registered, so a GitHub pull request URL yields no extensions.
});

describe("pullRequestCommentPreview", () => {
  it.each([
    ["<!-- hidden -->\n> [!WARNING]\n**Guard** [this](https://example.com).", "Guard this."],
    [
      '<a href="https://example.com"><img src="badge.svg" /></a>\n<strong>Tasks keep the wrong computer</strong>',
      "Tasks keep the wrong computer",
    ],
    [
      "<details><summary>Review &amp; fixes</summary><p>First<br>Second</p></details>",
      "Review & fixes First Second",
    ],
    ['<p title="value > limit">Keep <strong>this</strong> readable.</p>', "Keep this readable."],
    [
      "Use `<div>` and `Promise<void>`.\n\n```html\n<span>example</span>\n```",
      "Use <div> and Promise<void>. <span>example</span>",
    ],
    ["![badge](https://example.com/badge.svg) **Review**", "badge Review"],
    ["```md\n[!TIP]\n> [!WARNING]\n```\n\n    [!NOTE]", "[!TIP] > [!WARNING] [!NOTE]"],
    [
      "Review :codex-file-citation{purpose='output'} safely.",
      "Review :codex-file-citation{purpose='output'} safely.",
    ],
    [":codex-followup[Prepare **print** version]", ":codex-followup[Prepare **print** version]"],
    ["Approved :thumbsup: `:warning:`", "Approved 👍 :warning:"],
    ["Approved :thumbsup:", "Approved :thumbsup:", "gitlab"],
  ])("extracts readable text from %s", (body, expected, provider = "github") => {
    expect(pullRequestCommentPreview(body, provider)).toBe(expected);
  });
});
