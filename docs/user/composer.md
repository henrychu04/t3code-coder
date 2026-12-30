# Messages and context

Messages can contain up to 120,000 characters. If a draft is longer, T3 Coder keeps it in the
composer and shows how many characters need to be removed. Shorten the draft or split it into
multiple messages, then send again in the same thread.

Pasting 32 KiB or more of text adds that fragment as a text-file attachment so
the agent can inspect it without filling the model context. A smaller paste also
becomes an attachment when inserting it would exceed the message limit. On a
hardware keyboard, use `Cmd+Shift+V` on Apple devices or `Ctrl+Shift+V` elsewhere
to keep a large paste editable in the composer instead.

Pasting plain text while the conversation itself is focused moves that text into the composer.
Paste remains with a terminal, menu, dialog, editor, or other interactive control when one of those
surfaces owns focus.

At phone-sized browser widths, existing threads animate between compact and expanded layouts.
Terminal context and other draft details return when the compact composer is expanded. Pasted
image thumbnails appear above the input; their workspace references are added when the message sends.

You can drag or paste images into the composer. HEIC and HEIF photos are converted to JPEG in
the browser, and photos over the image limit are resized to fit.

Enter sends. In a list or quote, **Shift+Enter** continues it, and Shift+Enter
on an empty line moves out one level, then leaves it; **Tab** nests a list item
under the one above and **Shift+Tab** moves it back out. In a code block, Enter
starts a new line at the current indentation, **Tab** and **Shift+Tab** indent
the selected lines, and a closing ` ``` ` followed by Enter, or two blank lines
at the end, leave the block. **Backspace** at the start of a code block turns it
back into plain lines. Choose the language in a code block's corner to change
it. Very large code blocks are shown without syntax highlighting.

Attach up to 100 images per message. Each image can be up to 10 MiB, with at most 80 MiB of
images in one message. Provider and model limits still apply, including images already in the
conversation.

## Rich text and multiple models

The composer formats supported Markdown as you type. When your cursor is on styled text, its
Markdown shows instead, such as `**bold**`, and the markers edit like any other text: delete them
to remove the style, or change `**` to `*` for italic. The style updates when your cursor leaves.
Some styled text containing or touching literal Markdown characters, such as a bold `path\` or
`2*3`, keeps its styling without showing markers; use formatting shortcuts or turn off rich text to
edit those ranges. Turn off **Rich text composer** in **Settings → Chat** to show formatting
markers literally; that also turns off list continuation and nesting and the wrapping of selected
text. File mentions, skills, images, terminal context, and review comments remain
editable context chips in either mode.

In a new draft, select multiple models to send the same prompt to separate background threads.
Each selected model gets its own new worktree in the current Coder workspace. Select a base branch
before sending. The composer becomes available while those threads finish checkout and setup.
If a send fails, its model selection and prompt can be restored without replacing a newer draft.
When delivery is uncertain, open the reported thread before explicitly allowing a retry.

## Send while the agent is working

Choose **Settings → Chat → Follow-up behavior** to queue new messages for a later turn or
steer the running turn immediately. The setting applies to this browser; already queued messages
keep their place. Queued messages are saved in the workspace and can be edited or removed before
they send. When Enter sends, `Cmd+Enter` on macOS or `Ctrl+Enter` on Windows and
Linux uses the opposite action: it steers when your default is Queue and queues when your default
is Steer. A slash command such as `/compact` or `/context` waits for the current turn to finish,
because a command steered into a turn would replace the agent's task. Sending a queued command now
moves it to the front of the queue. Goal commands are the exception: some can stop the
current turn. If your **Send shortcut** requires `Cmd+Enter` or `Ctrl+Enter`, that shortcut uses your
default follow-up behavior; add **Shift** to use the opposite action. This applies only to
multiline messages when you choose the multiline send option.

Press `Ctrl+Enter` to send the oldest queued message now, outside the terminal and other text
inputs: on macOS also while typing in the composer, and on Windows and Linux when the composer is
empty. `Cmd+Shift+Enter` on macOS or `Ctrl+Shift+Enter` on Windows and Linux works from anywhere
outside the terminal, including while typing in the composer. It steers a running turn that supports
steering, or starts a turn if the agent is stopped. Change `thread.steerQueuedMessage` in **Settings
→ Keybindings** to use another shortcut.

Press `Option+Up` on macOS or `Alt+Up` on Windows and Linux with the cursor at the start of the
composer to edit the most recently queued message. Change `thread.editQueuedMessage` to use another
shortcut.

## Queued messages

The composer shows **Interrupt** while the agent is working and the draft is empty. Adding text or
images replaces it with a send button that shows your
[Follow-up behavior](#send-while-the-agent-is-working): a queue icon for Queue or a steer arrow for
Steer. Click it or press your send shortcut to use that action. Hold `Cmd` on macOS or `Ctrl` on
Windows and Linux to switch the button to the opposite action, then click, or use the opposite-action
shortcut described above.

Queued messages appear at the end of the thread as dashed messages that have not been sent yet.
Each shows its text and any attached images. **Send now** sends a message right away, into the
running turn if there is one. While a turn runs, a slash command moves to the front of the queue
instead. You can also edit or remove it.

If you stop the agent, the workspace helper restarts, or you use **Edit from here** on a turn that
hit a usage limit, queued messages keep their order and are held. Press **Resume** in an empty composer to continue. For stopped runs and usage limits, this
uses the provider's native continuation without sending a new prompt. If the provider does not
support it, send a message to continue instead. If the original request never reached the
provider, Resume sends that request again.

Sending a new message also resumes the queue, unless it steers a turn that is already running. You
can edit or remove held messages without starting them.

If a restart interrupts `/compact` and **Continue threads after restarts** is on, T3 Coder retries
the compaction. Once it succeeds, messages that were waiting for it send in order. Messages you
had already paused stay paused.

The pencil on a queued message opens it in the composer for editing. The original message stays
in the queue until you save, and it is highlighted while you edit. The message's images appear
above the text with a remove control, and new images can be added the usual way. The checkmark
saves the queued message in place; **Cancel** next to it leaves it unchanged. Whatever you
had typed in the composer before starting the edit is restored afterwards. If the queued message
starts or is removed while you are editing, the edit ends: changed content moves into the composer
when it is empty, and is discarded otherwise.

## Quote an assistant response

Select text in an assistant message, an HTML preview in the chat, or an expanded proposed plan and
click **Cite** in the toolbar next to the selection. Click the pencil on the chip to add or edit a comment. Click the chip to
jump back to the source.

Quoted text and comments count toward the message length limit and are preserved when you copy,
paste or stash a prompt.

## Inline context

Review comments and pasted images appear as chips within the prompt alongside file mentions,
skills, and assistant citations. Select a review-comment chip to edit its text or inspect the
selected diff; the annotation in the diff viewer updates with it. Select an image chip to preview
its draft image. Deleting an image chip removes its inline placement; use **Remove** on
the thumbnail to omit the image from the message. If the prompt still references that image,
confirming removal removes both the thumbnail and its references.

In an existing thread, select a file mention to open the current file in **Files**. Skill chips
show their descriptions; **View instructions** opens the skill file in **Files**.

Unsent drafts and stashed prompts, including terminal excerpts, images, and upload IDs, are kept
in browser storage, as on main. Credentials are never saved there.

## Images and files

Paste an image straight into the composer to share it with Codex or Claude. PNG, JPEG, and WebP images up
to 50 MiB are accepted as sources and compressed to at most 10 MiB before upload. Unsupported
image formats and images that cannot meet the upload limit are rejected before sending. The
image is validated, not just renamed, and is stored at a generated path inside the workspace so
the provider can read it.

Attach other files, including videos, the same way, up to 50 MiB each. They upload unchanged to a
generated path in the workspace, and the agent receives that path rather than the file's contents;
attaching a video does not enable native video input. A message holds at most 100 attachments,
with at most 80 MiB of images. You can also attach files to a
[question answer](#files-in-question-answers).

Thumbnails appear above the input with queue and upload percentage indicators. You can keep editing
and pasting images during uploads; Send waits until all images are ready. Retry or remove failed
uploads. Click a thumbnail to open the gallery, or remove an image to cancel or omit it. Click a
file's name to preview it in the browser, or a video to play it in the gallery; previews read the
copy still in browser memory, so a draft restored after a reload offers none. A file chip in a sent
message previews the workspace's copy; select **Load anyway** when it exceeds the preview download
limit. Transfers stay with the originating draft when you switch threads.

Right-click media for save options. Pause a video to choose **Copy video frame**.

When a preview asks for a file password, enter it and select **Unlock**. T3 Coder uses the password
in your browser only. Supported PDF, ZIP, Office, and OpenDocument files can be unlocked. Ebooks
protected by DRM need a compatible reader.

See [Images and screenshots](./images-and-screenshots.md) for the other direction — viewing
screenshots Codex or Claude produces during a turn.

### Files in question answers

When a question accepts a custom answer, choose **Attach files** or paste an image alongside or
instead of typing. The 100-file limit covers the entire set of answers. Each question keeps its own
attachments while you move between questions. Wait for uploads to finish before submitting. The agent
gets the saved paths. Reverting or deleting the thread does not remove the files.

## Pasted API keys

To add a password or key directly, open the attachment menu and choose **Secret…** or type
`/secret`. Enter the value and a name, then choose **Add to message**. This saves it immediately
in a private workspace file and inserts the name and file reference at the cursor. If saving
fails, the unsecured value stays in the open page until you retry, remove it or reload.

Paste one key per line, on its own or as `NAME=value`. Recognized keys appear as chips. Other lines
stay in the draft, so check them before sending. Detection covers common key formats, including
OpenRouter, Anthropic, OpenAI and GitHub. It can miss unfamiliar formats and keys embedded in prose.
Public variables such as `VITE_*` are skipped.

- Select a chip to check the value, rename it or remove it. If two keys have the same name, rename
  one or choose **Replace existing** on the duplicate.
- Choose **Secure key** or **Secure all** to save each key in a private file in the workspace. The
  agent can read the files for about 24 hours. Review your message before sending. It includes the
  names and file references. To switch workspaces, remove those references from the draft and secure
  the keys again in the new workspace.
- **Paste as is** puts the full key in your draft after confirmation. **Ctrl+Shift+V**
  (**Cmd+Shift+V** on macOS) skips detection entirely.
- If the agent is asking for a secret, pasting a single key fills an empty hidden field on that
  request. You still choose whether to save it.
- If a question requires a minimum number of selections, pasted keys stay in your thread draft.
  Review them after you answer the question.

Until you secure them, pasted keys exist only in the open page: a reload drops them.

## Terminal context

To give Claude the output of something you just ran, attach it from the terminal as context. The
composer shows attached terminal output as an inline chip, so you can review, move, or remove
it before sending.

## Commands and skills

Type `/` to open the command menu. Commands and skills discovered in the workspace appear here —
built-in Claude commands such as `/compact` as well as commands your project defines. Type `$` to
find and add a skill.

Type `:skill-name` to use the same skill picker as a text expander. Choosing a skill inserts its
instructions into your draft, without the YAML metadata. Edit or remove the text before sending;
the skill file stays available for reuse. Unreadable or truncated files leave your draft unchanged.
Kilo Code's skills are only available with `$`.

After you add or change skills, plugins, or MCP servers in the workspace, use **Restart agent
session** in the command palette. The conversation continues, and your next message starts the
agent again with the new setup.

## Recall a sent prompt

Press `ArrowUp` in an empty composer to recall the last prompt sent in this thread. Press it
again to go further back, and `ArrowDown` to move forward. Moving past the newest prompt clears
the composer. Older prompts load as you reach them. Recall restores prompt text along with thread
and workspace mentions, not pasted images, terminal context, or appended review comments. Pending
questions, approvals, and attached terminal context keep their normal keyboard behavior.

In an unedited recalled prompt, recall works from the first visual line with `ArrowUp` or the
last visual line with `ArrowDown`, including wrapped lines. Elsewhere the keys move the caret.
Editing a recalled prompt turns it into a normal draft. Recall is derived from conversation
messages; it does not keep a separate prompt-history store in the browser.

## Suggested next prompt

After a turn completes, the empty composer shows a predicted next message for providers that support
it. This is on by default; turn it off with **Suggest next prompt** in **Settings → Threads**. Each workspace
keeps its own setting. Press `Tab` or `Right Arrow` to fill it in, then edit
or send it, or press `Escape` to dismiss it. Each suggestion is one extra request that reuses the
turn's prompt cache, so it uses a little of your plan's usage. Predictions never run tools. Codex
needs version 0.165 or later in the workspace. Open threads may need a restart to pick up a change
to the setting.

## Edit an earlier prompt

Choose **Edit from here** beneath a sent message to rewind to before that message. Choose
**Revert and keep changes** to leave workspace files as they are, or **Revert files too** to put
the workspace back to its checkpoint from before that message. That also undoes edits you made
yourself. File restore is only offered for threads running in a worktree, and
it is refused when another thread or agent session also uses that directory, a folder inside it,
or a folder that contains it, since restoring would erase their changes. Completed subagents
belonging to the reverting thread do not block restoring that same worktree, provided they have no
queued or active work, pending requests, or background tasks. Project-directory threads
rewind conversation history only. The selected prompt and its pasted images return to the composer
for editing and resending, below any unsent draft.

Rewind removes the selected message and later conversation from the active thread and provider
history. It does not undo external actions or separate provider memory. The action is available
only when the provider supports rewind.

## Prompt stash

Press `mod+s` to stash the current draft and start a clean composer. When the composer is empty and
the stash contains exactly one entry, the same shortcut restores it directly; otherwise restore an
entry from the stash menu. This is useful when a long prompt is blocked on something else — stash
it, ask your question, then bring it back.

The stash is per-browser and holds up to 100 prompts. Its text, including terminal excerpts, survives
a reload in browser storage, and so do its pasted images, which take up most of that storage. When
the stash is full, stashing leaves the composer as it is; restore or delete a stash to make room.
Stashes are never discarded automatically. Wait for uploads to finish before stashing. Restoring an entry into another workspace uploads
its pasted images to that workspace before sending. Legacy file links
remain workspace-specific and show a warning when restored elsewhere.

## Model and mode

The model picker in the composer sets the model for the thread; open it with `mod+shift+m`. When
the picker is open, `mod+1` through `mod+9` jump straight to a model. The permission mode control
sits next to it — see [Permission modes](./permission-modes.md).

To rename a built-in model on every client, edit the workspace's `~/.t3-coder/userdata/settings.json`.
Add a custom model entry with the built-in model ID and a new name under that provider instance:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Model defaults

New threads use the project's default model, or the workspace's if the project has none or its
provider is turned off. Set either in **Settings → Threads**. With no default set, new threads
reuse the current thread's model or your last pick. If there is nothing to reuse, T3 Coder chooses
a model automatically. T3 Coder also remembers the options you last used with a model. Creating a
project does not set a project model default.

Only explicitly chosen model options are sent. Leaving reasoning level or service tier unset uses
the provider’s own configuration in the workspace.

## Context window

Turn on **Context window** in **Settings → Appearance → Thread details** to see context usage in
the thread details card. It appears once the provider reports usage and shows how much of the
selected provider's context window the conversation uses. As Codex or Claude threads grow old and
large, T3 Coder offers to compact the conversation into a summary before you continue.
Compaction runs through the workspace provider session, summarizes history without changing the
model's context window, and remains visible in the conversation even when it is the only activity
in that turn.

Send `/compact` in an existing conversation to reduce context usage when the provider supports it.

Send `/fork` on its own to open a new thread with the conversation through the last completed agent
reply.

Send `/clear` on its own, or pick it from the slash menu, to start a fresh session
in the same thread. Your next message goes to a new provider session that doesn't see the
earlier messages, and the thread marks where it began with **New session**.
Earlier messages and diffs stay in the thread. Dismiss the notice above the
composer to keep the current session instead.

**Compact idle threads** in **Settings > General** controls idle Claude threads over 200,000
tokens. Each Claude provider's settings can override it:

- **When you return** is the default. When you return to a large thread after Claude's prompt cache
  expires, a **Compact** chip with the thread's token count shows next to the send button. While it
  is on, Enter summarizes the history first, then sends your message. Click the chip to switch it to
  **Full** and keep the full history for that message.
- **Before the cache expires (beta)** compacts an idle thread shortly before its prompt cache
  expires, so coming back does not reprocess the whole conversation. The compaction appears in the
  thread as a `/compact` turn sent by T3 Coder.
- **Never** skips idle compaction and Claude's resume prompt. You can still compact by hand.

A scheduled task that continues the same thread compacts right after its run when its next run comes
after the cache expires. **Never** turns this off.

The cache lasts about an hour on a Claude subscription and 5 minutes with an API key, Bedrock, or
Vertex.

## Switch providers

When you switch providers mid-thread, continue after a portable restart, or fork a thread the
provider cannot resume natively, the new session gets selected history that prioritizes the original
request and recent turns, with line comments and terminal excerpts. It can retrieve older messages.
Attachments and reasoning traces don't transfer. Repeat essential constraints and reattach files.

If the history does not fit the new model, T3 Coder starts a fresh session with less of it. If your
request and attachments alone exceed the model's window, shorten the message or choose a
larger-context model. Set `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` in the workspace to change the initial
allowance (default 16,000 tokens, range 1,024–64,000).

## Activity log

Expand a step to inspect commands and output or **Open diff**. Under **Settings → Chat → Tool calls
in chat**, hide successful calls or all calls, or select **Zen** to hide intermediate messages too.
Approvals, questions and errors remain visible, and opening Find shows hidden messages for a while.

**Settings → Chat → Screen reader announcements** reads progress: status only, status and messages,
or everything. Reasoning text is never read. **Screen reader window title** puts the thread's status,
title and project in the window title, which is visible on shared screens.

## Response streaming

Under **Settings → Threads → Response streaming**, choose **Completed turn**, **Completed paragraphs**, or
**Live tokens**. Completed paragraphs is the default and also waits for complete code blocks.
Projects can override this preference on their settings page. The former legacy-token-streaming
switch is replaced by this setting; upgrading starts in paragraph mode unless the new setting
has already been chosen.

Questions and text answers appear together in the work log, at the question's original position.
Expand the row to read the full question and answer; unanswered questions are marked accordingly.

## Inline context and merge requests

Terminal excerpts, review comments, images, and long pasted text appear as chips inside your
message. Type around them, move them within the composer, or delete them like a character. Undo
restores removed context. Select a terminal chip to read its captured output. Image chips show
size and upload progress; review-comment chips show formatted comments and highlighted source. Existing drafts keep their saved context when opened in the rich-text
editor. Large pasted text stays inline prompt content; it does not create a file attachment.

Type `#` to browse recent GitLab merge requests in the current project's repository. Merge requests
linked to the thread are included from any repository and listed first, after any exact number
match. Add digits to match any part of a merge-request number. A complete number is also looked up directly, so
older merge requests can be found outside the recent list. Add a single word, such as `#login`,
to search by text.

