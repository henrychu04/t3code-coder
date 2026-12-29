# GitHub Copilot

T3 Coder can use the [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli)
installed in your Coder workspace, with the login or models that CLI already has. The CLI runs only
in the workspace; T3 Coder never installs it or asks for its credentials, and
updates it only when you choose to.

## Set up GitHub Copilot

1. Install the CLI in the Coder workspace, usually through its template, so `copilot` is on the
   workspace's `PATH`.
2. If Copilot is not signed in there yet, sign in from a workspace terminal (see below).
3. Open **Settings → Providers → Add provider**, choose **GitHub Copilot**, and select **Add
   provider**. Set **Advanced → Command** first if `copilot` is not on `PATH`. If GitHub Copilot is
   already listed, turn it on there.

## Sign in

T3 Coder uses the login Copilot already has in the workspace, and has no Copilot sign-in, sign-out,
or account switch of its own. If Copilot works in a workspace terminal, it works in T3 Coder,
including GitHub Enterprise Cloud accounts on their own `ghe.com` address.

- **Copilot login**: Run `copilot login` in a workspace terminal, then refresh the provider. If your
  company signs in on its own `ghe.com` address, run `copilot login --host https://<company>.ghe.com`.
- **GitHub CLI login**: If you are signed in to the GitHub CLI (`gh`) in the workspace, Copilot can
  use that login.
- **Token**: Copilot uses `COPILOT_GITHUB_TOKEN` when it is set in the workspace environment. T3
  Coder does not pass `GH_TOKEN` or `GITHUB_TOKEN` on to Copilot, because workspaces set those for
  other tools.
- **Host and folder**: `COPILOT_GH_HOST`, `GH_HOST`, and `COPILOT_HOME` from the workspace
  environment apply as they do in the CLI.

To sign out or change accounts, use the Copilot CLI in a workspace terminal and refresh the
provider.

## Models and context window

- **Models**: Listed from your Copilot account. **Copilot Fusion** lets Copilot choose models for
  each task, at the **Effort Level** you pick from those in your plan. Accounts without Fusion see
  **Auto** instead. Models your organization has turned off are hidden. What GitHub says about a
  model, such as how long its maker keeps your data or when it retires, shows under its name.
- **Your own models**: Models you add to the Copilot CLI's `providers.json` in the workspace appear
  too, as `provider/model`. Refresh the provider after you edit the file. A model you set with the
  CLI's `COPILOT_PROVIDER_*` variables in the workspace environment appears as `custom/model`, and
  replaces the ones in `providers.json` as it does in the CLI. Your own models work without signing
  in to GitHub.
- **Context window**: Models use their larger window when it costs the same per token as the
  standard one. Where it costs more, T3 Coder uses it only when you pick it.
- **Custom agents**: Your own Copilot agents and those in the project's `.github/agents` appear
  under **Agent** in the model picker. The thread keeps the model you picked, even if the agent
  names another one.

T3 Coder shows each thread's context and token use, but not your Copilot plan's allowances or costs.

## Permission modes

- **Supervised**: Asks before edits and commands. Copilot reads files in the workspace, and runs
  commands it considers read-only, without asking.
- **Auto-accept edits**: Accepts edits inside the thread's folders and asks for the rest.
- **Auto**: Copilot reviews its own actions and asks about the ones it is unsure of.
- **Full access**: Runs without approval prompts, except for the few actions Copilot still asks
  about.

Declining an action does not end the turn. Copilot is told you declined and carries on without it.
Use **Stop** to end the turn.

### Your Copilot settings

T3 Coder follows the Copilot CLI's own `settings.json` in the workspace: its sandbox, allowed and
blocked URLs, disabled skills, extra skill folders, memory, image generation, and co-author line.
Changes apply on the first message you send after the current turn and any background commands and
agents finish. Use **Stop** to end that work sooner.

- **Sandbox**: When Copilot needs to run a command outside its sandbox, it asks first, even in
  **Full access**.
- **A project's own commands**: Hooks in `.github/hooks`, language servers in `.github/lsp.json`,
  and MCP servers in the project's agent files run in **Full access**, or in any mode if you have
  trusted the repository's root folder in the Copilot CLI. Otherwise the project's agents still
  work, without those servers.

### Company policies

If your company manages Copilot, its
[managed settings](https://docs.github.com/en/copilot/how-tos/administer-copilot/manage-for-enterprise/use-managed-settings/deploy-managed-settings)
apply in every permission mode, as they do in the Copilot CLI. Commands your company blocks do not
run. When it sets command rules or turns off automatic approval, **Full access** can still ask
before running commands.

## Work with threads

- **Steering**: A follow-up joins the running turn. If a command is running, Copilot moves it to the
  background and keeps it going.
- **Background agents**: When an agent Copilot left running finishes, its result arrives as a new
  turn. **Stop** also ends those agents.
- **Fork, rewind, and `/compact`** are supported. Add instructions after `/compact` to say what the
  summary should keep.
- **Background commands**: A command Copilot leaves running keeps updating its output in the thread
  after the turn ends.
- **Stop and resume**: **Resume** continues a stopped turn where it left off. Interrupting with a
  new message leaves background commands and agents running.
- **Skills and commands**: Copilot's own skills appear in the composer's `$` menu. `/review`,
  `/security-review`, `/research`, `/rubber-duck`, and `/init` work as they do in the Copilot CLI.
- **`/init suppress`**: Turns off `/init` suggestions in the current folder. The command itself
  sends no prompt to the model. If you press **Stop** before Copilot replies, the change may still
  take effect; it is safe to send the command again to confirm.
- **T3 tools**: Copilot can use T3 tools, such as delegated tasks and scheduled work, through the
  thread's T3 tool command. No MCP server is involved, so a policy that blocks MCP servers does not
  affect them.
- **MCP servers**: Copilot loads the servers from its own config. If one needs you to sign in, do it
  in the Copilot CLI in the workspace.
- **Copilot in the terminal**: If you continue the same conversation in the Copilot CLI, close it
  there before you send another message in T3 Coder.
- **Images**: Images Copilot generates appear in its reply.
- **Text generation**: Copilot can write thread titles, commit messages, and merge request
  descriptions. Each one counts against your Copilot plan.
