# GitHub Copilot

T3 Coder uses the [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli) installed in your Coder workspace, with the login or models it already has. It never installs the CLI or asks for its credentials, and updates it only when you choose to.

## Set up GitHub Copilot

1. Install the CLI in the Coder workspace, usually through its template, so `copilot` is on the workspace's `PATH`.
2. If Copilot is not signed in there yet, run `copilot login` in a workspace terminal, or `copilot login --host https://<company>.ghe.com` for Enterprise Cloud.
3. Open **Settings → Providers → Add provider**, choose **GitHub Copilot**, and select **Add provider**. Set **Advanced → Command** first if `copilot` is not on `PATH`. If GitHub Copilot is already listed, turn it on there.

## Sign in and switch accounts

T3 Coder has no Copilot sign-in, sign-out, or account switch. Use the Copilot CLI in a workspace terminal, then refresh the provider.

- If you are signed in to the GitHub CLI (`gh`) in the workspace, Copilot can use that login.
- Copilot uses `COPILOT_GITHUB_TOKEN` from the workspace environment. T3 Coder does not pass `GH_TOKEN` or `GITHUB_TOKEN` on, because workspaces set those for other tools. `COPILOT_GH_HOST`, `GH_HOST` and `COPILOT_HOME` apply as they do in the CLI.

## Models and context window

Select a larger context explicitly if it costs more. For custom models edit the Copilot CLI's `providers.json` in the workspace and refresh status; they work without signing in to GitHub. `COPILOT_PROVIDER_*` variables in the workspace environment override that file. **Copilot Fusion** lets Copilot choose models at the **Effort Level** you pick; accounts without it see **Auto**. Pick a custom agent from `.github/agents` using **Agent**. The thread's model wins. T3 Coder shows context and token use, not your plan's allowances or costs.

## Permission modes

- **Supervised**: Asks before edits and commands. Copilot reads files in the workspace, and runs commands it considers read-only, without asking.
- **Auto-accept edits**: Accepts edits inside the thread's folders and asks for the rest.
- **Auto**: Copilot reviews its own actions and asks about the ones it is unsure of.
- **Full access**: Runs without approval prompts, except for the few actions Copilot still asks about.

Declining an action does not end the turn. Copilot is told you declined and carries on without it. Use **Stop** to end the turn.

Company policies and sandbox escapes can still require approval in Full access. Project hooks, language servers and project MCP servers can run in Full access or after trusting the repository in Copilot CLI. Review them before granting trust.

**Stop** ends background agents. Close a conversation in the Copilot CLI before resuming it here.

T3 Coder follows the CLI's own `settings.json` in the workspace, such as its sandbox, URLs, and disabled skills. Changes apply on the first message after the current turn and its background work finish. If one of Copilot's MCP servers needs a sign-in, do it in the Copilot CLI. T3 tools need no MCP server, so a policy that blocks MCP servers does not affect them.

A follow-up joins the running turn. **Resume** continues a stopped turn where it left off. Interrupting with a new message leaves background commands and agents running.
