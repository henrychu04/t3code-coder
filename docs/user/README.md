# T3 Coder User Guide

Welcome to T3 Coder. This guide explains how T3 Coder works, what you need before starting, what to expect, and where to find documentation for every feature. T3 Coder is adapted from [T3 Code](https://github.com/pingdotgg/t3code); shared features work as they do there.

## How T3 Coder works

T3 Coder gives the coding agents installed in your Linux Coder workspaces one fast, unified interface in your browser. A small gateway runs on your computer, listens only on `127.0.0.1`, and reaches each workspace through the Coder CLI you already use.

### Core concepts

- **Workspace vs. browser**: The T3 Coder helper runs in each connected [Coder workspace](./workspaces.md), next to your code and provider CLIs. Threads, settings, and history live there. Your browser is the client, connected to one or more workspaces through the local gateway.
- **T3 Coder is not a harness**: It drives the agents installed in the workspace—Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code. You can switch providers or models mid-thread and even let one agent delegate tasks to another.
- **Projects**: A project points to a folder in a workspace (a single Git repo, a [multi-repo folder](./multi-repo-projects.md), or a plain folder). You can also start scratch threads [without a project](./thread-sidebar.md#start-without-a-project).
- **Threads & Worktrees**: Each task gets its own **thread**. Run a thread in the project's main checkout, or choose **New worktree** to give it an isolated Git branch and working directory so multiple agents can work in parallel without stepping on each other.
- **Permission modes**: Control per thread whether an agent asks before acting (**Supervised**), auto-approves file edits (**Auto-accept edits**), uses provider auto-review (**Auto**), or runs without prompts (**Full access**).

## Prerequisites and expectations

- **Providers live in the workspace**: Install and configure at least one provider (with API-backed access) in the Coder workspace before starting a thread. T3 Coder never installs providers or asks for their credentials.
- **Coder owns sign-in**: The Coder CLI on your computer must already be signed in to your deployment. T3 Coder never asks for, reads, or stores Coder tokens.
- **The workspace must be running**: If a workspace stops or disconnects, its agents pause until T3 Coder connects again.
- **Git is optional but unlocks the best features**: Branching, isolated worktrees, turn diffs, and merge requests require a Git repository (and a `glab` login in the workspace for GitLab merge requests and issues).
- **Browser vs. workspace settings**: Appearance, keybinding preferences, and saved merge request views live per browser; provider configs, thread rules, worktree cleanup, and scheduled tasks live in each workspace (with per-project overrides).

## Quickstart

1. **Install T3 Coder** on your computer and start the gateway ([Install and first run](./getting-started.md)).
2. **Connect a Coder workspace** ([Coder workspaces](./workspaces.md)).
3. **Set up at least one agent** in the workspace and enable it in **Settings → Providers** ([Providers](./providers.md)).
4. **Open or clone a project** and start a thread ([Working with threads](./thread-sidebar.md)).

---

## Documentation index

### Getting started

- [Install and first run](./getting-started.md)
- [Coder workspaces](./workspaces.md)
- [Projects and threads](./projects-and-threads.md)
- [Threads from older T3 Coder versions](./thread-migration.md)

### Everyday workflow

- [Start, move, group or snooze threads](./thread-sidebar.md)
- [Messages, attachments, activity log and rewind](./composer.md)
- [Permission modes](./permission-modes.md)
- [Git, diffs, merge requests and issues](./source-control.md)
- [Files and search](./files-and-search.md)
- [Subagents and delegation](./subagents.md)
- [Terminal](./terminal.md)

### Media

- [Images and screenshots](./images-and-screenshots.md)
- [Visual replies and MCP apps](./html-renders.md)

### Projects, automation & customization

- [Settings and open source licenses](./settings.md)
- [Project settings, cleanup and scheduled tasks](./project-settings.md)
- [Project configuration (`t3.json`) and actions](./t3-json.md)
- [Projects with several repositories](./multi-repo-projects.md)
- [Workflows](./workflows.md)
- [MCP servers and skills](./tools.md)
- [Appearance and themes](./appearance.md)
- [Shortcuts and keyboard focus](./keybindings.md)

### Providers

- [Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code](./providers.md)
- [Pi](./providers-pi.md)
- [GitHub Copilot](./providers-copilot.md)
- [Kilo Code](./providers-kilo.md)
