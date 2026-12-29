# Permission modes

A permission mode controls how much the selected agent does on its own and when it stops to ask
you.

The mode is set per thread in the message composer. A new thread names its mode under the composer.
In a thread on your default mode, open the model picker and choose **Permissions** at its bottom, or
press `mod+shift+a`. A thread on another mode shows the mode next to the model.
Changing it in one thread does not change any other thread. A thread created from inside another
thread keeps that thread's mode. Other new threads use the default from **Settings → Threads → New
threads → Permissions** (**Full access** at first), which a project can override, unless you pick
something else before sending.

Subagent approval requests appear in the parent conversation with the subagent's name, so you can
respond without switching threads.

## The modes

**Supervised** asks before commands and file changes. Use it when you want to inspect actions before
they happen. Work outside the workspace remains restricted. GitHub Copilot reads workspace files and
runs commands it considers read-only without asking, in every mode; see
[GitHub Copilot](./providers-copilot.md#permission-modes).

**Auto-accept edits** applies file changes without prompting while still asking before other
actions.

**Auto** lets supported providers approve routine actions while still asking about risky ones.
Provider policy decides the exact approval boundary.

**Full access** allows commands and edits without approval prompts. The agent can still stop to ask
a question.

In **Full access**, commands that Codex's dangerous-command check would ask about run without
asking. Codex still asks before network access its managed network settings don't allow, unless
you already allowed commands for the session.

Claude can still ask in **Full access** when its settings disable bypass permissions or require
approval for an action. Dangerous-removal safety checks in bypass mode reject the command with
the original warning. Claude can use a safe rewrite when the warning supplies one; otherwise it
continues without the removal and tells you what it skipped. PowerShell commands Claude can't check
because they contain `using module`, `using assembly`, `#requires`, or `Import-DscResource`, which
can load code, are blocked too.
In **Auto**, if Claude's review or a command rule blocks an action without asking, the thread shows
what was blocked and why. When Claude stops there instead of finding another way, the thread is
marked **Needs you** and does not settle automatically until you open it (a delegated thread still
settles; its parent gets the reason). An action refused by your own hook or a file path rule shows
only as a failed tool call.
While a Claude approval is pending, type a text reply to decline that request and give feedback
directly to the agent that asked, including a subagent. Other pending requests stay unanswered.

Approvals appear inline in the conversation. Approve or reject one and the agent continues from
there.

## Choosing a mode

Use **Full access** for work in a [worktree](./source-control.md#worktrees) or another sandbox you
can throw away.

Use **Supervised** on a repository where an unwanted command is expensive, or the first time you
run an unfamiliar task.

**Auto-accept edits** suits refactors where the edits are the point and you only care about the
shell commands.

Use **Auto** when you want routine work to proceed while retaining provider-supported risk review.

## Availability depends on the provider

T3 Coder maps these product modes to each provider's own approval and sandbox controls. The labels
describe the user experience; the provider-specific implementation can differ.

The menu shows only the modes the selected provider supports. For Claude and Codex, that follows
the workspace's policy: Claude's settings can disable **Full access**, and Codex's configuration
requirements can rule out any mode. If T3 Coder cannot read the policy, it offers only
**Supervised** and **Auto-accept edits**.
A mode the provider cannot run in the current folder, such as **Auto** when the project's Claude
settings turn auto mode off, stays in the menu but disabled, with the reason.

If a selected mode is not supported, the thread runs in the closest supported mode below it (for
example, **Full access** becomes **Auto** when policy disables bypass permissions), and the
composer shows that mode.

Permission mode does not enable features outside the T3 Coder product boundary. T3 Coder does not
expose free-form provider launch flags.
