# Projects with several repositories

A single T3 Coder project can span multiple Git repositories so one thread can read and edit all of them. This supports:

- A plain folder containing multiple repositories (e.g. `shop/api` and `shop/web`)
- A repository paired with external sibling repositories anywhere in the workspace
- A repository with Git submodules

The project folder itself does not need to be a Git repository.

## Discovery and configuration

T3 Coder automatically discovers every Git repository inside the project folder—one level down, plus one level deeper inside non-repo folders (such as `src/` or `packages/`). Cloned or deleted repos update automatically; worktrees of other repos are ignored. View covered repos in **Settings → Projects → Repositories**.

- **Add external folders**: Use **Add folder** in **Settings → Projects → Repositories**, or import entries from a `.code-workspace` file. Added folders are per workspace (up to 128 folders per project); removing one never deletes files.
- **Ignore a repository**: Add relative paths to `t3.json` in the project folder (applies in every workspace):

```json
{
  "ignoreRepositories": ["vendor/big"]
}
```

- **Submodules**: Checked out automatically when creating a worktree. If checkout fails, run `git submodule update --init` in the thread folder. Modified submodules appear as their own repository for diffs and Git actions, while the parent shows the updated pin.

## Review, commit, and open merge requests

- **Turn diffs**: Each turn groups changed files by repository. In the Diff pane, **Uncommitted**, **Changes**, and **Commits** read one repository at a time via the repository picker. See [Reviewing changes](./source-control.md#reviewing-changes).
- To commit, push, or open a merge request, [turn on Git actions](./source-control.md#show-git-actions) and expand a repository in the thread details panel. If the list is hidden, turn on **Repositories** too. Use **Other repositories…** to include untouched repos. Merge requests link under their own repository.

## Worktree threads

**New worktree** creates a thread folder matching the project layout, giving each selected repository its own worktree on the thread's branch.

- Choose repositories from the repositories control next to the workspace picker before sending (all repos are selected by default when there are 8 or fewer; none when more; repos with no commits are excluded).
- Add more repositories to a running thread from **Other repositories…** in the thread details panel.
- Each repository branches from the thread's base branch if it has one, otherwise its own default branch.
- In a plain project folder, files outside repositories are linked (shared) rather than copied—editing them affects all threads.

### Custom worktree layout

For custom workspace generation (e.g., per-thread build dirs or submodule setup), declare `worktreeLayout` in the project folder's `t3.json`:

```json
{
  "worktreeLayout": {
    "create": "./scripts/new-workspace.sh",
    "remove": "./scripts/remove-workspace.sh"
  }
}
```

`create` runs in the project folder (10-minute timeout, serialized per project) with these environment variables:

| Variable                   | Value                                         |
| -------------------------- | --------------------------------------------- |
| `T3_PROJECT_ROOT`          | The project folder.                           |
| `T3_WORKTREE_ROOT`         | Empty folder to populate for this thread.     |
| `T3_WORKTREE_PROJECT_PATH` | Target path for the project folder inside it. |
| `T3_WORKTREE_BRANCH`       | The thread's branch name.                     |
| `T3_WORKTREE_BASE`         | Base branch, or empty if none.                |
| `T3_WORKTREE_REPOSITORIES` | Selected repositories, one path per line.     |

Requirements for layout scripts:

- Create linked worktrees on `T3_WORKTREE_BRANCH` via `git worktree add` (clones or other branches are rejected).
- `create` must be idempotent (if re-run when a folder is missing, check out the existing branch). Failed `create` runs roll back created checkouts.
- `remove` (optional) runs before T3 Coder cleans up and should handle partially missing folders and delete generated files.

Example (`sh` in the workspace) for a single repo that also initializes submodules:

```json
{
  "worktreeLayout": {
    "create": "(git worktree add \"$T3_WORKTREE_PROJECT_PATH\" \"$T3_WORKTREE_BRANCH\" 2>/dev/null || git worktree add -b \"$T3_WORKTREE_BRANCH\" \"$T3_WORKTREE_PROJECT_PATH\" ${T3_WORKTREE_BASE:-HEAD}) && git -C \"$T3_WORKTREE_PROJECT_PATH\" submodule update --init"
  }
}
```

#### Command approval and security

T3 Coder prompts you to approve the exact `create` and `remove` command strings before running them (manage approvals in **Settings → Projects → Worktree layout**). Approvals are stored in the workspace, not in the repository, and invalidated if the command string in `t3.json` changes.

- Unapproved commands block worktree creation from scheduled tasks and agents.
- Agents can never approve commands and must be in **Full access** to trigger `worktreeLayout` or worktree-creation setup scripts.
- A thread started through a [linked workspace](./workspaces.md#linked-workspaces) whose link is below full access gets no worktree in a project that declares a layout, and its cleanup leaves `remove` out.

## Rewind and limits

- **Rewind**: Restores every repository with an earlier snapshot. Plain-folder files outside repositories and repositories with no earlier snapshot keep their current contents (the rewind reports any skipped repos).
- **Limits**: Git actions run one repository at a time; only the project folder's `t3.json` is read.
