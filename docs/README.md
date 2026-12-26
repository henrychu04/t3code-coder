# T3 Coder docs

These guides are adapted from upstream [T3 Code](https://github.com/pingdotgg/t3code)'s
`docs/user/`, which is the source of truth for behavior the two products share. T3 Coder's guides
diverge only where the Coder-only model requires it — when upstream updates a shared guide, port
the update here.

## Using T3 Coder

New to T3 Coder? Start with the **[user guide and index](./user/README.md)**.

- [Install and first run](./user/getting-started.md)
- [Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code](./user/providers.md)
- [Pi](./user/providers-pi.md)
- [GitHub Copilot](./user/providers-copilot.md)
- [Kilo Code](./user/providers-kilo.md)
- [Coder workspaces](./user/workspaces.md)
- [Projects and threads](./user/projects-and-threads.md)
- [Working with threads](./user/thread-sidebar.md)
- [Project settings](./user/project-settings.md)
- [Projects with several repositories](./user/multi-repo-projects.md)
- [Project configuration (`t3.json`)](./user/t3-json.md)
- [Permission modes](./user/permission-modes.md)
- [Message composer](./user/composer.md)
- [Diffs and workspace files](./user/diffs.md)
- [Subagents and delegation](./user/subagents.md)
- [Files and search](./user/files-and-search.md)
- [Images and screenshots](./user/images-and-screenshots.md)
- [Visual replies and MCP apps](./user/html-renders.md)
- [Source control](./user/source-control.md)
- [Terminal history](./user/terminal.md)
- [Workflows](./user/workflows.md)
- [MCP servers and skills](./user/tools.md)
- [Appearance and themes](./user/appearance.md)
- [Keyboard shortcuts](./user/keybindings.md)
- [Open source licenses](./user/open-source-licenses.md)
- [Product decisions and upstream differences](./product-differences.md)

## Working on T3 Coder

Everything below is for maintainers and reviewers. Using T3 Coder? Start with
[the guides above](#using-t3-coder).

- [Coder-only architecture](./internals/coder-only.md) — the complete runtime boundary and data
  ownership model. Read before changing the runtime boundary.
- [Software intake and compliance review](./compliance-review.md) — process/network inventory and
  removed-capability list for review evidence.
- [Security policy](../SECURITY.md)
- [Third-party notices](../THIRD_PARTY_NOTICES.md)
- [Contributing](../CONTRIBUTING.md) and [agent rules](../AGENTS.md)