A merge-request chip shows its number and the state captured when you attached it: open, draft,
merged, or closed. Hover to inspect the captured title and branches. Select it to open the
merge request in T3 Coder. The captured details remain part of the message after sending.

Another thread can be context too. Type `@` followed by part of its title to pick one from the same
workspace, or drag a thread out of the sidebar and drop it on the composer; a multi-selection drops
together. **Copy thread** copies a link to the thread that pastes into a composer as its chip.
The chip shows the thread's current title and opens it when selected. Your prompt only
carries a reference: the agent reads the thread's history on demand, so attaching a long thread
costs nothing until the agent looks. Attaching a thread does not change it, and the agent cannot
send messages to it unless you ask.

Dropping a thread from another workspace attaches a saved transcript file. The source workspace
must be connected. The transcript includes the visible history and saved text context at the time
of the drop; later messages and the contents of attached files are not copied. The agent can read
the saved transcript after the source disconnects. Normal file attachment limits apply.

Type `@` and part of a project name to insert its folder path. Projects in the thread's workspace
appear with their full paths, even outside the current one. This references the folder without
changing the thread's workspace; the agent's file access rules still apply.

Type `@` and part of a model or provider name, such as `@opus`, to name that model for the
agent, for example when delegating. It does not change the thread's model. Join words with
`:`, `/` or `-`, as in `@opus:codex`.

## Run shell code blocks

Completed shell code blocks in agent messages offer **Run**. It opens a terminal in the thread's
workspace folder and runs the command there. Code never runs until you choose this action.
