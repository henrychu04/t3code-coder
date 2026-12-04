# Terminal

## Choose a shell

Set `T3CODE_TERMINAL_SHELL` in the Coder workspace's login environment, for example in
`~/.profile`, to choose the executable used for new terminals. Use an executable name or its full
path, without surrounding quotes or command-line arguments. An unset or blank value keeps the
default. If the executable cannot be started, T3 Coder tries its usual fallback shells.

The T3 Coder helper reads the variable when it starts, so disconnect and reconnect the workspace
after changing it, then create a new terminal. It does not change provider-run commands or the
shell used by automatic project setup and settle scripts.

## Terminal history

Each terminal keeps up to 5,000 lines and 8 MiB of scrollback in its workspace. T3 Coder removes the oldest output when either limit is reached. A long
line can be shortened at the start. New terminal output is not truncated.

These limits apply when you reconnect and when T3 Coder restores saved terminal
history. The browser can show less scrollback than the workspace keeps. After a short disconnect,
the terminal resumes from the output it missed instead of reloading its history.

Use Shift+PageUp and Shift+PageDown to read scrollback
without leaving terminal input. Ctrl+Shift+Home and Ctrl+Shift+End jump to the
start and latest output; use Cmd instead of Ctrl on macOS. Full-screen terminal
programs keep these navigation keys.

To copy all retained output, choose Select all in the terminal's context menu,
then copy. Cmd+A on macOS and Ctrl+Shift+A elsewhere select the same output.
Ctrl+A still moves to the beginning of shell input on Windows and Linux.
Jump to latest in the context menu returns to the current output.

While a terminal is focused, use `Cmd+Shift+]` for the next terminal and `Cmd+Shift+[` for
the previous one on macOS. On Windows and Linux, use `Ctrl+Alt+]` and `Ctrl+Alt+[`. Cycling
wraps through tabs and split panes in the focused drawer or right panel. Rebind these
shortcuts in Settings > Keybindings.

On iPhone and iPad, long-press the terminal to paste or to choose Select Text.
Select Text shows the visible output, where you can copy text or tap a link.

## fish

T3 Coder starts fish with `no-query-term`, avoiding startup waits for terminal
replies. This disables optional fish features that depend on those replies.
T3 Coder's exported `fish_features` also hides any universal flags you set with
`set -U fish_features`.

To preserve those flags or enable queries with `query-term`, include them in
`fish_features` in the workspace environment that T3 Coder's helper starts in.
Enabling queries can restore the startup wait.
