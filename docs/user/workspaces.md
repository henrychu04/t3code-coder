# Coder workspaces

T3 Coder runs everything inside Linux Coder workspaces. The **Settings → Environments** page
is where you manage domains, sign-ins, workspaces, port forwards, and connection diagnostics.

## Domains and sign-in

Add each Coder deployment you use under **Settings → Environments**. Each domain gets its own
isolated Coder sign-in, so a work deployment and a personal one can stay signed in side by side.
A domain's URL is fixed once saved so that sign-in never reaches another host; add a different
domain as a new one.

Choose **Sign in** and complete the flow in the terminal where `npm start` runs: Coder prints its
login URL and a hidden token prompt there. T3 Coder never asks for, reads, or stores the token —
Coder owns the credential. If a sign-in expires, repeat the same flow.

Provider authentication is separate and remains inside the workspace. See
[Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code](./providers.md) for provider status and sign-in guidance.

## Workspaces

After a domain is signed in, its workspaces appear on the connection page, and you pick one when
you [add a project](./getting-started.md#first-run). You can use several workspaces at once — for
example, one per team or per environment — and the sidebar groups threads by the workspace they
run in.

Each workspace row shows Coder's own status and gives you explicit controls:

- **Start** / **Stop** / **Restart** — lifecycle actions. Starting, restarting, or updating first
  closes the workspace's active sessions and port forwards, then restores the forwards when the
  workspace is back.
- **Update** — appears when a template update is available (**Update available** badge). Updating
  restarts the workspace on the new template.
- **Stop schedules** — while a workspace is starting, T3 Coder shows Coder's idle-stop countdown.
  If your template sets a required stop time, that absolute deadline is shown too; otherwise the
  stop is idle-based and shifts as you use the workspace.

A stopped workspace is never started implicitly. Connecting to it will not wake it up — start it
deliberately.

## Health and latency

The workspace header shows a health card with CPU, memory, and home-disk usage, refreshed about
every ten seconds while the card is open. A latency indicator reflects the current round-trip to
the workspace; if several samples in a row are high, T3 Coder shows a slow-connection warning.

Connection diagnostics — each attempt and phase of preflight, helper install, and connection, with
durations — are listed on the connection page for the current gateway session. This timeline is
kept in memory only and contains no command output.

## Port forwards

A port forward lets a local tool reach a service inside a workspace — a dev server, a database
panel — without any other network path.

Create a rule under **Settings → Environments → Port forwarding** (**Add forward**):

1. Pick the workspace.
2. Choose **TCP** or **UDP**.
3. Enter the local port and the workspace port.

The local side always binds to `127.0.0.1` on your machine — forwards are never reachable from the
network. Each rule runs its own forward process, reports its state (**Starting**, running,
**Stopped**), and can be restarted or removed individually. Saved rules start again when the
gateway starts; a rule that failed stays stopped until you restart it or change its configuration.

A dev server a thread started can also be forwarded from the thread details card's **Servers**
section, which saves the same kind of TCP rule (see [Thread sidebar](thread-sidebar.md)).

Links to `localhost`, `127.0.0.1`, `::1`, `0.0.0.0`, or `[::]` in agent replies and terminals point at the workspace,
not this computer. Opening one uses the workspace's saved TCP rule for that port, starting it again
if it stopped, or saves one the same way, and opens it once the forward is ready, keeping the
link's path and query. If the workspace is not connected, T3 Coder says the address runs on another
machine instead of opening it; if the forward cannot start, it shows why.

## Linked workspaces

A link lets agents in one workspace delegate tasks to another workspace and work on its threads.
It works only while T3 Coder is connected to both workspaces; nothing else connects them.

Under **Settings → Environments → Linked workspaces**, choose **Add link**, then pick the
workspace whose agents act, the workspace they may work in, and an access mode.

A link goes one way. The access mode caps what those agents may do in the other workspace, from
**Read only** to **Full access**; below full access they can change only the work they started
there. An agent lists linked workspaces with `t3_environment_links` and delegates with
`delegate_task`, setting `target.environmentId` to the other workspace. Its task appears in its
own thread, and the work runs as an ordinary thread in the other workspace. Disconnecting that
workspace stops its helper and the work running there; the task waits and reports how that work
ended once the workspace is connected again.

To point an agent at a linked workspace in a message, type `@` and part of the workspace's name in
the composer and pick it. The list shows the connected workspaces the current one links to.

### Moving a thread to a linked workspace

A thread can move to a workspace its workspace links to, with its conversation and its code:
commits you have not pushed, uncommitted edits and new files. A **No project** thread moves with the
files in its folder. Choose **Continue on another
machine…** from the thread's menu or the command palette, then pick the workspace. The thread has
to be idle, and both workspaces have to be connected.

You can also tell the agent to move it. The agent can only ask: a card in the thread lets you pick
the workspace and confirm, or decline. Once you accept, the agent finishes its reply, then the
thread moves and picks up where it said it would. Sending a message before then cancels the move.

A **No project** thread continues in its own new folder under **No project** in the other workspace.
The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files
excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move
stops if the folder contains links, special files, nested Git repositories, or names with colons or
backslashes. If the other workspace treats two names as the same file, the move also stops. In both
cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either
kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out in
the other workspace, that checkout is left alone and the new worktree starts without a branch, on the
thread's commit. The project has to exist in the other workspace already. Ignored files such as `.env` stay
behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives
with its most recent messages. Review comments and terminal excerpts come along
when both workspaces have up-to-date helpers. Outside **No project**, the thread's folder must be a Git repository
with at least one commit. If the other workspace's branch is not checked out there and has commits this one lacks,
the move is refused and nothing changes on either side.

Scheduled tasks that send to the thread stay in the original workspace and turn off the next time
they run. Create them again in the destination workspace.

Commit and push changes inside submodules first. The destination checks them out from their remotes
according to its worktree submodule setting. If that setting is **Skip**, commit any changes to the
parent repository's submodule references or choose another setting before moving. To run Git
submodule commands in the new worktree later, run `git submodule init -- <path>` there first.

Stage renames, copies and deletions of Git LFS files. Commit and push new or changed LFS content
before moving. LFS files inside a submodule cannot move. Other LFS files arrive as pointers.
Downloading their contents requires Git LFS and a trusted LFS endpoint in the destination workspace.
If the agent cannot verify the endpoint, it will ask you to confirm it first.

Let subagents finish or stop them before moving. Their threads stay in the original workspace.
The conversation carries their tasks and last reports, with shorter summaries for older tasks
when space is limited.

For a subagent's separate checkout, the report gives the remote commit if all work missing from
the thread's branch was pushed. Unpushed work travels on a `t3code/moved/…` branch. Its last
commit includes uncommitted changes. If the staged version differed, the preceding commit preserves
it. These branches travel with the thread on later moves. The report lists work left behind, such
as a checkout with unpushed LFS files or one that would put the bundle over 50 MB. If the other
workspace has one of these subagent branches checked out at a different commit, the move is refused.
Switch that worktree to another branch before you try again.

The code travels as a Git bundle, and a **No project** folder as an archive, through T3 Coder on your computer, in memory and one piece at a
time; nothing is written to disk on the way. A move needs a link from this workspace to the other
one, and a **Read only** link cannot take one.

Over a link with less than full access, the thread arrives limited the way that link's delegated
work is: it runs at most in the link's mode, and its agent cannot change your other threads there or
use that workspace's links. **Continue on another machine…** lifts this right after the move, since
T3 Coder is connected to both workspaces. A move you accepted on an agent's card, which waits for its
reply to end, keeps the limit, as does a move whose last step failed: open the thread there and
choose **Make it a normal thread**.

## Data ownership

Repositories, prompts, responses, provider sessions, terminals, checkpoints, project records, and
the application database remain in the workspace. The local profile contains only the non-secret
information needed to reconnect and recreate explicit port-forward rules. The browser keeps the
text of unsent drafts and stashed prompts, but never their images. Coder owns Coder
credentials, and provider credentials remain in the workspace.

## Troubleshooting

**The page says the workspace failed preflight.** Preflight verifies Linux x86-64, Git, Nix, the
managed Node.js runtime, and at least one supported provider. Fix the missing piece in the
workspace and reconnect — the diagnostics timeline shows which check failed and when.

**Codex, Claude Code, GitHub Copilot, Pi, or Kilo Code is missing or not authenticated.** Install or sign in to that provider
in the workspace itself. T3 Coder uses what the workspace provides. The other providers remain
usable when they are ready.

**The connection dropped.** Refresh the browser. Reloading reattaches to the running session; the
helper keeps working while the browser is away. If the underlying Coder SSH process exited, the
next connection reruns preflight and starts a fresh helper automatically.

**Everything shows unavailable.** If workspace status requests fail, T3 Coder marks status as
unavailable rather than showing a stale "running" label. Check that the workspace exists and your
sign-in is current, then reconnect.

**Connections feel slow.** Watch the latency indicator and expand the health card. High round-trip
times to the Coder deployment show up as a slow-connection warning; resource pressure appears in
the CPU and memory graphs.

**A port forward will not start.** Check that the workspace port is actually listening inside the
workspace and the local port is free. A failed forward stays stopped until you restart it
explicitly, so configuration problems never loop in the background.

## Worktree setup scripts

A new worktree records checkout and setup progress in its conversation. Setup scripts run
asynchronously by default. In the project script editor, enable **Wait for it to finish before
the agent starts** to wait instead; this saves `async: false`. The script terminal and completion
status remain available in the setup activity.
After the agent starts, cancelling setup cannot remove its checkout or restart it locally.
