# Subagents and delegation

For parallel edits, ask the agent to delegate each task in a separate Git worktree. **Uncommitted edits stay behind.** Without isolation, agents can edit the same files.

- **Same project**. The worktree starts at the parent thread's commit. Commit any required edits first.
- **Another project in the same workspace**. The task runs in that project's folder, or in a worktree from its default branch. Moving the parent to another project leaves the task where it is. Deleting the parent or removing its project also deletes the task.
- **[Linked workspace](./workspaces.md#linked-workspaces)**. The worktree uses the target project's remote default branch when available. If it needs changes from your feature branch, give the agent a patch or a commit it can fetch. T3 Coder routes the call through the gateway, so keep both workspaces connected.

Use `@` to suggest another model. A delegated agent can't exceed the parent's [permissions](./permission-modes.md). `service_tier` in Codex's `config.toml` does not turn on Fast or Ultrafast for a task on a different model than its parent.

Expand the work duration. Open a delegated thread to send instructions or approve work. Provider-native agents are read-only here. Message their parent instead.

Stopping the parent also stops delegated work. Finish or cancel it before archiving. Ask the parent to [watch merge requests](./source-control.md#linked-merge-requests); subagents can't.
