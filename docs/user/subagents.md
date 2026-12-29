# Subagents and delegation

T3 Coder supports running parallel agents—either spawned natively by a provider or delegated through T3 Coder's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or linked workspaces.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                | Interactive?                                | Where approvals go                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked workspace](./workspaces.md#linked-workspaces)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, GitHub Copilot, or Pi                                                                                                   | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus`) in your prompt to tell the agent which model to delegate to without changing the current thread's model.

## Follow and manage subagents

- **Inspect**: Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list.
- **Side panel vs. main view**: Subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Fewer status updates**: Turn on **Settings → Labs → Fold background updates** in each browser to fold short subagent and merge request updates once a newer reply replaces them. Answers to your messages and longer updates stay in view.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Deleting**: Open the subagent in the main view and choose **Delete** from its title menu.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **Merge request watching**: Subagents cannot watch merge requests—the parent thread watches them instead.
- **Linked workspaces**: Delegating to a linked workspace runs a regular thread in that workspace and wakes the parent when done. T3 Coder routes the call through the gateway between the two connected workspaces; open the child thread while connected to that workspace.
