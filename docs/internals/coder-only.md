# How T3 Coder keeps work in Coder

> This is a maintainer and reviewer reference. For the user-facing explanation, start with
> [Coder workspaces](../user/workspaces.md) and [Product decisions and upstream
> differences](../product-differences.md).
> To merge upstream, follow the [upstream sync checklist](sync.md).

T3 Coder runs its browser interface on the developer's computer while repository, Codex, Claude,
Pi, Kilo Code, terminal, checkpoint, and durable orchestration work stays inside Linux Coder workspaces. The
laptop runs only the loopback gateway, the Coder CLI, and a browser; `AGENTS.md` lists the
boundaries, and this document records how the code keeps them and where it departs from upstream.

## Runtime boundary

The local process is a Node gateway that binds to an IPv4 loopback port and serves the web client to
a browser opened by the user. It reuses the port saved in `gateway-port` beside `config.json` when
that port is free, so browser storage keeps one origin across restarts; otherwise it binds an
ephemeral port and saves that. It stores only non-secret Coder deployment URLs, workspace targets,
structured port-forward rules, an optional Coder executable path, and the last gateway port. A
composer attachment stays in gateway memory while it is streamed to the workspace and is never
written to local disk by the gateway. The browser may store and cache what upstream does, except
credentials. Browser UI preferences
such as theme and panel size may use browser storage; as on main, `uiStateStore` keeps sidebar
project expansion, order, and scope, thread visit times, and the last merge method there, and session storage holds main's one-reload guard for stale split chunks
(`lib/chunkReloadGuard.ts`). As on main, `worktreeRepositoryChoiceStore.ts` keeps each multi-repo
project's chosen workspace repositories and base branch (#35925), and
`connection/threadTriageOutboxStore.ts` keeps settle and snooze requests made while a workspace is
offline (`t3code:thread-triage-outbox`, #24917) until they reach it. As on main, merge request
review comment drafts and summaries (`t3code:pull-request-review-drafts:v1`, #42090) and the
Workflows question-kind filter (`t3code:workflows:question-kind`) are kept there, and session
storage holds dismissed app-modal entries (`t3code:dismissed-app-modal-entries`, #48040) and a side
chat's unconfirmed fork (`t3code.side-chat-unconfirmed-fork.<environmentId>.<threadId>`, #47803). As on main, composer drafts and prompt stashes keep their text,
images, and upload ids in browser storage, and IndexedDB caches each
environment's shell, settled thread snapshots, server config, full branch lists, merge request
query results, and skill names so a reload renders before the workspace answers. The workspace
remains the source of truth. Open Files tabs, editor state, and provider sessions are memory-only.
Each active workspace accepts one loopback WebSocket at a time. The workspace helper can outlive
that browser connection, so the gateway treats every accepted WebSocket as a distinct RPC session:
it translates browser-local request IDs to helper-lifetime unique IDs, restores the browser IDs on
responses, and interrupts every still-active request when the session detaches. A browser `Eof`
ends only that logical session and is not forwarded to the helper. If interrupted requests do not
terminate within five seconds, the gateway closes the helper instead of retaining unowned work.
The gateway translates frame-delimited browser RPC into newline-delimited helper RPC and does not
persist those application messages. While the helper's stdin is backed up, the gateway stops reading
browser frames until it drains, so a slow helper pushes back instead of growing gateway memory.

The browser estimates workspace latency by timing `server.probe` RPC round-trips over the
workspace's existing WebSocket session, so a sample covers the whole path the user's input takes:
browser, loopback gateway, and workspace helper. Sampling is adaptive — every five seconds per
connected workspace, every second after a high sample until the connection reads fast again — and
pauses while the browser tab is hidden, so no probe traffic occurs in the background. At most one
probe is in flight per workspace. The browser retains the last sample with a stale marker when
probes stop succeeding and shows a slow-connection warning only after consecutive high-latency
samples. The gateway exposes no latency endpoint and starts no ping process of its own.

The header's workspace health card shows Coder's workspace health from the status loop's
`coder list --output json`. While the card is open, the browser asks the connected helper for
CPU, memory, and home-disk usage every ten seconds over its existing RPC connection
(`coder.workspaceResourceUsage`). The helper runs Coder's `coder stat` commands in the workspace
and accepts only their fixed JSON result shape, so the laptop starts no process for it. Nothing
samples resources while the card is closed.

For every connected workspace, the gateway starts one foreground process through the authenticated
Coder CLI. The process runs a version-matched helper in the Linux workspace and carries T3's Effect
RPC envelopes as newline-delimited JSON over stdin and stdout. The helper has no HTTP server,
WebSocket server, or other listening socket. Closing the Coder connection stops the helper and any
active turn: the gateway sends the helper the gateway-only `coder.helper.shutdown` request, so the
helper exits and `coder ssh` closes its session itself (Coder's remote PTY never delivers
end-of-file, and on Windows a signal force-stops `coder.exe`), then escalates to SIGTERM and SIGKILL
one grace period apart (`packages/coder-cli/src/processTermination.ts`, shared by every Coder
child process). The helper launch switches the remote PTY to raw mode before its ready line and
reports a preflight failure if `stty` cannot. Reloading or temporarily disconnecting the browser does not stop the helper; the
gateway keeps it attached and reconnects the loopback WebSocket. If the helper or Coder SSH process
exits, the next browser connection runs preflight again and starts a fresh foreground helper.
Shell and thread subscriptions use upstream's optional `requestCompletionMarker` negotiation.
The helper advertises `shellResumeCompletionMarker`, `threadResumeCompletionMarker`, and
`threadSnapshotPagination`, and the browser requests the corresponding `synchronized` items.
Restored data stays in `synchronizing` state until the marker arrives, except for upstream's warm
resume behavior: a recently viewed live thread renders its retained snapshot immediately and only
shows synchronization progress if replay changes its contents. The marker follows buffered live
events accumulated during snapshot or replay loading. The browser and helper are built from the
same checkout, and the gateway requires the helper's exact protocol version
(`CODER_HELPER_PROTOCOL_VERSION`; version 3 adds the gateway hub methods and version 5 its
transfers, with the pending attachment id required since version 6; see the linked-environments entry).

Live shell and thread subscriptions are bounded (`LiveStreamBudget.ts`), including batches awaiting
an RPC acknowledgement; overflow detaches that live source, and reconnect uses the existing
snapshot/replay and synchronization marker. Idle thread snapshots follow upstream's resume-snapshot
design with Coder's entry and size cap (`threadRetention.ts`), sized from string lengths so
navigating away never serializes large message bodies. Terminal attaches resume from an event
sequence when the helper's replay window still covers the gap. Thread snapshots and older pages
target bounded encoded sizes but always keep the newest requested turn; older pages use a unary
RPC on the existing connection. Review file snapshots stay in bounded helper memory
(`ReviewService.ts`) and are fetched only when the diff renderer expands omitted context; a file
above the expansion limit returns a typed `tooLarge` outcome rather than an RPC failure. GitLab
merge-request diffs are paged by file below the `CODER_RPC_FRAME_MAX_BYTES` frame. Migration
049 stores manual active-thread order in the workspace.

Branch-to-merge-request discovery is workspace-owned. The helper discovers GitLab MR links at
startup, after relevant thread changes, and periodically without an open browser. It uses the
existing repository-scoped GitManager cache and glab-backed MR service, verifies both the
branch and project repository identity before saving, and rejects updates after the lookup inputs
change. Migration 048 adds the branch MR projection independently of explicit links. Migration 050 adds
multiple explicit MR links. Link commands validate
the URL and its host against workspace GitLab metadata at the helper RPC boundary. The helper
refreshes link snapshots and serves linked-thread lookups over the existing stdio connection.
Recent MR summaries are cached beneath the workspace provider-status cache directory. Background summary reads
are upstream's: one merge request detail read each. Settled-thread
backfill has a bounded retry count. Inactivity settlement does not wait for an MR lookup.

Agents reach upstream's T3 toolkits over a workspace file bridge instead of MCP, because work
Claude Code and Codex policies block custom MCP servers. Each provider
session credential from upstream's `McpSessionRegistry` is a private directory under the temporary
directory, named `t3-tools-<hash>` from the environment and thread ids, holding a standalone CLI
(run with the helper's pinned Node runtime) and a read-only tool catalog; no socket, listener, or
MCP server is opened. The CLI writes one request per call into its own call directory,
and the helper runs the named tool through upstream's toolkit handlers with the credential's
thread identity, never one the agent supplies. Plan-mode threads may call only tools upstream marks
read-only. Requests and responses are bounded (`FileBridge.ts`). A call that outlives the inline
budget answers with a `bridge-job:` task id that `task_status` resolves, so long tools never depend
on a provider's shell timeout; the number of such calls per thread and the retention of unread
results are bounded (`T3ToolBridge.ts`). Upstream's lifecycle owns the bridges: credentials are reused across turns and
revoked, which deletes the directory, when the session is released, the thread is archived or
deleted, or the helper stops. The thread's next credential recreates the same directory, so a
command in the agent's history keeps working after its session rotates. Each bridge marks the
directory as its own and, once another helper in the workspace recreates it (the mark differs or
is gone), stops serving and leaves it in place; a call directory a killed CLI left behind is
removed once it is older than `STALE_CALL_MS`. If a bridge cannot be
created, turns run without T3 tools. Workspace processes run as the same OS user; these
directories are not an isolation boundary between mutually untrusted agents.

The bridge carries upstream's orchestrator, thread, attachment, project, environment, worktree,
pull-request, and `html_render` toolkits. The pull-request tools accept only merge requests on a
GitLab host that a workspace project uses; project clones go through the same GitLab-only repository
service as the browser. With no HTTP origin to upload to, `t3_attachment_prepare_upload` takes the
absolute workspace path of a file the agent already has and stores it as a pending upload in
process, so attachment bytes never pass through the bridge's request files. Attachments reach only
threads in the caller's own workspace: the attachment tools take no `environmentId`, as upstream's,
so a thread in a linked workspace answers `thread_not_found`, and an upload forwarded through the
gateway hub is refused because its path would name a file in the other workspace. Preview, device,
and `html_preview` toolkits are not carried, and neither is upstream's MCP HTTP server.

Thread settlement is workspace-owned. The helper's settlement reactor checks persisted workspace
settings at startup, after relevant settings changes, and once per minute, including while no
browser is connected. It resolves saved branches to GitLab merge requests without changing the
checkout and dispatches a guarded internal settlement command through the normal orchestration
engine. The engine rejects settlement if the thread changed after the reactor snapshot or still
has live background work. Clients render the resulting persisted settlement state instead of
deriving it from local timers or merge-request data.

T3 reads `coder list --output json` to distinguish stopped, starting, and running workspaces and to
report whether a template update is available. It does not implicitly connect to a stopped
workspace because Coder SSH would start it without an explicit user action. Starting, stopping,
restarting, or updating a workspace first closes its helper and active sessions and stops its saved
port forwards before invoking the corresponding Coder command through the same deployment-specific
CLI profile. A successful start, restart, or update restores the saved forwards and reconnects; a
successful stop leaves the helper and forwards stopped. The browser reports workspace
and port-forward status as unavailable when their status requests fail; it does not leave a request
checking indefinitely or retain a stale running label.
For an active start build, the browser surfaces Coder's current build deadline as an idle-stop
countdown. It also surfaces `max_deadline`, when present, as the absolute stop required by a template
policy. A stopped or non-start build never exposes either countdown. Status discovery
for starting or temporarily unavailable workspaces backs off from two to thirty seconds and retries
immediately when the browser becomes visible again. Stable workspace status refreshes once per
minute so deadline, health, and template-update state do not remain stale.

The gateway stores each workspace and saved forward in one tagged lifecycle state held by an Effect
`SynchronizedRef` (`apps/coder-gateway/src/workspaceConnections.ts` and `portForwards.ts`; the
states and claims are in `lifecycleState.ts`, and `server.ts` keeps the routes). Workspace connection and action claims, and port-forward start and stop claims,
are serialized transitions. Duplicate requests for the same workspace action share its result;
conflicting actions are rejected instead of being coalesced into a different command. Process exits
can update only the state that still owns that exact connection, so a late exit cannot overwrite a
newer start, stop, or restart transition.

The gateway keeps a bounded number (`MAX_WORKSPACE_DIAGNOSTIC_EVENTS`) of in-memory connection
phase events per workspace for preflight, helper
installation, helper negotiation, connection, and disconnection. Each attempt and phase duration is
visible in Settings and the active phase is shown on the reconnecting screen. This timeline is not
persisted and contains no command output or credentials.

Each saved port-forward rule starts a separate foreground `coder port-forward` process. The rule
contains only a configured workspace, TCP or UDP protocol, and validated local and remote ports. The
gateway always supplies `127.0.0.1` as the local bind address. It reports process state to the
settings UI, does not loop on failures, and stops the exact captured process when a rule changes, is
removed, or the gateway exits. A running forward's status adds `ready` once the process prints
Coder's `Ready!` line on stderr. The thread details card's Servers section saves the same rules
(see [Web chat, composer, and files](#web-chat-composer-and-files)); its free-port check
(`/api/port-forwards/free-port`, at most `MAX_LOCAL_PORT_CANDIDATES` ports past the requested one)
binds and closes a probe listener on `127.0.0.1` only and opens no connection. On Windows a
specific-address bind can succeed while another program listens on `0.0.0.0` with the same port,
so the check may call such a port free (unverified on a Windows laptop); the gateway cannot probe
the wildcard address or connect out to tell, by boundary 1 and its no-outbound-connection rule.

```text
browser -> 127.0.0.1 gateway -> coder ssh stdio -> workspace helper -> codex / claude
browser -> 127.0.0.1 gateway -> coder ssh stdio -> workspace helper -> git -> Git remote
browser -> 127.0.0.1 gateway -> coder ssh stdio -> workspace helper -> glab -> GitLab
browser -> 127.0.0.1 gateway -> coder ssh stdio -> workspace helper -> coder stat
local client -> 127.0.0.1:configured port -> coder port-forward -> workspace service
```

The workspace helper owns the existing T3 orchestration store, project records, threads, provider
sessions, repository-local Git and filesystem operations, terminals, and checkpoints. Its durable
state remains in the workspace. Legacy screenshot artifacts also remain in the workspace;
the local gateway does not open or mirror its SQLite file or artifact directory.

The helper starts workspace-installed provider executables directly with argument-array spawning.
Codex uses its app-server protocol over stdin/stdout; Claude uses streaming JSON over stdin/stdout;
Pi uses its RPC mode (`pi --mode rpc`) over stdin/stdout; Kilo Code speaks ACP over stdin/stdout
(`kilo acp`).
No provider executable or Anthropic Agent SDK runtime is bundled. The Agent SDK is a type-only
development dependency; pnpm's `ignoredOptionalDependencies` keeps its bundled Claude Code
binaries from ever installing, and also skips `@napi-rs/canvas`, pdfjs-dist's Node-only renderer
that the browser PDF viewer never loads, so no native binary lands on the laptop. T3 does not inject its removed
preview MCP server or a local-host transport into Codex. Codex authentication and other
configuration remain workspace-owned and subject to workspace policy, including the MCP servers
and app integrations each provider loads from workspace configuration, as upstream. Each provider
connection remains owned by its workspace executable.
Native context compaction and asynchronous Codex questions use the same provider stdio sessions
and orchestration event stream; they do not introduce another listener or transport. Upstream's
usage/cost dashboard is not carried (remote pricing aggregation and CLI-proxy sources are an
external-data and secret-bearing surface). API-only provider scope is a product rule, not runtime
enforcement: shared provider probes may still report subscription metadata, which is not shown.
The helper also starts repository-scoped Git commands and the workspace-installed `glab`
executable with argument-array spawning and `shell: false` for GitLab source-control operations.
GitLab authentication and network policy remain owned by the workspace CLI; T3 never asks for,
reads, copies, persists, or logs its token.

## Authentication

Coder owns deployment authentication. For the supported Coder CLI 2.25.3, the gateway assigns each
deployment an isolated Coder-owned `--global-config` directory, invokes `coder --no-open login
<url>`, and supplies both that config directory and `--url <url>` to every deployment-specific
command. The directory is keyed by deployment id, so `POST /api/config` rejects a saved
deployment whose URL changed (409); otherwise Coder could send that session to the new host. Coder prints its login URL and hidden token prompt in the terminal running T3 Coder. The
gateway never asks for, reads, copies, logs, or writes tokens. Coder 2.25.3 itself stores the session
token as plaintext in the selected config directory; multi-deployment OS-keyring storage is not
available until Coder 2.29. Network telemetry and direct workspace connections follow the
configured Coder deployment and CLI defaults. All generated Coder invocations include Coder
2.25.3's `--no-version-warning` because the managed deployment may run a newer fixed server version.

The loopback gateway has no application token. It binds only to `127.0.0.1`, validates the exact
`Host` and `Origin` values for commands and upgrades, exposes no CORS policy, and treats local
processes and managed browser extensions as trusted by the deployment environment.

Browser diagnostics stay in DevTools. Filter the Console for `[t3-error]` to see failed RPC
requests and streams, handled command failures, gateway HTTP/network failures, React errors,
and unhandled browser errors/rejections. Reporting is independent of per-action toast handling
and console-suppression options, except for calls whose input can hold a secret, which are never
reported. Entries contain a timestamp, operation, error type, bounded
message and available stack; known credential formats are redacted, and request bodies and
arbitrary error fields are omitted. Repeated observations of the same error object are deduplicated
and normal cancellations are ignored. No diagnostic upload, trace exporter, or saved log file is
created. Errors caught and discarded outside these boundaries cannot be observed automatically.

## Supported hosts

Development is supported on macOS. The production local host is Windows 11, so local paths and
processes must use Node platform APIs and argument-array spawning with `shell: false`; no OpenSSH
client is needed. The initial
workspace target is Linux x86-64. The helper launch is one foreground `coder ssh` session that
first runs the workspace preflight: it checks the remote OS and architecture, realizes a Node.js
24 package from the workspace's configured `nixpkgs` only when that runtime is not already
available (the preflight accepts any Node.js 24, below the root `engines.node` floor the
development suite needs: the server never binds a raw ArrayBuffer, and the SQLite checkpoint
worker falls back to the writer on an older SQLite, so an older 24 is sound in the workspace),
and checks Git, the transfer tools (`tar`, `sha256sum`, `head`), at least one of
Claude Code, Codex, GitHub Copilot, Pi, or Kilo Code, and the workspace state directory. A failed check prints a `T3_CODER_PREFLIGHT_FAILED:` line, which the gateway reports.
The preflight has its own five-minute budget; helper negotiation starts its 60-second budget only
after the launch prints the ready sentinel. As upstream, server settings keep sensitive provider
environment values out of `settings.json` in a `0700` secrets directory in that state directory;
they never leave the workspace. The helper carries its locked Linux x86-64 `node-pty` runtime and
is launched with the Nix package's absolute Node path without changing `PATH`, so workspace shells
and helper children retain the workspace's default Node.js version. Platform and protocol versions
are then negotiated before a helper is used.

## Network and transfer constraints

The gateway makes no external request of its own. The installed Coder CLI is the only local process
that connects to a workspace or deployment; its network telemetry and direct connections follow
the configured deployment and CLI defaults. Structured port-forward rules use foreground
`coder port-forward` processes bound to IPv4 loopback; reverse forwarding, arbitrary bind
addresses, and raw tunnel arguments are not exposed. The helper opens no network listener; Codex,
Claude, Pi, Kilo Code, and user-initiated terminal commands remain subject to workspace policy.

The helper bundle install streams over the stdin of one foreground
`coder ssh <workspace> -- sh -l -c '<command>'` process
(`packages/coder-cli/src/transfer.ts`); no OpenSSH client is involved. Coder 2.25 always allocates
a remote PTY, so the remote command first runs `stty raw -echo` and prints
`T3_CODER_TRANSFER_READY`; only then does the gateway write, and `head -c <size>` reads exactly the
expected byte count because a PTY never delivers end-of-file. The transfer writes a generated
temporary name under `$HOME/.t3-coder/bin`, checks the received size, and renames atomically into
place. The helper bundle travels as a ustar archive built in
Node (Windows has no `tar -c` to stream) and is extracted with `tar -xf`; the workspace shell then
recomputes `hashCoderHelperBundle`'s digest and refuses a mismatch before replacing the helper and
recording `.t3-bundle-sha256`. Failed, damaged, or interrupted transfers are removed by a follow-up
`coder ssh` cleanup. Bytes, local paths, and Coder credentials are never logged, and nothing is
staged on local disk.

`apps/coder-gateway/src/boundaryGuard.test.ts` reads the gateway and coder-cli sources as text and
fails on any non-loopback URL literal, `fetch(`, outbound `node:net`/`tls`/`https` use, child
process import other than `spawn`, spawn target other than an invocation's executable, executable
literal other than `coder`, `open`, `xdg-open`, or `explorer.exe`, `shell: true`, or file write
other than `config.json` and `gateway-port`.

Provider version checks are workspace-originated network requests: the helper asks the
workspace's own `npm view` (its configured registry, #27847) and otherwise `registry.npmjs.org`
for the latest version of each enabled provider whose installer it can identify; manual installations are not checked. The workspace setting `enableProviderUpdateChecks`
is on by default; disabling **Settings → Maintenance → Provider update checks** opts that workspace
out. Explicit provider updates run the installation's identified installer inside the workspace.
Versions marked broken or unsupported by the bundled compatibility policy are not offered. The
model manifest and compatibility policy remain bundled-only and are never refreshed over HTTP.

### Composer attachments

Composer attachments are the only laptop-to-workspace upload: an image or file pasted, picked, or
dropped into the message composer or a question answer. They use upstream's upload flow:
`attachments.createUploadUrl` mints a signed upload URL (`assets/AttachmentUpload.ts`), the browser
POSTs the bytes to it with upstream's upload queue, progress, compression, and HEIC decoding
(`heic-to`'s bundled WASM decoder, which the gateway's `wasm-unsafe-eval` script policy allows),
and `attachments.delete` releases an abandoned upload. The gateway serves the URL at
`/api/workspaces/<id>/api/attachments/upload/<token>`: it requires the exact Origin, a
`Content-Length` within `MAX_FORWARDED_UPLOAD_BYTES`, and a connected workspace, then streams the
body to the helper in chunks of `CODER_ASSET_BODY_CHUNK_BYTES` over `coder.writeRequestBody`, each
sent once upstream's upload route has read the previous one (`coderAssets.ts`). The route checks
the token and the exact size and stores upstream's pending-upload name, `pending-<uuid>-<ext>`.
Bytes pass through gateway memory only. Closing the request interrupts the helper's read. The
helper advertises upstream's `attachmentUploads`, `questionAttachments`, and `fileAttachments`
capabilities. Drafts and stashed prompts keep their images and upload ids in browser storage, as
upstream's do. Upstream's data-URL `assets.persistChatAttachments` is not carried (`ws.ts`), and
client-runtime's `state/attachments.ts` keeps `isAssetAttachmentNotFoundFailure` module-private,
because only upstream's mobile app imports it.

As upstream does, the helper claims each pending upload into a thread-scoped copy when it accepts
the message; `AttachmentClaims.ts` reads the staged file once through a no-follow handle at its
exact declared size (and, for images, a matching signature) and writes it exclusively. Files reach
the provider as workspace paths; images are validated again before Codex and Claude read them.
Images Coder stored before upstream's attachment ids (`<uuid>.<ext>`) decode as
`legacy-<uuid>-<ext>` attachments that are never claimable. Sent images and files load back from
upstream's signed attachment URLs for previews, Save, and rewind.

The composer uses upstream's structured context records (`t3-context://v1/<kind>/<id>` links plus
`message.context`) without preview annotations, element captures, or SnapShot frames
(`useComposerContextImport.ts` skips those records when pasting).
`ComposerAttachmentStrip.tsx`'s media row has upstream's image and video tiles without SnapShot
frames, and `TimelineUserMessageRow.tsx`'s message media (#27306) has none either. The work log
uses upstream's client-runtime presentation without provider tool sources, favicons, logos, or
native app icons. File chip icons and size tooltips use upstream's `filesystem.getMetadata`, which
stats absolute workspace paths and reads at most 512 header bytes of an extensionless file to name
its type; it returns no contents.

### Files and search

The Files surface, filename search, and content search are upstream's. Project files are read and
written relative to the project root, and absolute or `~/` paths read host files in the workspace
as upstream does (#20950); writes stay inside a known workspace with upstream's git-folder
refusal, and reads stop at upstream's 1 MiB. Open files and editor state stay in browser memory.
A folder listing returns at most `MAX_PROJECT_DIRECTORY_ENTRIES` children, because a helper reply
larger than the stdio frame ends the helper connection. Content search needs no extra cap: fff
truncates each matched line to 512 bytes and upstream caps a search at 500 matches.

`filesystem.getMetadata`, which file chips use for their icons and size tooltips, is served as
upstream has it: it takes absolute workspace paths (or `~/` paths) with no thread or project-root
check, reads only `stat` plus a header sniff of at most 512 bytes for a file without an extension,
and never returns file contents.

### Media and document previews

Media, documents, and attachments load from upstream's signed asset URLs: `assets.createUrl`,
`assets/AssetAccess.ts`, `assets/MediaFile.ts`, and upstream's asset route (`http.ts`, which
carries only that route; `auth/utils.ts` carries only upstream's token signing helpers, because
upstream's HTTP session auth is not carried). Native app icons (upstream's resolver answers only on macOS) are
not carried, so that resource kind is cut from `contracts/assets.ts`, and chat links to `.app`
bundles (a11ad7424d) show no app icon and open no app, and `.exe`, `.AppImage` and `.desktop` links
get no generic app icon (3f1100405c): `AssetAccess.ts`, web `assetUrls.ts`,
`ChatMarkdown.tsx`, `FileTagChip.tsx`, `MarkdownFileLink.tsx`, `state/primaryEnvironment.ts`, and
client-runtime `state/assets.ts` keep their form from before it. Client-runtime
`state/assetUrlMinter.ts` (#57524) joins a signed URL to the workspace's gateway path. Upstream's source control
media resource (`SOURCE_CONTROL_MEDIA_ASSET`, with `sourceControlMediaResponse.ts`) is carried for
GitLab's Markdown uploads, which GitLab serves only to a signed-in session: the browser asks for a
signed URL, and the workspace reads the upload through GitLab's API with `glab` (see
[Upstream seams](#upstream-seams)), so only the bytes reach the laptop. Project favicons are upstream's: `ProjectFaviconResolver` with
`T3ProjectFileLoader`, the favicon URL atoms and IndexedDB image cache, and Settings → Project's
file picker, without the desktop-only picker for files outside the project.
`shared/t3ProjectFile.ts` drops `buildT3ProjectFileJsonSchema`, which only upstream's marketing
site uses.

The gateway serves a workspace's asset URLs at `/api/workspaces/<id>/api/assets/*`
(`apps/coder-gateway/src/assetProxy.ts`). It forwards `GET` and `HEAD` with the path's query
(upstream's HTML render fullscreen flag, #49356), only `Range`, `If-Range`, and `If-None-Match`
(at most `CODER_ASSET_IF_NONE_MATCH_MAX_LENGTH`; a longer one is dropped), and the `Origin` and `Sec-Fetch-Mode`/`Sec-Fetch-Dest` that tell an MCP app's frame
navigation from a readable fetch (#49267; one longer than `CODER_ASSET_ORIGIN_MAX_LENGTH` or
`CODER_ASSET_SEC_FETCH_MAX_LENGTH` gets a 400 rather than being dropped), over the helper's gateway-only `coder.serveAsset` stream
(`coderAssets.ts`), which runs
upstream's route in process and returns its status, an allowlist of its headers (type, length,
range, disposition, caching, validators, `Vary`, and its document CSP), and the body in acknowledged chunks
of at most `CODER_ASSET_BODY_CHUNK_BYTES`. It answers 503 unless the workspace is already connected,
so an asset request never starts a connection. A closed request interrupts the read; the RPC bridge
rejects the method from the browser. Responses keep upstream's caching (`private, max-age=3600`,
and `no-store` for video and audio) and #48474's weak `ETag` and 304 revalidation. `apps/server/src/httpConditional.ts` has no
`matchesConditionalHeaders`, whose one caller is upstream's uncarried static web route.

A workspace's `httpBaseUrl` is that gateway path, and client-runtime's `resolveAssetUrl` resolves
upstream's root-relative URL below it (`Coder:`). External web images and videos load from their
host as on main. The gateway page CSP allows `https:`/`http:` and `blob:` in `img-src`,
`media-src`, and `connect-src`, keeps `script-src` to the app, and allows `frame-src 'self' blob:`
and `object-src 'self' blob:` for upstream's sandboxed HTML frames and PDF embeds.

### Source control

Git action control and merge-request detail are upstream's with a GitLab-only provider registry.
Repository status, fetch, pull, commit, push, publishing, merge-request creation, and checkout run
in the workspace over helper RPC, using repository-scoped Git and the workspace `glab`. GitLab
writes are attempted as upstream does, with no write-access pre-check; a write that workspace policy
blocks fails like any other `glab` error. Generated commit and MR
text comes from the workspace Claude CLI. A review guide checks the merge request's head out into
a temporary worktree under the workspace worktrees directory, which the writer model reads
read-only and T3 removes when the run ends. The gateway never runs Git or `glab`, never connects to
GitLab, and receives no GitLab credentials.

## Fixed settings metadata

Settings parity uses two bounded metadata reads in the Linux helper. `projects.getConfig` accepts
only a project ID, resolves an active project through the projection query, and reads the fixed
`t3.json` file at its real root (bounded by `PROJECT_CONFIG_MAX_BYTES`). It returns only decoded script fields, checkout
mode, and worktree submodule mode, or a missing/invalid/unavailable status. The browser uses the
same read to show `t3.json` as a settings tier; new worktrees read `t3.json` from the checked-out
ref with a bounded `git show`, as upstream does (#26820). It accepts no caller path, returns no raw file, and
never logs parser input or file contents. Importing an action remains an explicit settings write.

Workspace themes come only from `<stateDir>/themes/*.json`. The helper examines a bounded number of
candidate files, each and in total bounded in size (`environmentTheme.ts`). Reads reject symlinks, non-regular
files, invalid UTF-8, NUL bytes, and oversized files, and bind the opened file to the expected
directory. A symlinked theme directory is rejected. Reserved theme IDs and invalid or colorless
files are skipped; a listed file gone when read (the reader returns null for any failure) is
checked for and re-arms the replacement watcher, as upstream's reader does (#41325). The watcher
is scoped to the helper lifecycle; a sequenced, bounded publication
stream prevents stale changes from overwriting a reconnect snapshot. Only decoded theme metadata
travels over the existing server-config stdio stream. A theme's background image
(`<id>.{webp,png,jpg,jpeg}`, #36680) loads through the signed asset route, up to
`MAX_THEME_BACKGROUND_BYTES`. Themes introduce no listener, general file API, credential handling,
or telemetry.

## Upstream seams

Shared product subsystems are upstream's code with the Coder deltas below layered on top. When
syncing, take upstream's version of these files and reapply only these seams; a difference not
listed here or under [Cut surfaces](#cut-surfaces) is drift to remove rather than fork behavior to
keep. Each entry names the file or symbol and the delta; the code carries a `Coder:` comment at each
one, except the merge-request wording swap ([Wording](#wording)). `node scripts/seams-check.mjs`
checks that every name here still exists and that every modified upstream file is marked or listed.

### Helper runtime and transport

- `ws.ts`, `server.ts`, `serverRuntimeStartup.ts`: upstream's files minus the cut surfaces; the
  fork's handlers and layers live in `coderWs.ts` and `coderServer.ts`. `ws.ts` keeps upstream's
  per-group RPC layers (#56170) and their handler order, each group listing only the methods the
  helper serves and no layer taking session options (there is no auth-access group, session,
  scope, or WebSocket route). `coderWs.ts`'s fork-only methods are their own group
  (`CoderOnlyWsRpcGroup`), served by one more layer (`layerCoderWsRpc`) beside upstream's; together
  they serve `CoderWsRpcGroup`.
- `server.ts` exports the layer declarations the helper uses at one hook; `coderServer.ts`'s
  `makeCoderRuntimeLayer` composes them with the Coder provider and orchestration layers,
  `CoderRuntimeStartup`, `StorageCleanup`, `DatabaseStorage`, the T3 tool bridge binding, and the
  RPC layer. In `server.ts`, settings also provide the secret store, the VCS status broadcaster
  takes the demand-only background policy, and the terminal shares its PTY adapter and process
  runner and upstream's port scanner (`layerPortScanner`, which the helper also provides to the
  Claude runner and the RPC handlers) with no native telemetry.
- `CoderRuntimeStartup` completes before the RPC layer is built, replacing upstream's startup
  command queue, with upstream's recovery order (provider runtimes, then `recoverDelegatedTasks`);
  `coderServer.ts` starts the delegated-task question reactor with the other workers, and
  welcome/ready events are synthesized from workspace projections.
- The helper sends Effect logs to stderr, which the launch discards (`2>/dev/null`, because Coder's
  remote PTY merges it into stdout), so handler defects are not observable; T3 keeps no log file.
- Server config comes from the Coder environment descriptor. A failed keybinding-config load falls
  back to defaults; config subscriptions do not force a provider refresh.
- `coderEnvironment.ts` advertises upstream's capabilities and protocol version except
  `CODER_OMITTED_CAPABILITIES`, each with a reason; `coderEnvironment.test.ts` fails on a key in
  neither list. It also declares `ServerEnvironmentIdentity`, which `ThreadManagementService.ts`
  imports from the uncarried `environment/`, with upstream's `makeIdentity` persistence carried as
  is (temp file linked without replacing, so concurrent helpers agree on one id), and advertises
  `providerWorkspaceSnapshotsOnDemand`.
- `coderWs.ts` (`CODER_WS_METHODS`) adds local ref status, branch and worktree rename
  (`moveWorktree`), chunked review files, the gateway's asset stream (`coder.serveAsset`) and upload
  body (`coder.writeRequestBody`), fixed project-config reads, merge-request diffs, and upstream's
  HTTP thread snapshot (`orchestration.getThreadBoundedSnapshot`), history page (`getThreadHistoryPage`),
  and transcript (`orchestration.getThreadTranscript`) over stdio. Their payloads carry `view` and a
  boolean `deferWork`, the snapshot's also `historyGap`, and omit `compactIds`. Snapshots and pages keep `targetBytes` budgets and the
  newest requested turn, and fail before encoding when over the stdio frame; a transcript over the
  limit fails with `OrchestrationThreadTranscriptTooLargeError`.
- `ws.ts`: `withPullRequestViewer` is an identity (GitLab uses the workspace's `glab` login); the
  on-demand workspace-snapshot stripping (`workspaceSnapshotsOnDemand`) has no usage-limit commands;
  settings redaction gets a constant `settingsClient` (`secretReferences: true`), because the helper
  has no WebSocket query to read upstream's `clientCapabilities` from (#27760), and its one client
  is the fork's web build. A shell or thread snapshot that cannot fit one helper stdio frame
  (`exceedsHelperStdioFrame`) fails its subscription instead of ending the helper connection; the
  shell snapshot is measured as the RPC encodes it, after negotiated compaction.
  `reviewGetDiffPreview` answers a file group (#62390) that cannot fit one frame without patches, and
  the client then reads each file alone.
- `persistence/DatabaseStorage.ts` is built beside `StorageCleanup` once startup completes. The
  helper has no `t3` CLI, so `compactCommand` is empty instead of a `t3 doctor` command; Settings
  always offers **Reclaim** instead (the helper provides `ServerRestart` and every scope is granted).
- Settings' **Reclaim freed database space** (#32941): upstream provides `ServerRestart` only
  under its desktop app or background service. `coderServer.ts` provides it to every helper as the
  helper's normal SIGTERM shutdown (what `coder.helper.shutdown` does), and
  `apps/coder-helper/src/helper.ts`'s `coderHelperMain` wraps the runtime in upstream's
  `DatabaseMaintenance.withReclaimOnExit`, as upstream's `runServerCommand` does (#54689's replacement
  for the request file): the request stops the runtime, the repair runs on the closed database, and
  `ServerRestart` then ends the process. The repair takes no server ownership lock, because
  `serverOwnership.ts` guards upstream's standalone server; SQLite's exclusive lock still refuses a
  database another helper holds. The helper exits as on any shutdown (130 after SIGTERM, an expected
  exit); the browser's reconnect then
  makes the gateway start a fresh helper over the same `coder ssh` launch as **Connect** (see the
  helper lifecycle above), which reads `reclaim-failed` for Settings if the repair failed. No new
  exit code, gateway path, or listener. The repair logs to stderr like the rest of the helper,
  because stdout still carries RPC frames to the gateway, which drops a helper that writes a
  non-JSON line. Disconnecting the workspace while the repair runs stops `coder ssh` after the
  termination grace period, which can stop the repair; SQLite rolls back the step it was in and keeps
  the finished ones. While the repair runs
  the `coder ssh` child is still alive, so the gateway keeps the old connection: the browser's
  session times out on pings (15 s) and retries against it with growing backoff, and reconnects to
  the fresh helper on the first retry after the child exits (or at once when the window regains
  focus). A one-time repair does not justify a draining state in the gateway's connection lifecycle.
- `coderServer.ts` runs upstream's idle Claude compaction worker (`layerIdleCompactionWorker`) in
  `CoderRuntimeCoreLive` and gives `ProviderRegistry` the provider support layer
  (`CoderProviderRegistryLive`).
- `workspace/WorkspaceFileSystem.ts`, `WorkspaceEntries.ts`, `WorkspaceSearchIndex.ts`: a folder
  listing returns at most `MAX_PROJECT_DIRECTORY_ENTRIES` children, because a larger reply ends the
  helper connection.
- Office document text (#21358, #62915): the helper build copies BetterOffice's DOCX, XLSX, and PPTX
  WebAssembly engines beside the bundle (`copyOfficeEngines` in `apps/coder-helper/src/build.ts`),
  where `officeText.ts` looks for them. `apps/coder-helper/src/bin.ts` dispatches upstream's
  `__document-text` argument and imports only the worker on that path (the stdio runtime in
  `helper.ts` loads lazily); `DocumentText.ts` runs that `bin.ts` from source or the bundle
  (`import.meta.url`); `coderServer.ts` provides `DocumentText.layer`, and `ProviderHostLive`
  carries `resolveExtractedTextPath`. Deleting a worktree's files (#52154) works the same way:
  `vcs/worktreeRemoval.ts` runs that `bin.ts` with `__remove-worktree-contents`, which imports only
  `worktreeContentsWorker.ts`.
- `config.ts` (server) is paths under the workspace state directory only.
- Transcript drops: client-runtime's `threadTranscript` is an RPC command, so the orchestration
  atoms need no HTTP client; the composer reports `OrchestrationThreadTranscriptTooLargeError` as
  upstream reports `thread_transcript_too_large`.
- Linked environments (#16653–#17130) run between Coder workspaces through the gateway hub instead
  of server-to-server HTTP `/mcp` and pairing (`AGENTS.md` boundaries 2, 3, and 6).
  `peer/PeerMcpClient.ts` and `peer/PeerLinks.ts` keep upstream's service tags but send calls and
  read links through `coderHub.ts` (helper protocol v3: `coder.hub.outbox`, `coder.hub.reply`,
  `coder.hub.invoke` in `packages/coder-cli/src/rpc.ts`); the gateway (`hub.ts`) checks the
  requester's `workspaceLinks` rule (edited in `WorkspaceLinkSettings.tsx`) and runs the call on the
  target helper as `coder-link:<rule id>` with the rule's access and the caller's modes as
  `narrowedTo`. A workspace that is not connected answers `orchestration_error`; no matching rule
  answers `capability_denied`; editing a rule's endpoints mints a new id. No `T3-Mode-Limit` header;
  `PeerLinks` has no pairing, storage, or expiry (`expiresAt` is far-future) and never sets
  `disabled`, which upstream reads from managed policy (links are always on, #52140); `T3ToolBridge`'s
  binding gains `invoke`; `t3_environment_links`' `notListed` and the orchestration instructions
  point to the Links settings. Migrations 070, 071, and 120 (#45137) keep their IDs and create
  nothing. `peerLinks`
  and `linkFence` are advertised; `mcpModeLimitHeader` is omitted. A linked call carries the
  thread it is made for (#34721) as `sender` in the hub's `Call` request and `coder.hub.invoke`
  payload, its title cut to `SENDER_TITLE_MAX_LENGTH` as upstream's `T3-Sender-Thread` header is,
  and the target sets the linked caller's `senderThread` from it; `McpInvocationContext.ts`
  declares neither header name. The position of the last question the caller saw (#57006) travels
  the same way, as the optional `questionCursor` of both. For #67836, `coderHub.ts` takes
  `receiverLabel` from the receiving helper's own `CoderEnvironment` descriptor. `PeerForwarding.ts`
  points to workspace link settings. `ThreadHandoff.ts` carries message context (#67681) inside
  upstream's budgets, named `MAX_HANDOFF_MESSAGES_BYTES` and `MAX_HANDOFF_CONTEXT_BYTES`. `threadShell.test.ts`'s
  linked-task case drops the switched-off parent step. Cut client pieces are under [Cut
  surfaces](#cut-surfaces).
- `@`-mentioning a machine (#17130) is carried; its machines are the connected workspaces the
  composer's workspace links to. `coder/linkedWorkspaces.ts` reads the `workspaceLinks` rules from
  that workspace, in place of `offersLinkedEnvironmentsAtom`
  (`state/peerLinks.ts`, cut), and `useComposerMenuItems.ts` offers only those environments.
  Shared `composerContextReferences.ts` tells the agent to ask for a link in the Links settings in
  place of calling `t3_environment_link`.
- Moving a thread to a linked workspace (#44773, #44774, #44775, the handoff part of #46853,
  `0be7a2acfc`, and #59012 for No project threads, whose `HandoffScratch.ts` packs the thread's folder
  as a tar archive) is carried; its git bundle or folder goes through the gateway hub instead of an HTTP POST to
  the other server's signed upload route. `ThreadHandoff.ts`'s `upload` calls `CoderHub.transfer`
  (and reads its environment id from `coderEnvironment.ts`). Helper protocol v5 adds the hub's
  `Transfer` request and reply and two gateway-only methods in `packages/coder-cli/src/rpc.ts`:
  `CoderHubTransferUpload` accepts only a git bundle, a tar archive, and its gzip form (#69830),
  so a transfer can carry nothing else; the target's `coder.hub.receive` refuses a read-only link, then mints
  upstream's attachment upload URL and records it in `PendingUploadOwners` under the link's
  request namespace (`client:coder-link:<link id>`, the owner `t3_thread_import` checks over the
  same link, #49264), and the source's `coder.hub.transferRead` streams the bytes it
  holds for that request. In v6 the gateway supplies the receiver's attachment id to that read.
  The source records a replacement scratch id before releasing any bytes (#60673), and pending
  uploads stay available until import commits (#59535). The gateway (`hubTransfer.ts`) checks the link rule and that the target
  is connected, posts to the target's upload route through `coder.serveAsset`, and writes each
  `CODER_HUB_TRANSFER_CHUNK_BYTES` chunk with `coder.writeRequestBody` before acknowledging the
  next, so at most one chunk sits in gateway memory and nothing is staged on disk (a chunk that
  arrives before its ack or past the declared size fails the transfer as it arrives, and a target
  that goes away during `receive` fails it at once);
  `CODER_HUB_TRANSFER_MAX_BYTES` is the composer file cap, which upstream's
  `MAX_HANDOFF_BUNDLE_BYTES` matches. A transfer waits `CODER_HUB_TRANSFER_TIMEOUT`.
  `coderServer.ts` provides `ThreadHandoff`, `HandoffImport`, and `HandoffGit` beside the linked
  workspace layers and starts `ThreadHandoff.start_` after `RemoteDelegation.start`;
  `coderEnvironment.ts` advertises `threadImport`; `CoderWsRpcGroup` carries the
  `threadHandoff.*` methods. Client-runtime `state/peerLinks.ts` keeps only upstream's handoff
  atoms and helpers; `handoffRequest.ts` has no link candidates or default link access, and web
  `HandoffRequestCard.tsx` no "Link and move", since links are the gateway's rules.
  `ThreadHandoffBanner.tsx` opens or follows the moved thread only over this browser's own
  connection to that workspace (no linked-thread view). `useHandoffProject.tsx`,
  `ThreadHandoffDialog.tsx`, and `HandoffRequestCard.tsx` have no "Add project and move" (Add to
  another machine is cut). `state/threadHandoff.ts` inlines upstream's `offersLinkedEnvironments`.
- From the 7a598f56cb sync: `coderEnvironment.ts` advertises `delegationClaims` (#70432) and
  `scratchHandoffGzip` (#69830). `ThreadHandoff.ts` gzips a No project folder and
  `RemoteDelegation.ts` calls `t3_thread_delegation_claims` without asking the peer for either:
  every workspace the hub reaches runs the helper bundle this gateway installed. The unpacked size
  keeps upstream's `MAX_HANDOFF_BUNDLE_BYTES`. The claims call has no "keep link expiry" header or
  access check of its own, since a link is a gateway rule that never expires and the hub checks its
  access. `PeerLinks.ts` gains upstream's `summary` and `names` over the hub's links. Parameters
  upstream marks `linkOnly` are accepted from a linked call and not advertised
  (`mcp/bridge/advertisedArguments.ts`).
- The `@` picker lists no threads on linked machines (#26201): `composerThreadItems.ts`, shared
  `composerContextReferences.ts` (`threadContextsOutsideEnvironment`), and the composer hooks keep
  the same-server rules.

### Providers and orchestration

- `Drivers/ClaudeCli.ts` implements the Agent SDK's `query()` and `Query` over the workspace
  `claude` executable. Rollback and resume use `resumeSessionAt`. A stream-json line may use the 32
  MiB pending-message budget (a 10 MiB base64 tool-result image fits); longer fails the session.
  Plain-text stdout lines before the first JSON line are dropped (managed launchers print a banner).
  `Query` methods sent as control requests: `interrupt`, `stopTask`, `setModel`,
  `setPermissionMode`, `setMaxThinkingTokens`, `applyFlagSettings`, `getContextUsage`,
  `getSettings`, `getUsage` (with `skipBehaviors`), `setMcpServers` (no deadline), `backgroundTasks`
  (resolves to `backgrounded`, true when absent), `mcpServerStatus`, `readMcpResource`,
  `initializationResult`, and `close`; `initialize` carries the session `title` (#28910) and
  `promptSuggestions` (#28047), as the SDK sends them, and the `hooks` option's matchers as
  `hookCallbackIds`, which `hook_callback` control requests invoke (the goal Stop hook,
  `ClaudeAdapter.ts`'s `onStop`). MCP Apps
  (#29803) reach the SDK's private `request` for `mcp_call` and `list_permission_rules`, and session
  renames for `rename_session`, which `ClaudeCli.ts` sends as raw control requests
  (`RAW_CONTROL_REQUEST_SUBTYPES`, nothing else).
  `can_use_tool` passes `matchedAskRule` and `suppressAlwaysAllowRule` to `canUseTool`.
- `Drivers/ClaudeAgentSdk.ts` provides SDK-typed `query` and `getSubagentMessages` over the CLI,
  typed as the full SDK `Query` so a new method fails typecheck until mapped or rejected; it answers
  `supportedCommands`, `supportedModels`, `supportedAgents`, and `accountInfo` from the initialize
  response and rejects every other method. Options the CLI cannot honour fail
  (`SUPPORTED_QUERY_OPTIONS`); `mcpServers` becomes `--mcp-config` unless `mcpServersDelivery` is
  `initialize`, and in-process (`sdk`) servers are rejected; `executableArgs` go before the CLI's
  arguments; `spawnClaudeCodeProcess` starts the CLI as the SDK does (its stderr is not read). It
  also provides `getSessionMessages`, which native resume (#36526) reads in `ClaudeAdapter.ts` in place of upstream's history worker, from the
  session transcript the way `getSubagentMessages` reads a subagent's (the session's
  `CLAUDE_CONFIG_DIR`, which an instance's home path sets, else the helper's; `getSubagentMessages`
  takes it as `configDir` since #56984; the SDK's
  main-conversation filter drops meta, sidechain, and team rows; no session stores). `provider/ClaudeCodeModelRoutes.ts` (#24695, Claude on
  Bedrock) reads the user, project, and local settings files for its model settings key instead of
  the SDK's `resolveSettings`. Launch args reach the CLI except the stream-json
  transport flags.
- Provider code loads on first use as upstream's does (#50768: provider-core `lazyAdapter.ts`, each
  driver's `loadModule`). The helper stays one bundled file: esbuild inlines every dynamic import, so
  a lazy module is evaluated late but never read from disk. `ClaudeProvider.ts`'s probe loads
  `Drivers/ClaudeCli.ts` where upstream loads the Agent SDK. The fork's parts of the split files:
  `ClaudeAdapterSupport.ts` keeps the CLI fork's query options and has no MCP sign-in methods,
  `ClaudeModeAvailability.ts` reads the home's settings file directly (below), and
  `CodexAdapterSupport.ts` takes no managed runtime. `lazyAdapter.ts` has no
  `generateTranscriptionPostProcessing` (dictation).
- No `forkSession`: `ClaudeAdapter.forkThread` stores the source session and boundary as
  `claudeFork` metadata, and the fork's first query runs
  `--resume --fork-session --resume-session-at --session-id`. Fork-head capture (#21188,
  `forkHeadMessageId`) is not carried. Forks also carry `claudeAttachmentBudget`.
- `ClaudeAdapter.ts`: pasted images go through `resolvePastedImageAttachments`, counted toward
  the PDF and attachment budget by `sizeBytes`, whose signature check already refuses bytes that
  are not the declared type, so #44902's media-type sniff is not taken; bridge sessions get
  `t3ToolBridgeInstructions` with upstream's background-wait and `send_to_user` text (#51045
  dropped the ToolSearch sentence the fork used to strip); no `deviceToolsAvailable` input or
  device `SubagentStart` hook (#31540's browser hook stays upstream's, disabled by passing `browserToolsAvailable: false` even with user MCP servers); `resolveBypassAvailability` reads the settings files (cached
  remote, user, project, local, managed) where upstream calls the SDK's `resolveSettings`, and
  `resolveSubagentPromptCacheTtl` reads `subagentPromptCacheTtl` from them (last set wins).
  `Drivers/ClaudeSkills.ts` keeps `claudeSettingsPaths` exported for that. Upstream's out-of-process
  `runClaudeWorker` is not carried; only `encodeClaudeJson` stays.
- `ClaudeProvider.ts` reads the effort caps (#23629) from the permission-policy settings it already
  reads through the CLI transport's `getSettings`, so upstream's `ClaudeSettingsQuery` cast is not
  carried. `provider/claudeResetCredits.ts` keeps only `readClaudeOauthAccount` and
  `claudeAccountConfigPath`, which `ClaudeSkills.ts` reads for claude.ai-synced plugin skills
  (#28633); reset-credit reads and redemption are account management.
- T3 tools over the file bridge, not MCP (`AGENTS.md` boundary 6): `mcp/McpSessionRegistry.ts`
  keeps upstream's lifecycle, but each credential is a bridge (`mcp/bridge/FileBridge.ts`) whose
  `toolCommand` (a Coder field on provider-core's `McpProviderSessionConfig`) runs the tools and
  whose `endpoint` is the per-thread directory; `mcp/bridge/T3ToolBridge.ts` runs upstream's
  handlers by name with the credential's `McpInvocationContext`, refuses non-read-only tools in plan
  mode (and any call when the thread cannot be read), turns slow calls into `bridge-job:` tasks
  (the per-thread cap counts running tasks and is checked before a call starts; a finished result
  stays until its reply is published), runs what a tool deferred with `afterResponseSent` once its
  result is published (#68661: `task_status` marks a finished task as read), and prints `advertisedJsonSchema` for `--schema`.
- `toolkits/environment/` reads the `CoderEnvironment` descriptor in place of `ServerEnvironment`;
  its `handlers.test.ts` provides that descriptor and drops the cut host-pressure and agent-feedback
  cases and the cut MCP OAuth fields.
- The user's MCP servers and skill switches (#45175, #45306, #45362) are carried and stay in the
  workspace (`settings.json` and its secret store). `ClaudeAdapter.ts`'s `claudeMcpQueryOverrides`
  passes them as `mcpServers` beside the bridge command, which the query options name field by field
  so the thread's skill settings stay merged with the launch `--settings`. The query runner sends
  the servers over stdin as upstream's does, never as arguments: in `mcp_set_servers`, or in
  `initialize` for one that timed out before; `CLAUDE_T3_MCP_SERVER` is kept for upstream's
  instructions check, though no session registers it. `CodexAdapter.ts` adds `codexUserMcpServers` as above. provider-acp's
  `acpUserMcpServers` passes only stdio servers (HTTP MCP is cut, as below). #46510's registered
  OAuth client is not carried (MCP sign-in is cut): `claudeUserMcpServers`,
  `codexUserMcpServers`, contracts `agentTools.ts`, `serverSettings.ts`, `mcpServerSecrets.ts`,
  `mcpEnvironmentReferences.ts`, and the environment toolkit have no `oauth`; its `serverUrl`
  alias is carried. `CoderWsRpcGroup` carries `tools.list`.
- Settings → Tools (#47948) is carried without #47943's MCP gateway and its OAuth sign-ins.
  `ToolsSettingsPanel.tsx` lists the servers in settings, with upstream's statuses short of the
  sign-in ones, reads the providers permission from the scope itself, and starts no sign-in after
  an add; `McpServerDialog.tsx`, client-runtime `mcpServerForm.ts`, and its
  `toolsSettings.ts` have no sign-out, OAuth client fields, gateway rows, or **Start with every
  session** switch (#59040, #64068, #64123). Where upstream says every agent gets a server, both name Claude Code and Codex, and
  Kilo Code for a command server (Pi gets none), and a command server "Runs in the workspace".
  `CoderWsRpcGroup` carries `tools.agentMcpServers` and `mcpGateway.serverIcons`, which
  `ws.ts` serves from settings' HTTP servers through `McpServerIcons.ts` without a token
  (contracts `provider.ts` keeps only `McpServerIcons`, `rpc.ts` its `WsMcpServerIconsRpc`), and
  `coderServer.ts` provides `AgentMcpServers` and `McpServerIcons`. #49729's server table is
  carried with rows from the settings' servers and their icons (no gateway rows, groups, or
  turned-off row), and `toolsSettings.ts` replaces the gateway classification with
  `mcpServerNote`, a note read from the server's own config. `AgentMcpServers.ts` reads
  only Claude's and Codex's configs, and its import list shows each discovered server's URL or
  command and arguments in the browser as upstream does (owner choice, 2026-12-09, as with the
  MCP servers in settings). Icons are looked up from the saved URL: one written as a `${VAR}`
  reference finds none, since upstream's expansion lives in the cut `McpSignIn.ts`. Transcript
  icons are not asked for (upstream asks only with the gateway on; `McpServerIconsContext.tsx` is
  cut, and `MessagesTimeline.tsx`, `TimelineWorkGroupRows.tsx`, and `TimelineWorkEntryRow.tsx`
  drop its provider and hook). The environment toolkit saves a server straight to settings (no
  `McpSignIn`). A selected project's own servers (#53674) have their rows in
  `ToolsSettingsPanel.tsx`, read from its `projectSettingsOverrides`; its gateway rows and sign-in
  are cut.
- MCP startup warnings in Settings → Tools (#54291) are carried without sign-in: both adapters report
  a failed server, `ws.ts` adds the failures to the provider list for every client, and
  `ToolsSettingsPanel.tsx` offers **Turn off** or **Remove** but no sign-in or sign-out. Contracts'
  `McpStartupFailure.signIn` stays as upstream's and is never set, and the sidebar's Settings mark
  (`SidebarChrome.tsx`) is upstream's. **Turn off** for a server the agent's own config defines needs
  #52997's `disabledAgentMcpServers` server setting, so that setting, its `setAgentMcpServerOff`
  patch, the `agentMcpServerUpdates` capability, and its enforcement (`resolveAgentTools.ts`, shared
  `agentTools.ts`, `ProviderSessionManager.ts`, provider-core `mcpSession.ts`, and both adapters) are
  upstream's; nothing that signs in, holds a token, or runs OAuth comes with it. The panel always
  sends the per-server patch. `coderServer.ts` runs `server.ts`'s `clearStartupFailures` watcher.
- provider-core's `server/t3ToolBridgeInstructions.ts` reuses upstream's orchestration sections
  (`t3CodeOrchestrationSections()`), rewriting "`html_preview`, then `html_render`" to
  "`html_render`" and dropping the `preview_*` bullet; its test fails if upstream rewords them.
- `CodexAdapter.ts` configures no T3 `mcp_servers` (neither `t3-code` nor the direct-only
  `t3-code-direct` server for `t3_thread_wait`, #29026 and #29068; `codexThreadRuntimeParams` adds
  upstream's per-thread `T3CODE_THREAD_ID` and the user's servers, outside upstream's T3-server
  branch), attaches T3 context only when the bridge exists,
  and takes the bridge text as `t3ToolBridgeSections` (one context entry per section, under
  `CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES`); `CodexDeveloperInstructions.ts` and
  `ClaudeAdapter.ts` describe the bridge command, and Claude pre-approves it as a Bash prefix
  (read-only tools in a read-only sandbox). `CodexAdapter` rewrites failures through upstream's
  `withCodexManagedFailure`, but the reduced `CodexManagedErrors` table has no sharing caps, so
  `usageLimit` is never set (#25341's and #27791's sharing-cap paths stay inert).
- `PastedImageAttachments.ts` is the only provider image reader: `localImage` paths for Codex,
  base64 for Claude; Read-tool image views are limited to PNG, JPEG, and WebP; Codex branch-name and
  title generation read images through it.
- `AttachmentClaims.ts` reads each staged upload once through a no-follow handle at its exact size,
  checks image signatures, and writes `0600` copies; `ResourceCleanupService.ts` skips attachment
  deletion and closes no preview sessions.
- `attachmentStore.ts` resolves the fork's pre-upstream `<uuid>.<ext>` images as
  `legacy-<uuid>-<ext>` ids that are never claimable.
- `provider/builtInDrivers.ts` registers only Codex, Claude, Copilot, Pi, and Kilo Code, with no
  usage driver list; `settingsSecrets.ts` reads secret fields from Copilot's, Pi's, and the ACP
  Registry's client definitions only; `ProviderOrchestrationAdapterInfrastructure.ts` provides only the Claude query
  runner and the Codex app-server factory; `ProviderInstanceRegistryHydration.ts` seeds no replay
  instance and needs no `Crypto`.
- Pi: `buildPiRpcLaunch` hands upstream's T3 extension the file bridge (`T3_TOOL_COMMAND`,
  `T3_TOOL_CATALOG`); it registers the catalog's tools under upstream's names, runs each through the
  bridge with arguments on stdin, returns the printed JSON as `structuredContent`, and maps
  `readOnly` to `readOnlyHint`. The bridge launch in `mcpInjection.ts` sets `T3_MCP_BROWSER_TOOLS`
  to `0` because preview is cut. With #61862, `mcpExtension.ts` holds the typed bridge client.
  The HTTP client stays dormant. The helper build embeds the extension for `mcpExtensionSource.ts`
  and the raw worker sources for snapshot and spawn (#61881).
- Pi text generation (`provider-pi/src/server/textGeneration.ts`) loads the workspace's Pi
  extensions (no `--no-extensions`), since one may register the only reachable model providers.
  For the same reason `status.ts` runs no extension-free model listing (#24110), so no Pi model
  and not Pi itself is marked unusable for text generation; its timeout test is not carried.
  `driver.ts` therefore clears a model's rejection after every status check, where upstream waits
  for that listing (`onExtensionFreeModels`).
- `textGeneration/ClaudeTextGeneration.ts` drops plain-text stdout lines before the first JSON
  line, as `ClaudeCli.ts` does.
- Kilo Code is upstream's ACP Registry driver (`@t3tools/provider-acp-registry`, kind
  `acpRegistry`) limited to the local `kilo acp` command: `settings.ts` keeps only `commandPath`
  (default `kilo`), hidden `commandArgs` (`["acp"]`), `customModels`, and `enabled` (default off;
  contracts' `DEFAULT_DISABLED_PROVIDER_DRIVERS` lists `acpRegistry`); `client.ts` labels it "Kilo
  Code", inlines its icon, and has a default instance; `AcpRegistrySupport.ts` keeps only
  local-command `inspect` and `resolve` (no `acpRegistryManagedBinaryDirectories`); `driver.ts`
  reports only local readiness (`canAuthenticate` false, sign-in told to happen in the workspace)
  and no `configurableProviders`, and real sessions set `authenticateOnAuthRequired: false`; the
  probe declines URL elicitation; `driver.ts` keeps `acpRegistrySnapshotReadiness` exported for
  the fork's tests; `testing.ts` exports no Devin, Copilot, Mistral Vibe, or logout helpers;
  `AcpRegistryRuntimeCoordinator.ts` has no URL-auth consent; `adapter.ts` has no Devin, Copilot,
  or Mistral Vibe flavor, no OpenCode (#25879) or OMP (#24012) question-choice flavor, and no
  native logging. `driver.ts` reports the probed agent version whether or not a registry entry
  pins one and always treats the probe cache as local-command; `driver.test.ts` advertises two
  models so the probe's model grace never runs into the package's test timeout.
- Kilo Code native sessions: of upstream's ACP session management only the session list and import
  are carried (Settings → Providers → Kilo Code → **Native sessions**). provider-core's
  `acpSessionManagement` has only `listSessions`; `probe.ts`'s session manager offers no URL
  elicitation or auth method; `ws.ts` serves `server.listAcpRegistrySessions` and
  `server.importAcpRegistrySession` through upstream's `provider/AcpRegistrySessions.ts` (#22155),
  whose import launches without upstream's startup queue and which has no `deleteSession`; `coderServer.ts` provides that service to
  the RPC layer and the runtime coordinator alone (upstream: `layerFromHost`);
  `rpc.ts`, client-runtime's `state/server.ts`, and `AcpSessionManagementSection.tsx` carry only
  those two. Session delete is cut because Kilo Code advertises no `session/delete`; logout and
  agent provider configuration are account and provider management. The section keeps upstream's
  `readOnly` prop (upstream's browser test passes it) and `probe.ts` keeps upstream's
  `managementFailure` reasons for the cut actions; neither is read here. #32409's project-change
  recovery is carried for the session list and import only (reset on a new project, late replies
  ignored).
- provider-acp's `adapter.ts` gives ACP sessions no MCP server (its `acpMcpContext` still sets
  #30361's `T3CODE_THREAD_ID` in the agent's environment whenever a T3 session exists) and sends `t3ToolBridgeInstructions`
  with the first prompt through provider-core's `t3AcpPromptWithInstructions`; `mcpOverAcpBridge.ts`
  and `clientTerminals.ts` stay dormant (cutting them would add about 34 seams), as do the flavor
  hooks Kiro (#14693) added to `adapter.ts` and `AcpSessionRuntime.ts` (steering, fork from turn,
  `compactSession`, `cancelAfterPromptStarts`, `ignoreSessionUpdate`, `configOptionChanges`) and
  `runtimeModel.ts`'s Kiro tool-name parsing; Kiro's package, registration, fixtures, and guide are
  cut. Other cut providers' fixes leave generic hooks in carried code as upstream's, though no
  carried driver sets them: OpenCode's per-folder model catalogs (#24585: the workspace snapshot's
  `models`, `ProviderRegistry.ts`, client-runtime `resolveProvidersForCwd`), Cursor's declined steering (#28980: `ProviderAdapterSteerDeclinedError`,
  `steerFollowUpOfRunId`), and Copilot's ACP `unsetOptionDefaults` and `resendCurrentValue`
  (#35199). OpenCode's post-update hook (#34606) is cut: provider-core `driver.ts` has no
  `afterUpdate` and `ProviderRegistry.ts` runs none; the `beforeUpdate` hook and its
  `prepareUpdate` are upstream's, since Codex stops its warm helper through them. Antigravity's native-goal flavor hook (#35409:
  `supportsNativeGoals`, `readCapabilities`, and the `drainEvents` before capability negotiation)
  is cut from `adapter.ts`, with #44462's `/goal` display that reads it, and so is keeping commands
  running after a failed prompt outcome (#62805, #70231: `keepsBackgroundWork`), which only its flavor reports; the orchestrator's generic native-goal checks are upstream's. HTTP MCP servers
  (#26968) are cut: the adapter's flavors have no `mcpOverHttp` (only Copilot's uncarried flavor set
  it) and `AcpSessionRuntime.ts` takes no `httpMcpServers`.
  `scripts/acp-mock-agent.ts` keeps `T3_ACP_COMMAND_ADVERTISEMENT_DELAY_MS` for the adapter test.
  The user guide is the fork's `docs/user/providers-kilo.md`, adapted from upstream's
  `providers-acp.md` (not carried).
  `instructionStateDigest` hashes on each send, without upstream's per-process cache: the bridge text
  names the thread's own command.
- From the 7a598f56cb sync:
  - A usage limit holds delegated tasks (#69051) per provider instance in `DelegateLaunches.ts`:
    the fork has no sign-in controllers to name a shared account, and no usage hub whose refill
    would release a hold early. `ClaudeDriver.ts` keys a token login's limit by a digest of the
    token, as upstream, computed in the workspace and never logged or stored. Provider-core
    `snapshot.ts` keeps `ProviderUsageLimitsReport` as the limits and their `checkedAt`, and
    `managedProvider.ts` no `usageAuthLabel` or `endpointUnknown`.
  - T3 tools that start a thread without a model (project toolkit `handlers.ts`,
    `WorkflowAgentThreads.ts`) take the workspace default or the first listed model, without
    upstream's out-of-usage fallback (#26164).
  - `ClaudeAdapter.ts` opens its SDK hooks for `onPreToolUse` (#70573) as for the other hooks, with
    no device instructions beside them; `ClaudeCli.ts` passes `PreToolUse` callbacks as it does
    the rest.
- GitHub Copilot is upstream's SDK driver (`@t3tools/provider-copilot`, kind `githubCopilot`), carried
  since the f6e88cec57 sync. `driver.ts` starts the workspace's own `copilot` command over stdio.
  Its seams:
  - No sign-in, account switch, sign-out, usage, or plan limits: `auth.ts`, `usage.ts`,
    `usageLimits.ts`, and `mcpSignIn.ts` are not carried, `client.ts` has no `signInKey`, `driver.ts`
    reports no `usage`, `setup`, or `auth`, and `sdk.ts`'s client handle has no sign-in or quota calls.
    `status.ts` still names the account and its plan. The texts for a signed-out Copilot name
    `copilot login`, its `--host` form, and `COPILOT_GITHUB_TOKEN`. The resumed Auto session
    case in `adapter.test.ts` checks this workspace guidance on a failed model switch.
  - `copilotInstanceEnvironment` (`sdk.ts`) keeps an inherited `COPILOT_GITHUB_TOKEN`, which upstream
    drops with `GH_TOKEN` and `GITHUB_TOKEN`: in a workspace it is the user's own Copilot setup. A
    token in the instance's own `environment` wins. `COPILOT_HOME`, `COPILOT_GH_HOST`, and `GH_HOST`
    pass through as upstream's, so saved, `gh`, and GitHub Enterprise Cloud logins work as they are.
  - T3 tools are the thread's bridge command: `adapter.ts` registers only the user's own MCP servers
    (upstream adds its `t3-code` HTTP server), and the system message carries
    `t3ToolBridgeInstructions`. Upstream approves its own MCP server's calls; `requests.ts`'s
    `isT3ToolCommand` approves a shell command only when it is exactly one bridge call, with nothing
    beside it and nothing the shell would expand.
  - `openClient` (`sdk.ts`) drops up to `STARTUP_PREAMBLE_MAX_BYTES` that a workspace launcher prints
    on stdout before the first protocol message (`dropStartupPreamble`); the SDK would hang on it.
  - No agent feedback, project commands on first use, tool approval requests, push hooks, or
    `trackAgentProcess`, as for the other providers.
  - No native binary: `pnpm-workspace.yaml` drops the SDK's platform packages as upstream does, and
    also `koffi`, which only its in-process runtime loads. `apps/coder-helper/src/build.ts` replaces
    that runtime's module with a stub (`copilotInProcessRuntimeStub`), as upstream's server build does. After a
    sync that updates `@microsoft/copilot-sdk`, check that a fresh install holds neither.
  - `adapter.test.ts` and `fakeCopilotSdk.ts` drop the cut cases and test the token and the bridge.
  - The user guide is the fork's `docs/user/providers-copilot.md`, adapted from upstream's.
- Waiting on background work (#52647): upstream recognizes a `t3_background_wait` MCP tool call in
  Claude's stream. `ClaudeAdapter.ts` recognizes the Bash call of the thread's bridge command
  instead (`CLAUDE_BRIDGE_BACKGROUND_WAIT_COMMAND`, `isBackgroundWaitCommandFor`): a command that
  names `taskIds` must name the waiting task, one that passes its input another way matches any,
  and `"waiting": false` never does.
- A listener's owner (#68930) reaches agents as `T3CODE_LISTENER_OWNER` in each driver's own
  environment, Claude's through `ClaudeCli.ts`; `PortScanner.ts` reads it from `/proc`.
  `CodexAdapter.ts` reloads a session whose tools changed by `toolsFingerprint`, without upstream's
  MCP gateway refresh.
- Claude thread forks have no `forkInOwnHome` (#68387, #68406): the CLI makes the fork itself.
- Background compaction (#53029 Claude, #52992 Codex, each behind its Labs switch) runs upstream's
  `BackgroundCompactionService.ts`; `coderServer.ts` provides `server.ts`'s
  `layerBackgroundCompactionWorker`. The CLI transport has no SDK `forkSession`, so
  `claudePreparedCompaction.ts`'s `claudeCompactionCopier` writes the copy's transcript as the SDK
  does, streamed line by line through `ClaudeAdapter.ts`'s `writeCompactionCopy`: the source's messages up to the cut with their `forkedFrom` fields and without team
  attribution or progress rows, then the session state from the whole transcript. The copy must exist before the CLI opens it: upstream then detaches a running task's
  notification from it (#55950), and the CLI's own `--fork-session` writes that notification as it
  opens. `compactCopy` drops a live fork's `forkSession` option, so the CLI resumes the copy
  itself. The session bounds the streamed copy with `CLAUDE_SESSION_COPY_TIMEOUT`
  (#67432) and skips large sessions as upstream does (#67915). Everything after the copy is upstream's. Thread forks still use the CLI's fork.
  `claimBackgroundCompaction` (#56224) reads the CLI's `getSettings`, which `ClaudeAgentSdk.ts`
  passes through: T3 prepares no summary when Claude's settings set `precomputeCompactionEnabled`
  to false, and otherwise turns the CLI's own precompute off first.
- `project/AgentSessionScanner.ts` declares `resolvePiSessionsDir`, with #54179's global
  `sessionDir`, and provider-pi `maintenance.ts` declares `piHome` (#34726, #53846; upstream
  exports both from Pi's uncarried usage reader); `ImportAgentSessionsDialog.tsx`
  runs the welcome wizard's import step from **Settings → Providers → History**.
- `ProviderAuthService` reports every sign-in, logout, sign-in method removal (#29280), and
  credential transfer unavailable;
  `CodexManagedRuntime` keeps only upstream's resolution contract; `ProviderHostLive` gives drivers
  no credential store.
- `CodexDriver` offers no managed install (`setupMode: "managed"`, so no `compatibility` hook, and
  its lazy adapter leaves out `checksVersionAtHandshake` so the registry checks the version), has
  no `CodexUsageHistory`, and redeems no rate-limit reset credits; `ClaudeDriver` reads no
  organization id, so its one-probe fallback skips the same-organization check; the Claude
  signed-out message names API credentials, not a config directory to sign in (no
  `claudeSignedOutMessage`, #32951). `ModelManifest.layerBundled` serves the bundled manifest with no
  fetch or disk cache, so `coderEnvironment.ts` omits `modelCatalogRefresh` and an opened model
  picker sends no `modelCatalogOnly` refresh (#33511). The server side stays as upstream's
  (`ws.ts`'s `modelCatalogOnly` branch, `ProviderRegistry.refreshModelCatalog`,
  `ModelManifest.refreshOnDemand`); against the bundled manifest it would return at once.
- Runtime modes: Claude and Codex fill upstream's provider-level `supportedRuntimeModes` from
  workspace policy (Claude's `disableBypassPermissionsMode` through `ClaudeCli`, Codex's
  `configRequirements/read`), reporting the safe modes until the first probe and on failure
  (`provider/runtimeModeCapabilities.ts`, `provider/CodexRuntimeModes.ts`). Upstream's own Codex
  check (77bb1d2419, sandbox requirements only, every mode offered when they cannot be read) is
  replaced by it in `CodexProvider.ts`. A healthy Codex is not probed again on the interval, as
  upstream, unless it offers only the safe modes (`shouldRefreshCodexProviderOnInterval`), so a
  failed read is retried; a policy that allows no more is checked as often as before #58147. A mode the provider does
  not offer steps down to the broadest offered mode below it in `runtimeModeConfig.ts`'s
  `resolveCompatibleRuntimeMode` and `RuntimePolicy.providerRuntimeMode`, as
  `delegatedTaskModes.resolveRuntimeMode` already does.
- No metrics: `Orchestrator.ts` and `ProjectService.ts` have no `withCommandMetrics`,
  `ProviderSessionManager.ts` no session or turn metrics, `ScheduledTaskService.ts` no webhook
  metrics, `SecretRequests.ts` no consumed-ref count, `EventSink.ts` no run outcome metrics
  (`RunMetrics.ts`), and `RunExecutionService.ts` no `PreviewAgentActivity`. Provider token
  analytics (#29001) and its service tiers (#29348) are cut: `telemetry/ProviderUsageAnalytics.ts` keeps only its report types and
  the no-op `ProviderTurnAnalytics` reference that `ProviderEventIngestor.ts`,
  `ProviderTurnStartService.ts`, and `RunExecutionService.ts` call, with no analytics layer or
  request ledger; the token usage counts those turns carry are upstream's. `EventNdjsonLogger` and
  `ProviderEventLoggers` keep only the no-op service, so `storageCleanup.ts` sweeps no deleted
  thread's provider event log (#45058), and upstream's shared `logging.ts` rotating writer
  (with #44546) is not carried, since every user of it is cut. provider-core's `maintenanceResolver.ts` and
  `providerStatusCache.ts` log the first cause tag in place of the omitted observability helper.
- provider-core's `maintenance.ts` has no `requireVerifiedLatestVersion` and
  `providerMaintenanceRunner.ts` none of its fail-closed branches (#47244): only the cut
  Antigravity driver sets it. The post-drain ownership recheck is carried.
- `mcp/toolkits/orchestrator/handlers.ts` has no `t3_environment_link` or `t3_environment_unlink`.
- `mcp/toolkits/attachment/tools.ts`: `t3_attachment_prepare_upload` takes a `path` beside
  `upload`, needs storage's services, returns only `attachmentId`, and its description names the
  path instead of a URL to POST to. `handlers.ts` stores the file through upstream's
  `validateAttachmentUploadToken` and `storeAttachmentUpload` (`storeWorkspaceFile`) after checking
  it is an absolute path to a regular file of exactly `upload.sizeBytes`, and refuses a call the
  gateway hub forwards (`client.linked`). Upstream's `core.test.ts` attachment cases run in
  `attachment/handlers.test.ts`.
- `persistence/Errors.ts` has no pairing-link correlation or auth repository errors.

- From the 83119ae8bd sync: `coderServer.ts` provides upstream's `ThreadViewers` (#39502) and
  `WorkspacePreviewRevisions` (#39736) low in `CoderRuntimeDependenciesLive`, `server.ts`'s
  `layerTaskFolders` and `layerWorkspaceFolders` (#35925; upstream folds the latter into its
  workspace layer) in `CoderRuntimeCoreLive` and the runtime layer, and the milestone hub with an
  `OrchestrationMilestones` starter (#40774's carried part, which durable workflows read); the
  asset route's context includes `WorkspacePreviewRevisions`. `ClaudeAgentSdk.ts` maps the `plugins`
  option (#38634) to `--plugin-dir` or `--plugin-dir-no-mcp` (local plugins and `argv` delivery
  only), and `ClaudeCli.ts`'s exit errors carry the SDK's `telemetryMessage`, `errorClass`, and
  exit code or signal (#39299). `provider/Drivers/ClaudeExecutable.ts` is a reduced upstream file
  with only #41086's `claudeProgramReader` and `claudeProgramWasReplaced`, and
  `provider/CodexManagedErrors.ts` a reduced one that classifies only `invalid_encrypted_content`
  for #36643's message rewrite and recovery. `ThreadMessageIntake.ts`
  declares #39027's sign-out error locally (`auth/RpcAuthorization.ts` is cut) and `ws.ts` passes
  `managesProviders: true` (no scopes). `CodexAdapter.ts` gives the user's own stdio MCP servers
  `T3CODE_THREAD_ID` (#39414) and still adds no T3 server. `environmentTheme.ts` runs upstream's
  replacement watcher (#39598) only for a themes directory that is not a symlink, and skips
  upstream's symlink-restore test. `vcs/projectAutoPull.ts` takes #39915's `AwaitStatusFetch`.
  `PullRequestService.servesProject` stays as upstream's though only the cut MCP HTTP server reads
  it. Cut providers' hooks kept as upstream's: fx's per-thread backends (#29388: contracts
  `subProviders` and `modelsRetained`, `ProviderRegistry.ts`, client-runtime
  `providerSubProviders.ts`, `ModelPickerContent.tsx`, `providerInstances.ts`), its cancellation
  hooks in effect-acp and provider-acp (#29399; shared `HostProcess.ts` has no `KernelRelease`),
  and DeepSeek's probe isolation in provider-acp-registry's `probe.ts`; the registry adapter has no
  Hermes, Antigravity, Droid, GLM, or Vibe flavor (#38615, #38659, #38864, #39618), and provider-acp
  `adapter.ts` no Windows ACP MCP call launcher (#39949). Provider-acp-registry's
  `AcpRegistrySupport.ts` keeps only local-command resolution, so #39028, #38839, #37542, and
  #40261's registry install changes are not carried.
- From the 30a7aae9a3 sync: durable workflows (#38882 and follow-ups) are carried behind Labs'
  switch, with their files, runs, and state in the workspace's T3 home (`config.ts`'s
  `workflowsDir`; `Workflows.ts`'s `OFF` message names `~/.t3-coder` and no desktop). `coderServer.ts` provides `WorkflowForge.layer` (over the issue, merge request,
  and project services) and `CoderHub.layer` to the orchestration runtime, `MilestoneHub.layer`
  beside it, and `LayoutCommandApprovalWrites.layer` beside `layerTaskFolders`; `CoderWsRpcGroup`
  serves the `workflows.*` RPCs. There is no `t3 workflow` CLI, eval runner, or `t3-workflows`
  skill, so `mcp/toolkits/workflow/tools.ts`'s `t3_workflow` has no `EnabledWhen` (upstream hides
  it from threads) and `T3ToolBridge.ts` registers `WorkflowToolkit`. Webhook triggers stay inert:
  the helper serves no hook route, though the tool's `hooks` action still lists paths.
  `WorkflowAgentThreads.ts` reads `ServerEnvironmentIdentity` from `coderEnvironment.ts` and starts
  agent threads on the default model selection without upstream's usage-limit fallback; `ws.ts`'s `workflowsAnswer` passes no `answeredBy`, because the
  helper has no client sessions to name (#42515), and the workflow toolkit's `signal` names an
  agent thread's answer `thread <id>`, as `withdraw` does, since agents answer over the file
  bridge rather than a CLI client. Web `useWorkflowThreadOpen.ts`,
  `WorkflowThreadPane.tsx`, and `WorkflowInbox.tsx` (no `viaEnvironmentId`) open an agent step's
  thread only through this client's own connection (#41614's linked-thread reads are cut with
  #39406). The user guide is an adapted `docs/user/workflows.md`, which `WorkflowInbox.tsx`'s
  `WORKFLOWS_GUIDE_URL` links to.
- No managed runtime ceiling (#27197 is cut): `Orchestrator.ts` reads `DispatchModeLimit` without
  `narrowToCeiling` (#41746), `mcp/threadAccess.ts`'s `assertBroadestAccess` compares with full
  access and `McpInvocationContext.ts` has no `runtimeModeCeiling` (#41977), and
  `TaskFolders.ts`'s `projectCommandsForAgent` takes no `maxRuntimeMode` and nothing turns layout
  commands off (`WorktreeMcpService.ts`, `ThreadLaunchService.ts`, `TaskFolders.testkit.ts`,
  `ProjectWorktreeLayoutSettings.tsx`, `worktreeLayoutApproval.ts`, client-runtime
  `contractLabels.ts`). Worktree layout approvals (#42386) are otherwise carried; `ws.ts` reports
  layout commands as `permitted`, since every scope is granted (#41986).
- `coderServer.ts` provides upstream's `ProcessLauncher.layerServer` (#31488) in place of the
  non-blocking spawner; the helper's Node runs Effect's proxy process from inline source (#44095),
  so `apps/coder-helper/src/build.ts` bundles no launcher file. The proxy is spawned with stdin,
  stdout and stderr ignored (`patches/@effect__platform-node-shared@4.2.2.patch`): the helper's
  stdio is its RPC transport, which an inherited fd would turn blocking and a command inheriting
  stdin would read. Upstream's #47067 (bba81027ff, taken early) ignores stdout and stderr only.
  Upstream starts the proxy in a session of its own (#65487), so the hangup when a killed helper's
  Coder 2.25 PTY closes cannot end it before it stops the helper's commands (issue #331).
- `provider/ProviderHostPathWatcher.ts` (#31169: a desktop login-shell PATH that arrives after
  startup) is not carried; `ProviderRegistry.ts`'s `rebuildMissingAndRefresh` stays as upstream's.
- Kilo Code runs text generation through upstream's explicit ACP text generation (#41289).
  `learnedModelOptions.ts` keys its cache on `commandPath` and `commandArgs` only, and #42456's
  registry-index refresh is cut (its live-revision supersede is carried; `driver.test.ts` has no
  index-refresh case).
- `CodexAdapter.ts` reports whether each MCP server failed to start, not whether it needs a
  sign-in (#39921, cut), to `McpProviderSessions.ts`'s `reportStartup` (#54291).
- `ClaudeAdapter.ts` announces no MCP sign-in (#42263 builds on cut #39921) and asks no push-hook
  approval (#42535, cut). Shared `relaySigning.ts` keeps only `stableStringify`, which provider-core's
  `McpProviderSessions.ts` imports; shared `toolOutput.ts` has no `preview_recording_stop` branch
  (#41552).
- From the 99582d429f sync: `ClaudeAdapter.ts`'s descendant poll always reads `ps` (#43212's
  macOS resource monitor table is cut with resource telemetry). Claude's Auto availability (#43162)
  is carried, so Claude's provider-level modes no longer drop Auto for `disableAutoMode`; the
  per-folder limits list it disabled with the reason. `resolveClaudeModeAvailability` takes no `customHome`, since the fork reads the
  home's settings file directly, and `ClaudeDriver.ts`'s `runtimeModeLimitsForCwd` passes it the
  provider environment and upstream's `configDir`; `CoderWsRpcGroup` serves
  `server.getProviderRuntimeModeLimits`. The `claude_auto_mode_unavailable` fixture does not
  export its workspace files (upstream's replay recorder is not carried), and provider-acp
  `clientPolicy.ts` keeps `ACP_RAW_INPUT_PATH_KEYS` unexported (upstream's Antigravity driver also
  reads it). Shared `observability.ts` keeps only #43209's `routineSpan` and `withoutRoutineSpans`,
  which carried services pass to their spans; the local trace file that samples them is cut.
- From the 48308f146c sync: `coderEnvironment.ts` advertises `threadGroups` (#51000, behind Labs →
  Thread groups) and `runScopedThreadWait` (#50798). `mcp/bridge/T3ToolBridge.ts` gives every
  bridged call, including one the gateway hub forwards, `McpInvocationContext`'s `threadGroups`
  from the `threadGroupsEnabled` server setting. The file bridge updates its catalog on setting
  changes and lists `t3_thread_group` only while enabled. The bridge checks the current setting
  before toolkit routing, including on both ends of a forwarded call. The upstream handler
  also checks the setting where the tool runs.
  `peer/RemoteDelegation.ts` takes the waited run's own `resultRun` without asking the peer for
  `runScopedThreadWait`: every workspace the hub reaches runs the helper bundle this gateway
  installed. `ws.ts`'s `withLateScratchRoot` carries only #51212's late scratch root of upstream's
  `withLateConfigDiscovery` (no late editors, remote open targets, or direct endpoints).
  `ClaudeAdapter.ts` sends upstream's background-wait text to bridge sessions as is, since #51045
  dropped its ToolSearch sentence.
- `coderServer.ts` provides `LaunchNotices` (#67080) to the bridged tools. Its restart recovery is
  upstream's, held until startup recovery ends by a `ServerActivation` that only `LaunchNotices`
  gets (`CoderRecovered`); `LaunchNotices.ts` reads the workspace identity instead of upstream's
  environment service.

### HTML renders

- The bridge carries `html_render` only. `htmlRender/HtmlRender.ts` keeps image inlining and
  storage without `preview` or height measurement (work workspaces cannot obtain the headless
  browser); the tool description omits `html_preview` and the mobile scroll-cap sentence. Pages can
  come from an absolute `.html` path (#32833), which `html/handlers.ts` accepts only from
  full-access threads, as upstream does.
- `htmlRenderFromBridgeCommand` (shared `toolOutput.ts`) recognizes a completed
  `t3.mjs html_render` bridge command; `WireProjection` keeps only that compact reference.
- Pages are kept like other attachments; deleting a thread does not delete them.
- `html_preview`'s live theme (#45877) is cut with it: `coderEnvironment.ts` omits
  `htmlPreviewTheme`, `CoderWsRpcGroup` omits `subscribeHtmlPreviewTheme` (`ws.ts` keeps no
  handler for it), and web `ThreadVisitWatermark.tsx` and `useHtmlRenderTheme.ts` keep their form
  from before it.
- `mcp/bridge/advertisedArguments.ts` holds the argument checks of upstream's cut `McpHttpServer.ts`
  (#63189, #63651), so the bridge also refuses unknown arguments and accepts null for optional ones.
- `send_to_user` (#36384) is a bridged tool too: `T3ToolBridge.ts` registers upstream's
  `MessageToolkit`, bridge sessions also get `CLAUDE_SEND_TO_USER_INSTRUCTIONS`, shared
  `toolOutput.ts`'s `sentMessageFromBridgeCommand` and `sentMessageFromTurnItem` recognize a
  completed `t3.mjs send_to_user` command, `ClaudeAdapter.ts`'s `isClaudeBridgeSendToUser` uses it so
  that such a command does not clear a blocked call (#64565), `WireProjection` keeps only its `sentMessage`, and
  `session-logic.ts` renders it as upstream renders the tool item. `ProjectionStore.ts`'s
  `isInlineWorkOutput` counts only `dynamic_tool` items, so a bridged `send_to_user` (a
  `command_execution`) can fold into a collapsed work group in a run of over 150 work items, as a
  bridged `html_render` can.

### Contracts

- `rpc.ts` omits RPCs whose schemas belong to cut modules (chat attachment persistence, preview
  automation, relay, resource telemetry, usage, editor launch, GitHub routing, feedback upload, OTLP
  check) and adds the helper-only methods and `CoderWsRpcGroup`, the only group the helper serves.
  Upstream's `WsRpcGroup` stays dormant (`knip.jsonc` ignores `rpc.ts`'s unused exports).
  `CoderWsRpcGroup` omits `server.getNpmRelease`, `server.getSettings` (#26455, read only by
  upstream's Swift client),
  `server.prepareTriage`, the browser preview's RPCs (it keeps `preview.stopLocalServer` and
  `subscribeDiscoveredLocalServers`), guest share creation, the peer-link RPCs,
  `orchestration.getNativeChildWork` (Antigravity's native child work, #28629), and
  the `sourceControl.signIn*`, `sourceControl.appAccess`, and `sourceControl.starred` RPCs.
- Fields of cut surfaces dropped from contracts: `environment.ts`'s `secretSourceCheck`
  capability (#31723) and `settings.ts`'s `keepAwakeWhileAgentsWork` (#34128) and
  `requireConnectDeviceApproval` (#36419); each is listed under its cut surface. From the
  30a7aae9a3 sync: `environment.ts`'s `HTTP_USAGE_LIMIT_SOURCES_CAPABILITY` and the `http` kind in
  `providerUsageLimits.ts` and `settings.ts` (#41291), `orchestrationV2.ts`'s `pushHooks` and
  `providerPolicy.ts`'s `ProviderApprovalPushHooks` (#42535), `pullRequest.ts`'s `stackAutoMerge`
  (#41809) and its operation error's JSON response (#42956, as for the unavailable error), and
  `server.ts`'s `ServerStartupStatus` and `DatabaseMigrationProgress` (#37209). From the
  99582d429f sync: `providerUsageLimits.ts`'s `unreadProviders` (#43782, with usage sources), and
  `resourceTelemetry.ts` stays deleted (#43212's process identities). `rpc.ts`'s
  `CoderWsRpcGroup` adds #43162's `WsServerGetProviderRuntimeModeLimitsRpc`. From the
  c2e3cec139 sync: `sourceControl.ts`'s `SourceControlFailureReason` and the `reason` on
  `SourceControlProviderError` and `pullRequest.ts`'s `PullRequestListProjectError` (#47725,
  telemetry). From the 70ec4c2d73 sync: `settings.ts`'s `mcpGatewayEnabled` (#47943, the Labs
  MCP gateway).
  `clientRpcPermissions.ts` has no `peerLinks.pairLink` scope check (#41742; pairing is cut).
- `server.ts` (contracts) mirrors `ipc.ts`'s `DesktopUpdateChannelSchema` for
  `ServerSelfUpdateInput`, because `ipc.ts` is not carried; `preview.ts` likewise holds the
  `PreviewAnnotationRect` and `PreviewAnnotationPoint` shapes the image annotation Draw tool
  (#44657, `lib/annotationStroke.ts`, `ImageAnnotationOverlay.tsx`) imports.
- `ServerConfig` omits auth, editors, remote open targets, and observability; the optional
  `lastEventLoopStall` stays in the schema but is never sent.
- `vcs.ts` and `git.ts` add the helper-only ref-status and thread-branch rename schemas;
  `assets.ts` omits native app icons; tool items keep legacy screenshot `artifacts`; rate-limit
  events carry the raw payload.
- From the 43c58fae01 sync: `server.ts`'s `discoveryUpdated` config event and `rpc.ts`'s
  `discoveryDeltas` subscribe option (the fork's `ServerConfig` has no editors, remote open
  targets, or direct endpoints), `checkStampsUpdated`'s usage-limit source stamps (#41291 is cut),
  and `environment.ts`'s `wsAckWindow` (#48440's Ack batching is negotiated on upstream's `/ws`
  URL, which the helper lacks).
- From the 48308f146c sync, fields of cut commits: `auth.ts`'s `bindToSessionKey` and
  `environment.ts`'s `sessionKeyPairing` (#51174, T3 Connect), `device.ts`'s `openedAs` (#51711),
  `issue.ts`'s `ISSUE_CANDIDATES_QUERY_MAX_LENGTH` (#50581, Jira assignee search),
  `orchestratorMcp.ts`'s `OrchestratorMcpThreadForceStopInput` (#50935), `preview.ts`'s
  `canGoBack`, `canGoForward`, and `PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE` (#50624, #50651), and
  `settings.ts`'s `dismissedMcpSignIns` (#51141's MCP sign-in half) and `usageLimitsShowUsed`
  (#49835). `auth.test.ts` drops #49759's credential failure reason case with it.
- From the 00a98a03cb sync: `environment.ts`'s `threadHandoffBlocked` capability with
  `orchestrationV2.ts`'s `handoffBlocked` and `orchestrationV2ShellWire.ts`'s policy for it (#46872),
  `pullRequest.ts`'s artifact schemas and `rpc.ts`'s `pullRequests.artifacts` (#56933), and
  `settings.ts`'s `resolveReportedProviderEnabled` (#57643, which keeps a retired Grok driver
  selectable; web `providerInstances.ts` asks `resolveProjectProviderInstanceEnabled`).
  `CoderWsRpcGroup` adds #57906's `secrets.storePasted`.
- `settings.ts` declares `UsageModelFilter` for the `usageModelFilter` server setting (#28952)
  because contracts' `usage.ts` is not carried; client-runtime's `state/server.ts` and
  `state/environmentServers.ts` have no usage
  atoms.
- Client settings keep `providerPreferencesByEnvironment`, read only as the legacy lists each
  workspace migrates (see [Web state and persistence](#web-state-and-persistence)).

### Terminals

- Terminals reattach with upstream's incremental attach (#48490); the fork's own resume window was
  dropped for it. `terminal/Manager.ts` polls the process table itself, records no metrics, and
  puts no managed ACP directories on `PATH`. `terminal/OutputProtocol.ts` releases one chunk per
  Ack, with no negotiated Ack window (#48440, see Contracts).
- `ThreadTerminalDrawer` opens only URL links (see Servers), never paths, so it has no
  file-metadata link check (#30526: `validateLink`, `onLinkHover`).

### Source control and merge requests

- `source-control-definitions`' `registry.ts` registers only GitLab's definition and the server's
  `sourceControl/builtInDrivers.ts` loads only the GitLab driver on first use (#50226's lazy
  drivers, with no feature flag), so every other kind reads as the generic host; the helper bundle
  still includes it. `sourceControlClients.ts` drops `readHostCredentialSettings` and its types. The
  registry's `parseChangeRequestUrl` and `parseIssueUrl` (core `shared/definition.ts`) reject a URL
  with credentials.
  `canonicalizeGitCafePullRequestUrl` is an identity.
- source-control-core drops the driver's `signIn` and `isRepositoryStarred`, the definition's
  `appSignIn` and `signIns`, and `SourceControlHost.settings.update` and `getWithSecrets` (also from
  the test host). With #23501 upstream’s media request needs no extra `cwd` field. `coderAssets.ts` provides
  `RepositoryIdentityResolver` for upstream's fallback from `cwd` to `repository`.
- `sourceControlHostSecrets.ts` has no secret-reference resolution or invalidation, so
  `server.refreshProviders`' `reloadSecrets` invalidates nothing.
- GitLab's definition (`source-control-gitlab/src/shared/definition.ts`) keeps upstream's author
  links and reference autolinks (#30418, #30524) and its private uploads support (#23501).
  `server/gitLabMediaFetch.ts` streams the uploads API response with the host's workspace
  `glab` login from `GitLabCredentials.ts`, withholding authentication on cross-origin redirects.
  Where it cannot read an upload, fork-only `server/GitLabCliMediaFetch.ts` runs a buffered
  `glab api` in the media's repository (`SourceControlMediaRequest.cwd`): a login held only in an
  environment token, a stored login GitLab refuses, a separate API host, or a GitLab whose private CA
  or proxy only `glab` trusts. An environment token is withheld as in `GitLabCli.ts`, whose
  `checkoutHasOtherHost` is exposed for this.
  When that fails too, the browser is sent to the upload's own URL, so the gateway forwards
  `location`. Uploads on a plain `http://` GitLab load from their own host, as upstream.
  `shared/gitLabMedia.ts` also handles direct,
  already-encoded uploads API paths and resolves legacy short `/uploads/` paths under the project.
  The package exports `server/GitLabCli`, which `ws.projects.test.ts` stubs.
- `GitLabCli.ts` fixes bugs still in upstream (checked against upstream 7a598f56cb): merge
  request URLs reach `glab` as `--repo <url> … -- <iid>`. `glab auth status` lines with a token
  label or `glpat-` token are never surfaced; clones accept only GitLab URLs without credentials,
  query, or fragment and pass `--` before the URL; diff output is capped (`DIFF_MAX_OUTPUT_BYTES`)
  under `CODER_RPC_FRAME_MAX_BYTES`; `GitLabCli` supplies "Merge request not found." as its detail.
- `PullRequestService` omits cross-environment routing (routing identities, verified credentials,
  `expectedAccountId` refs) and runs delete-branch without the verified-credential wrapper.
- `coderServer.ts` uses `server.ts`'s `layerRepositoryIdentityResolver`, whose refine hook lets
  GitLab confirm a self-hosted host through `glab`, and provides `FetchHttpClient`.
- Shared `sourceControl.ts` adds `parseGitLabCloneSource`, which keeps a small table of other hosts
  so their URLs are still rejected.
- Add project and Publish Repository offer GitLab without an opt-in (#34978, which lists only
  GitHub until other hosts are turned on): client-runtime `operations/projects.ts`'s
  `isSourceControlProviderOffered` is upstream's and falls back to the default host, which the
  GitLab-only registry makes GitLab (its `Coder:` note says so), so the
  `offeredSourceControlProviders` setting and **Settings → Source control**'s switch keep
  upstream's shape and can turn GitLab off; `projects.test.ts` expects GitLab.
- `project/RepositoryIdentityResolver.ts` has no `gh repo set-default` remote preference (#35005,
  GitHub's CLI only).
- Review guides: `coderServer.ts` provides `PullRequestReviewGuideService` to the RPC handlers and
  bridged tools; the guide tools resolve only merge requests on a GitLab host the projects use, and
  the service's reader-facing errors say merge request and `!N`.
- The pull-request T3 tools accept only merge requests on a GitLab host a workspace project uses.
- Web merge requests: diffs come over `pullRequests.diff` without GitHub routing; a project's
  default merge method is a workspace setting whose `null` means "last selected"; client-runtime
  `pullRequestMarkdown.ts`, web `markdown/wordsHast.ts` and `PullRequestMarkdown.tsx` use upstream's
  project-relative resolver (#23501). `splitPullRequestBody` still accepts bare GitLab uploads and
  keeps the host label, including in table cells. `PullRequestRef` and the action
  reply patching (#25761) carry no `expectedAccountId`, and `PullRequestService`'s listed-preview
  seeding (#27798) has no pinned-account case; video
  uploads play inline.
- `lib/openPullRequestLink.ts` always offers the "Open link" toast for a commit outside the
  thread's workspace; `changeRequestLinks.ts`'s `isGitLabProject` (also used by
  `findProjectOnChangeRequestHost`) skips checkouts whose provider is neither GitLab nor unknown;
  `gitLabMergeRequestBrowserUrl` replaces the GitHub fallback URL and the definition URL in
  `LinkPullRequestDialog`'s `resolveLinkPullRequestProject`, keeping a self-hosted origin and path
  prefix (nothing sets `RepositoryIdentity.webUrl`). The link dialog accepts `!123`
  (`pullRequestLinkInput.ts`); a plain click opens the panel or page, a modifier click or an
  unreadable MR the system browser.
- `SettingsPanels.tsx`'s Diffs page defines the "Open merge requests in T3 Coder" row, because
  upstream's Integrations page is not carried.
- `pullRequestList.logic.ts`'s filter haystack also matches `!123`.
- Client-runtime `sourceControlClients.ts`'s `changeRequestSigil` (#63955) is upstream's, with `!`
  for a provider it does not know; the merge request menu and panel read it.
  `ThreadRepositorySections.tsx` shows `!N`.
- From the 99582d429f sync: `PullRequestMarkdown.tsx`'s attachment link names the segment's
  `hostLabel` (GitLab or a self-hosted install), and #44042's media-kind probe runs only on the
  signed loopback asset URL. `PullRequestDetailPanel.tsx` is upstream's with the fork's earlier
  patch reapplied (no private badge, auto-merge, maintainer edits, or app-access notice).
  `PullRequestStackMenu.tsx` keeps the plain merge button (no auto-merge) in upstream's
  `SharedTooltipTrigger` form; `PullRequestStackPopover.tsx` and `ThreadPullRequestsPanel.tsx`
  show `!N`.
- `pullRequestEditing.ts` has no `canEditPullRequestMaintainerEdits`, and keeps
  `maintainerEditsChoiceInForce` unexported; GitHub maintainer edits (#25588) have no web control.
- `GitManager.ts`: merge request wording in its ref fetch and uncommitted-changes errors.
- Emoji shortcodes (#39315) are carried as upstream's, which turns them on for GitLab too
  (`githubEmoji`, #62541); `pullRequestMarkdown.logic.test.ts` and
  `pullRequestDetail.logic.test.ts` (#52551) drop the GitHub cases. `2576936451`'s retired-Grok messages in
  `ProviderAdapterRegistry.ts` and `ProviderInstanceRegistry.ts` are carried as upstream's,
  unreachable because no Grok driver is carried.
- Too-large files (#37007, #37898) load their diff on demand as upstream's do. A withheld file's
  section in `GitLabPullRequestCli.ts` larger than `DIFF_MAX_OUTPUT_BYTES` is refused as too
  large, since it reaches the browser in one RPC frame (`CODER_RPC_FRAME_MAX_BYTES`).
- Issues (#19274 and later) are carried with GitLab as the only tracker: the GitLab driver's
  `issues` (`GitLabIssueTracker`), `IssueService`, `ThreadIssueService`, the Issues page, issue
  rows and actions, and the `IssuesToolkit` over the file bridge (`T3ToolBridge.ts`;
  `McpSessionRegistry.ts` lists the `issues` capability). Linear and other standalone trackers are
  cut (see [Cut surfaces](#cut-surfaces)), so `IssueService.ts` serves a reference only from a
  project's own bindings (no #39938 standalone fallback). `CoderWsRpcGroup` serves the `issues.*` RPCs but none of
  the `issueTrackers.*` ones, and `coderEnvironment.ts` advertises `issues`.

### Git layer

- `vcs/GitVcsDriverCore.ts` has no Git metrics or span events; adds `moveWorktree` (renames a
  thread's worktree folder with its branch, under the 5-minute worktree remove deadline) and
  `refStatusLocal` (never refreshes the real index); review file expansion allows up to
  `MAX_REVIEW_DIFF_FILE_BYTES` and fails with `ReviewDiffFileTooLargeError` (its contents decode
  as upstream's, GBK/GB18030 included, #42735); checkpoint commits use the "T3 Coder" identity.
  `pushes` (#56389) only lets a failed push name its pre-push hook: the "approved-push" policy it
  also serves upstream is cut (#42535, see Cut surfaces).
- `vcs/VcsProcess.ts` records no Git command metrics.
- `git/GitWorkflowService.ts` adds `moveWorktree` and `localRefStatus` pass-throughs.
- `vcs/VcsStatusBroadcaster.ts` adds `streamRefStatus` for `subscribeVcsRefStatus` and resolves
  auto-pull with `resolveProjectAutoPull` (`vcs/projectAutoPull.ts`, which honors legacy
  `project.autoPull` and holds upstream's `autoPullProjects` startup step); its `BackgroundPolicy`
  is a Coder stub that always allows work (`shouldRunOpportunisticWork` and #43077's
  `shouldRunHostWork` are always true), so `ThreadPullRequestService`'s sweep runs while the
  gateway holds the helper. `server.ts` provides
  that stub to `layerPortScanner` too, and `coderServer.ts` provides `VcsAutomaticFetchInterval`
  from server settings (it is a `Context.Reference`, so a missing layer would silently use the
  default interval) and `SpawnWorker.layerServer`. `CoderRuntimeStartupLive` also runs upstream's
  interval pull of unviewed auto-pull roots (#43077) after the startup pull, with #54184's back-off
  (`AutoPullPacing`, ported with `autoPullProjects`).
- `review/ReviewService.ts` replaces `getDiffFileContents` with chunked file snapshots
  (`openDiffFileContents`, `readDiffFileChunk`) held in bounded helper memory. The helper advertises
  `reviewFileGroups` for #62390's grouped patch reads over `review.getDiffPreview`.

### Web shell and connections

- `state/primaryEnvironment.ts` makes `primaryEnvironmentIdAtom` the active workspace (the first to
  send its welcome); `__root.tsx`'s `EventRouter` reads welcome events per workspace,
  `state/entities.ts` keeps only `initializeActiveEnvironmentId`, there is no available-editors
  atom, and `usePrimarySettingsAvailable` has no hosted-app case. `SettingsScopeContext.tsx` uses it
  as upstream's `localEnvironmentIdAtom`, because this computer runs no T3 server.
- Always-grant scopes (Coder owns authentication): `useEnvironmentScope`, `readEnvironmentScope`,
  and `useFilesystemReadAccess` grant for a known workspace; client-runtime `commandPermissions`
  authorizes every command and installs the `RpcPermissionGuard`; worktree removal is always offered; `state/terminalSessions.ts` reads terminal scopes
  through `readEnvironmentScope`, and `files/fileSaveSessions.ts` retries a failed save when the
  workspace's connection phase returns to connected, where upstream watches the session's
  write scope (#56115), and refuses a save over `CODER_RPC_FRAME_MAX_BYTES`, which would close the
  connection and retry on every reconnect.
- `connection/platform.ts` registers only the configured Coder workspaces through the gateway.
  client-runtime's `connection/driver.ts`, `connection/index.ts`, `connection/wakeups.ts`, and
  `platform/persistence.ts` drop multi-route checks, credential and profile stores, saved targets,
  onboarding, GitHub routing, host updates, and the mobile `network-changed` wakeup.
  `connection/supervisor.ts` gives the route no kind, so probe timeouts treat it as remote (#25824)
  and the setup clock never pauses for SSH preparation (#29264; `connection/driver.ts` still reports
  the `preparing` stage before its one route), and has no primary-target offline exemption (#29347) or learned-route lease (`ConnectedLease`);
  it passes `refusedRouteIds: NO_REFUSED_ROUTES` and `connection/driver.ts` reports no refused
  routes (#33199), since the one gateway route is never refused;
  `checkHost` never answers (the gateway answers either way); `connectedLeaseEnd` ends a lease only
  on a disconnect. `connection/registry.ts` starts every registered supervisor desired, applies
  every reconcile (no #26511 skip), carries no cached unsupported-host rejection, and has no
  `assertKnownAddress` or `knownAddressOnly`; `connection/resolver.ts` has no remote HTTP prepare
  path. `state/environmentShells.ts` treats every workspace as remote. Upstream's route racing
  (#57086: per-route probe backoff, failover, and cached routes in `driver.ts`, `registry.ts`,
  `supervisor.ts`, `layer.ts`, and `platform/persistence.ts`) is not carried, since there is one
  gateway route.
- Client state as keyed services (#57524) is carried, with the fork's parts of the old `state/`
  atoms in the service that replaced them: `environmentSessions.ts` holds no HTTP session state and
  its `authorize` always passes (Coder authenticates the workspace owner), `environmentServers.ts`
  reuses the session's config input and has no `updateOutcome`,
  `environmentShells.ts` and `environmentThreads.ts` load snapshots and older pages
  over helper RPC with bounded idle retention (so
  `state/threads.ts` exports no `boundedThreadSnapshotHttp.ts`, nor the cut agent feedback), and `clientState.ts`'s layer is a constant because
  there are no subscription options to pass. Web `connection/runtime.ts` provides that layer.
  Upstream's web also provides no `ThreadVisits` or `ThreadViewing` service, so their optional
  reads find none in both.
- client-runtime's `threadSnapshotHttp.ts`, `shellSnapshotHttp.ts`, and `threadHistoryHttp.ts` keep
  upstream's paths but load over helper stdio; shell snapshots use upstream's socket fallback.
  Threads that load while the socket connects (#35071) keep upstream's shell code, but
  `shellSnapshotHttp.ts` keeps only its answer types and a loader that answers none,
  `connection/model.ts`'s `PreparedConnection.descriptor` is never set (no descriptor is read
  before the gateway socket opens), `state/environmentShells.ts`'s `sameConnection` has no
  `httpAuthorization` to ignore, and `coderEnvironment.ts` omits the `shellThreadFamilies` and
  `shellOlderSettled` capabilities, so the browser requests no HTTP shell route; server
  `ShellStream.ts` has no `loadShellUnlessResumable`, which only that route called.
- client-runtime's `rpc/session.ts` opens the socket without upstream's socket frame parts
  (#23758) and `shared/socketFrameParts.ts` is not carried: the gateway forwards whole helper stdio
  frames, and the split lives on upstream's uncarried `/ws` upgrade.
- From the 7a598f56cb sync, client-runtime's `connection/` and `state/` keep the fork's form where
  upstream's mobile launch work (#70499's `hostAnswered`, placeholder rows, and first list read)
  changed them. `rpc/session.ts` carries the known-config digest and `socketOpened`. `state/savedDrafts.ts`
  keeps only the save reporter, and `platform/serverConfigDigest.ts` names no host pressure field.
- client-runtime's `rpc/protocol.ts` builds its client from `CoderWsRpcGroup`, and `rpc/index.ts`
  exports it without the HTTP client; `client-runtime/environment/index.ts` and
  `client-runtime/platform/index.ts` export no endpoint, descriptor, or storage document modules;
  `platform/capabilities.ts` keeps only `TimelineHistoryGaps`, which `connection/runtime.ts` provides.
- `lib/runtime.ts` has no primary-environment HTTP client, relay, DPoP, or tracer; `branding.ts`
  fixes the "T3 Coder" name, so `branding.logic.ts` has no hosted-channel or web-stage resolvers
  and `index.html` has no desktop branding script (the gateway CSP allows only the boot script's
  hash).
- `localApiTypes.ts` keeps the context-menu and confirm-dialog types upstream takes from
  `contracts/ipc.ts`, so `confirmDialog.ts`, `externalLinkContextMenu.ts`, and
  `pullRequestLinkContextMenu.ts` import them from there (with upstream's `detail` and
  `initialFocus`, #24945 and #18187); `localApi.ts` opens every link in a new browser tab (no desktop bridge), after upstream's `isWebUrl` check. `threadNotifications.ts` always badges the favicon; `ThreadNotificationCoordinator.tsx` focuses
  the tab without the desktop reveal; `vite-env.d.ts` declares no desktop bridge or hosted, relay,
  or desktop env vars.
- client-runtime `state/runtime.ts` uses `errors/diagnostics.ts` for `[t3-error]` DevTools reporting
  (see [Authentication](#authentication)). `errors/network.ts` keeps only `UNRESPONSIVE_HOST_HINT`.
- `state/environments.ts` has no relay discovery, `relayManaged`, or `useEnvironmentHttpBaseUrl`.
- A thread whose workspace is not connected shows `WorkspaceConnectionStatus`, as does
  `_chat.index.tsx` after the draft branch (#20183) while workspaces are pending; the
  `/projects/$projectKey` redirect has no auth gate.
- UI language (#31313, #33161–#33166, General Translation v12 in #46460) is upstream's gt-react
  setup: `AppRoot.tsx`'s `I18nProvider`, `appInit.tsx`'s `startI18n`, and translations bundled per
  locale and loaded with a dynamic `import()` (`i18n/initializeI18n.ts`'s `loadTranslations`).
  `initializeGT` is gt-react's server-rendered-app setup, which keeps translations in a plain
  I18nCache; given `loadTranslations` and no General Translation project id or API key, it uses
  that loader and makes no request. Its CDN loader needs a project id, and runtime translation
  needs both credentials and a development build; a production miss renders the source string,
  and gt-react drops any API key it finds in a production browser. gt-react reads them from
  import.meta.env.GT_PROJECT_ID and GT_API_KEY, which Vite exposes only through an envPrefix
  matching GT_ or the gt-react/vite plugin; set neither. `vite.config.ts` carries upstream's
  `@generaltranslation/compiler` plugin for builds only; it hashes messages at build time and,
  without its experimentalSplitTranslations option, emits no loader. gt-react's localStorage
  translation cache belongs to its single-page setup in development with credentials, so it never
  runs here.
  `<GTProvider locale>` reads the generaltranslation.locale, .region and .enable-i18n cookies and
  writes them only through its locale, region and enable-i18n setters, which the fork never calls;
  such cookies have `path=/` and are shared by host, not port, so a forwarded workspace app on
  `127.0.0.1` that uses General Translation can set .region or .enable-i18n=false and change or
  switch off T3 Coder's UI language until the cookie is cleared, as on upstream. They hold a
  locale only, no credential. Upstream dropped its GT patches with v12; the fork carried the
  format, icu and gt-i18n ones, all render-cost caches that v12 does itself. The `gt` CLI and
  upstream's `i18n:generate` and `i18n:translate` scripts are not carried (`apps/web/package.json`):
  they call General Translation's service, and no build or test needs them. Fork-only strings stay
  English; a fork label inside upstream's `msg()` (`Diffs & merge requests`) has no translation
  and shows English. `CoderBootstrap` sits outside the provider. The whole-app translation (#37893)
  is carried in carried files: `i18n/messages.ts`'s call-time `m()`, the Swedish catalog (`sv` in
  `gt.config.json`), client-runtime's marked error text (`errors/translatable.ts`, `i18nMessage` on
  connection errors), and client-runtime and shared code marking strings with `gt-i18n`'s local
  `msg()`/`mSource`, which make no request. Its `gt` CLI checks (`scripts/i18n-check.ts`,
  `scripts/i18n-untranslated.ts`, the `i18n:untranslated` script), the `t3code/no-untranslated-copy`
  lint rule are not carried; `docs/internals/14_i18n.md` is, for its wrapping rules, with a `Coder:`
  note on the catalog-regeneration section. Without the
  standalone-tracker module, `IssuesPage.tsx` shows the server's tracker line in English. The
  fork's own replacements of upstream code keep upstream's wrapping where they keep its text
  (`useFilesystemReadAccess`'s `resolve`, `fileContextMenu.ts`'s `namedClipboardTarget("path")`,
  client-runtime `connection/compatibility.ts`, `supervisor.ts`, and `rpc/session.ts`'s
  `translatableDetail` without the relay hint).
- The UI language follows the browser's languages only: `i18n/locales.ts` and `runtime.ts` take no
  desktop OS language list (#46060).
- App entry: `main.tsx` renders inside `CoderBootstrap` and installs `consoleDiagnostics`;
  `appInit.tsx` starts no provider auth delivery, Electron service, default-theme adoption,
  agent-opened previews, SSH prompt, host-freeze toast, `PermissionUpdateNotice`, desktop update
  notice, browser host, preview title recording, browser profile reporting, favorite-editor command,
  or desktop paste-as-text; `AppRoot.tsx` mounts no `ElectronBrowserHost` or `QuitHoldOverlay`;
  `__root.tsx` keeps the fork's minimal shell; `_chat.tsx`'s `beforeLoad` has no auth gate or
  prompt-link card; `shortcuts/dispatcher.ts` registers no desktop menu actions or preview focus;
  `shortcuts/chatRouteCommands.ts` has no preview commands; `KeybindingsUpdateToast.tsx` has no
  button that opens the config file; client-runtime `state/presentation.ts` shows an available placeholder as
  connecting (no `entry.enabled` or `unsupportedReason`); `lib/bootError.ts` keeps reload and error
  details only.
- `AppSidebarLayout.tsx`: `readUsagePageOpen` is always false; no desktop menu-action
  forwarding, fullscreen insets, or preview keybinding context.
  `shortcuts/commandPaletteCommands.ts` reads `usagePageOpen` as false and has no usage or preview
  commands.
- `ProviderUpdatesAction.tsx`'s Update all has no `quiet` option, per-machine callback (#57722), or
  returned runs, and no
  `useCheckProviderUpdates` (#33538; only the desktop About section's Check for Updates and the
  sidebar's `SidebarUpdatePill.tsx` call it),
  and
  `ProviderUpdateRun` no environment id (no "Update everything"). `index.css` drops the `wco`
  variant, drag regions, and desktop resize inset; without `lib/windowControlsOverlay.ts`,
  `ui/tooltip.tsx`, `AppRouteModal.tsx`, `ui/command.tsx` (#28223), `ui/dialog.tsx` (#33125), and
  `chat/McpAppFrame.tsx` (#38303) read a zero titlebar height,
  `chat/ZoomableImage.tsx` sizes to the window, and
  the sidebar sheet gets no inset. `env.ts` reports `isElectron = false`.
- `chat/McpAppFrame.tsx` passes the gateway's origin as `appOrigins` to shared `threadLinks.ts`
  (upstream passes none there), so a copied gateway thread URL opens in-app. `ChatMarkdown.tsx`
  passes the page's origin as upstream does (#53431), without its configured hosted app.
- Branding: `ui/standalone-page.tsx`'s wordmark reads "T3 Coder", `SidebarChrome.tsx`'s logo link
  is "T3 Coder home", `QueuedRunsControl.tsx` says "Sent by T3 Coder", and `PullRequestsColumn.tsx`
  labels its F6 area "Merge requests".

### Web chat, composer, and files

- `browser/useOpenLink.ts` (#36392) and `browser/useOpenInSystemBrowser.ts` are the only carried files of web's cut
  `browser/`: upstream's link opener without the in-app browser preview, sending every link to the
  system browser through `shell.openExternal`, which opens only what `isWebUrl` accepts.
- `ChatView.tsx`: no browser or device panels, mini-player, automatic machine placement,
  self-update or version-skew banners, usage-limit panel, feedback upload, `OpenInPicker`, or
  favicon store; `state/projects.ts`'s last-used-project fallback (6f8c7433d0) waits for no primary
  environment and treats every catalog entry as enabled, as does `state/presentation.ts`'s
  `environmentUnreachableAtom` (#42048, a missing entry only); the active workspace stands in for the primary environment and drafts read their
  route workspace's config. The modules upstream split from it carry the matching cuts:
  `RightPanelSurfaceContent` renders nothing for browser and device surfaces;
  `useRightPanelSurfaceClose` closes no preview sessions; `useSystemComposerBanners` shows only the
  offline or reconnecting banner, whose Reconnect only retries; `useDraftEnvironmentRouting` keeps
  only the manual machine switch; client-runtime `state/composerDispatch.ts` has no `/usage-limits`
  or Codex `/feedback` (#32912); `useComposerSend` has no feedback upload, `/usage-limits`, load
  balancing, or preview-annotation send (`composerSend.logic.ts` has no load-balancing helpers), and
  its `/side` text-only check reads no annotations; `useRightPanelActions` has
  no browser or device surfaces, so no `embedded` flag; `useChatTerminalActions` opens no script
  preview; `useProjectCloneBanner` shows no file-copy banner; `useComposerResume` and
  `useThreadLifecycle` call no `clearUsageLimitsFor`; `ThreadErrorBanner` and `ChatBannerLane` take
  no error code; `ChatOverlayHosts.tsx` has no device setup host.
- `useTimelineRewind` reads the message's images back through the helper instead of
  `chatViewSend.ts`'s `prepareRevertedMessageAttachments`.
- `chatCanvasLayout.ts` has no preview obstacles (it accepts `findBar` and ignores it).
- `RightPanelTabs.tsx` is upstream's strip and `PreviewPanelShell` without browser, device, and
  preview surfaces or per-tab memoization (#20853); never-opened preview surfaces get a plain title
  and icon. Its inline tabs render `RightPanelTabContent`, which reads a side chat's shell for the
  tab's title and state where upstream's memoized `RightPanelTab` does. Mouse back and forward
  over the panel (#30882) use `preview/thumbButtons.ts` with no preview surface to step, so they
  only keep Chromium from moving the main chat. The branch toolbar's workspace options are never primary and use the server's machine
  kind, with no "Auto balance" or server-update control; the branch picker adds "Rename current
  branch…" (`vcs.renameThreadBranch`).
- Preview annotations, element captures, and SnapShot frames are absent from the composer and
  timeline: `useComposerContextImport.ts` skips their records, `ComposerAttachmentStrip.tsx` and
  `TimelineUserMessageRow.tsx` show no SnapShot frames, `composerCommandKey.ts`,
  `useComposerStash.ts`, `useQueuedRunEdit`, `ChatView.logic.ts`, `chatViewSend.ts`, and
  `pendingUserInput.ts`'s `answerContextRecords` (#36357) carry no annotations, and `questionAttachments.ts` has no SnapShot draft tracker.
  #44657's image editing is carried without SnapShot: `ExpandedImagePreview.tsx` takes no
  `onCopySnapshot`, `ExpandedImageDialog.tsx`'s edit button has no accessibility-details case, and
  `ComposerAttachmentStrip.tsx` and `ChatComposer.tsx` pass only `onSaveImageEdit`.
- Shared `usageFormat.ts` keeps only upstream's `formatCount`, which `work-log/presentation.ts`
  reads (the rest belongs to the usage dashboard); native app icons fall back to the tool glyph; client-runtime's
  `state/attachments.ts` keeps `isAssetAttachmentNotFoundFailure` private.
- Markdown (`ChatMarkdown.tsx`, `chat/ChatMarkdownMedia.tsx`, `chat/MarkdownFileLink.tsx`):
  workspace media load from signed asset URLs and a missing file names the workspace and path;
  `MarkdownFileLink` never gets `onOpen`, `onOpenInBrowser`, or `onReveal`, and the link menu never
  offers the integrated browser; relative and non-web links render as inert text; GitLab references
  open directly (`confirmBeforeOpen` false, the candidate URL is the link itself).
- Files and search UI: previews load from signed asset URLs, and HTML files are detected locally
  (`isBrowserPreviewFile` lives with the in-app browser); `fileContextMenu.ts` keeps
  `resolveFileContextMenuAbsolutePath` but offers Open in Files and Copy path; the Git actions
  dialog opens changed files in the Files surface (`openFileSurfaceStable` through
  `ThreadDetailsPanel`'s `onOpenFile`), mapping repository-relative paths to the thread's folder,
  and closes, keeping its commit message; `projectFilesQueryState.ts` has no `isFile`.
- Diff panel (`DiffPanel.tsx`): expanded context loads through the chunked review RPCs
  (`createChunkedGitDiffFileContentsLoader`), a file over the limit is listed in
  `DiffFileExpansionErrorNotice`, and a file title opens the Files surface with no local-editor
  fallback.
- `patches/@pierre__diffs@1.7.0-beta.4.patch` appends hunks that let a contents loader return `null`
  (`FileDiffContentsLoader` and `LoadedPartialDiffContents` types, and `handleFilesLoaded`'s
  guard), which 1.7.0-beta.4 still lacks; `pullRequest/guide/GuideExcerpt.logic.ts` passes that
  `null` through. Both chunked loaders in `lib/diffFileContents.ts` apply upstream's patch check
  (#28056, `reproducesPatch`); its tests drive the merge-request loader, since upstream's
  `createGitDiffFileContentsLoader` is replaced.
- Project actions: repository actions come from `projects.getConfig`, which drops `iconPath` and
  script preview fields; the editor has no preview URL; the thread details card has no Open in or
  usage items, so `threadDetailsUsageEnabled` is never read and the Context window item (#27892)
  starts hidden. `chat/ThreadDetailsUsage.tsx` keeps only `ThreadDetailsContext`, so
  `ThreadDetailsUsageInput` carries only `contextWindow`.
- Servers (`chat/ThreadServersPanel.tsx`): selecting an unforwarded server is **Forward** in place
  of opening the browser panel (`coder/serverForwards.ts`): the gateway's
  `/api/port-forwards/free-port` picks the server's port or the next one free on `127.0.0.1` and
  unused by a saved TCP rule, the browser saves an ordinary rule through `useCoderSettingsConfig`,
  waits for the forward's `ready` status (Coder's `Ready!` line, up to `FORWARD_READY_TIMEOUT_MS`),
  and points a tab it opened during the click at `http://127.0.0.1:<local port>/`; a forward that
  never runs is removed again. A forwarded row shows its local address, opens it, and adds **Stop
  forwarding**, which removes the rule; stopping the server keeps the rule. No modified-click
  system-browser open (no desktop shell). Client-runtime's `state/preview.ts` keeps only
  `discoveredServers` and `stopLocalServer`, and shared `preview.ts` only the loopback checks.
- Localhost links (#44452): chat and terminal links go through upstream's
  `browser/useOpenInSystemBrowser.ts` (from `useOpenLink.ts`, `ChatMarkdown.tsx`, and
  `ThreadTerminalDrawer.tsx`), whose forward step is Forward's: an http(s) link to localhost,
  127.0.0.1, ::1, 0.0.0.0, or [::] in a connected workspace reuses that workspace's saved TCP rule for the port
  once Coder reports it running, starting a stopped or failed one again (`findServerForward`,
  `readyServerForward`), or saves Forward's rule and waits for it (`forwardServer`), with a tab
  opened during the click, then opens `forwardedServerUrl` with the link's path, query, and
  hash. A loopback link to the gateway's port opens directly. Wildcard hosts still use a forward on that port;
  a disconnected workspace shows upstream's "runs on another machine" error, a failed forward
  its own error, and a blocked tab the forwarded address. There is no desktop forward or
  private-address fallback (`browserTargetResolver.ts`, `state/portForwards.ts`).
  `useOpenInSystemBrowser` reads `coder/coderContext.ts`'s `CoderForwardsContext` (only the saved
  configuration and its save, so link handlers do not re-render on each latency probe), and
  components rendered outside `CoderBootstrap` never forward. Chat anchors keep the native `_blank` for every other link and
  add upstream's localhost click and middle-click handling; the terminal opens URL links only.
- The worktree setup card says "Use project checkout"; `ChatComposer.tsx`'s `addComposerFolders`
  always takes the remote-environment branch and its toast. Its handle has no
  `attachmentLimitFor` (#46418), whose only caller is the cut browser capture in `PreviewView.tsx`.
- Command palette (`CommandPalette.tsx` and its split modules): every workspace is remote; Add
  project always shows the workspace picker, which also lists unconnected workspaces and connects
  the chosen one, runs workspace discovery once, and opens connection settings with no Coder domain;
  there is no desktop or WSL folder picker, browser preview, usage page, or file manager action
  (so client-runtime `operations/projects.ts` has no `getCloneDestinationForPickedFolder`);
  review actions say merge request.

- From the 83119ae8bd sync: `files/fullFileText.ts` (#40631) provides `FetchHttpClient` itself,
  since the web runtime has no primary-environment HTTP client and the signed asset URL is
  same-origin; `useHandleNewThread.ts` (#41070) reads project files through the fork's
  `hooks/useT3ProjectFile.ts`, which adds `peekT3ProjectFile`; `ThreadDetailsUsage.tsx` takes only
  #38789's tick clamp and style for the context row (no pace text or `/usage` link);
  `SecretRequestCard.tsx` and client-runtime `secretRequest.ts` carry #31257's fields and
  show/hide without the provider-reference answer (`SecretRequestReply` saves or declines), and
  server `SecretRequests.ts` declines any other answer; client-runtime `rpc/session.ts` takes
  #21667 and #41037 without the relay hint or location in socket failures.
- Pasted API keys (#57906) and typed secrets (#60929) share the same path. The attachment menu
  and `/secret` open `AddSecretDialog.tsx`. `PastedSecretChips.tsx` and the dialog take values only,
  without a provider picker, reference input or reference capability. `secrets.storePasted` goes over helper RPC to
  `ws.ts`, which writes each key to a private file in the workspace's secret request store, with no
  secret resolver. Unsecured keys live only in `chat/pendingKeys.ts`'s page memory: they never reach
  the draft store, the prompt stash, the queue, the browser's storage, the gateway's disk, or a log.
  `ChatComposer.tsx` stages a recognized key even before the config reports `pastedSecretFiles`,
  so a key pasted while the config loads stays out of the saved draft; only Secure waits. The
  console report in client-runtime `rpc/client.ts` withholds this call, `secrets.answerRequest`,
  and `server.updateSettings` (an MCP server's header and environment values), whose failure
  causes can contain the secret, and marks their errors reported so the command reporter skips
  them too (`withholdErrorCause`).
- Screen-share masking (#57681: `hooks/useBroadcastMode.ts`) is carried as upstream's.
- From the 99582d429f sync: #42671's shared tooltip covers the fork's own files too (one
  `SharedTooltipProvider` in `routes/__root.tsx`, inside the fork's `AnchoredToastProvider`).
  `ChatMarkdown.tsx` downloads every file link (#43833; no app bundle opens from a Linux
  workspace) and opens sandbox file links in the file preview (#43525).
  `useComposerContextImport.ts` (#44226) imports pasted images with no SnapShot source and no
  preview annotation. The
  runtime-mode limits (#43162) reach `runtimeModeConfig.ts`, `ComposerContextPermissions.tsx`,
  and `ChatComposer.tsx` without a managed ceiling. `useDraftEnvironmentRouting.ts` takes #43205,
  #43394, and #43865's destination workspace default for the manual machine switch with no triage
  session; #43401's auto-balance part is cut, though its shared `lib/draftWorkspaceDefaults.ts` is
  carried, and `retargetDraftWorkspace.ts` reads `t3.json` through the fork's `useT3ProjectFile`.
  #44015's EPUB captions and narration are carried, with `ui/button.tsx`'s `sm-touch` size; its
  mobile WebView page is cut. `SidebarChrome.tsx` has no desktop history buttons, and
  `ThreadTerminalDrawer.tsx` opens no path links, so #43088's grep link detection reaches only
  `@t3tools/terminal-ghostty`'s `links.ts` and its surface.
- From the 48308f146c sync: the subagents panel (db982ed7f4) opens a remote subagent through
  `coder/remoteThreadOpener.ts` (`ThreadSubagentsPanel.tsx`) only while its workspace is connected,
  with no linked-thread surface in `RightPanelSurfaceContent.tsx` and no `subagentThreadTarget` in client-runtime
  `threadSubagents.ts`. Thread pop-outs (#49694) are carried without the desktop bridge's window
  raise and allow calls (`threadPopoutStore.ts`, `ThreadPopoutHost.tsx`), and `ChatView.tsx` focuses
  no browser preview. `AssistantCitationCommentEditor.tsx`'s handle has #51578's `confirmDiscard`
  but no `finish` (voice input is cut). `ChatComposer.tsx`'s `canAddProvider` (#51065) is the
  provider scope alone (no managed policy). `state/environmentShells.ts` (#51977) waits only for a ready
  catalog, since no primary environment is expected. `threadDetailsItems.ts`'s `defaultVisible`
  has Repositories follow Git actions (#50033) with no Usage flag. Client-runtime
  `threadExecution.ts`'s `compactBackgroundWorkLabels` (#49919) labels merge request watches `!N`.
  `ThreadVisitWatermark.tsx` subscribes to no `html_preview` theme (#45877).
  `docs/user/thread-sidebar.md` describes thread groups for workspaces and does not document pop-out
  windows.
- From the 27a7299ec7 sync: thread pop-outs with their own panels (#51939) stay inert as above, with
  no `preview.toggle` command, macOS window-button tracking, or `revealWindow` call
  (`ThreadPopoutHost.tsx`, `threadPopoutStore.ts`, `ThreadHandoffDialog.tsx`,
  `useSystemComposerBanners.tsx`), and `sideChatPane.ts` has no linked-thread opener.
  `_chat.index.tsx` has no bounded wait for a primary server (#54910) and prefers a project of a
  connected workspace. Web `state/server.ts` takes keybindings from the first connected workspace,
  since no environment runs on this computer (#53884). `ThreadHandoffBanner.tsx` has no switched-off
  machine check (#54732): workspaces have no off switch. `CommandPalette.tsx` copies thread links
  with the page's origin (#54976). `scopedSettings.ts` keeps the fork's "does not support this
  setting" text (#55503 compares app versions, and the gateway installs every helper).
  `PullRequestRow.tsx` has no private mark (#53307's row).
- From the 7b52a9bfdb sync, `RemoteDelegation.ts` coordinates shared answers per parent through
  the hub (#60670). `projectAutoPull.ts` carries #62302's backoff for missing project folders.
  `gitIndexStat.ts` reads index flags for checkpoints without local clone restats. The large
  import test in `GitVcsDriver.test.ts` uses more, shorter paths on macOS for the same byte budget.
  `OutputProtocol.ts` adapts the send window with one acknowledgement per chunk (#62384).
  `CodexAdapter.ts` applies #62394 to user-supplied servers. T3 tools still use the file bridge.
  `scheduledTaskModel.ts` applies the workspace provider switches without managed policy.
  `pullRequestStack.ts` carries saved stack navigation without stack actions. The task templates
  and thread search description use merge-request wording. `sharedSettings.ts` retains the loading
  checks, and `attachmentUploads.ts` takes the retry predicate without the mobile outbox.
  `MarkdownThreadLink.tsx` subscribes to its saved workspace without peer readers.
  `revealThreadTerminal.ts` and `closeRightPanel.ts` have no floating preview. `visibleClock.ts`
  runs in the browser. `composerFocusRedirect.ts` has no WSL paste bridge, and the file preview
  suite omits the encrypted ODT fixture.
- From the d39a0b1a31 sync: the shared client code of #58484 is upstream's packages, with the fork's
  seams moved with it: `terminal/ghostty/host.ts` hosts `packages/terminal-ghostty`.
  `TimelineRowParts.tsx`, `timelineRowContext.ts`, and `TimelineUserMessageRow.tsx` have no guest
  author or read-aloud state. Client-runtime `state/peerLinks.ts`'s `subscribeMovedThreadDrafts`
  (#59951) follows every workspace, since none can be switched off.
  `useDraftEnvironmentRouting.ts` takes #59486 without load balancing.
  `SidebarEnvironmentFilter.tsx` (#25069; passed no primary id by `SidebarProjectScopeMenu.tsx`)
  labels no workspace "This machine", since every one is remote.

### Web state and persistence

- The query key normalizer in client-runtime's `state/pullRequests.ts`,
  `pullRequest/filesViewedStore.ts`'s scope key, and web `state/pullRequests.ts`'s
  `filesViewedAnswerKey` (#24151) drop `expectedAccountId`.
- `hooks/useSettings.ts` runs `startModelPreferencesMigration` with the legacy lists from the
  workspace's `providerPreferencesByEnvironment` entry, falling back to the global lists
  (`legacyModelPreferences`).
- `storage.ts` keeps the IndexedDB environment cache without the connection catalog, credentials,
  or GitHub routing permissions; `threadRetention.ts` caps idle thread snapshots by entries and
  size.
- Cached data and drafts are cleared only when a workspace leaves the Coder config (stopped and
  disconnected workspaces also leave the platform registrations); the mapping is memory-only.
- client-runtime's RPC session subscribes with upstream web's config options (keybinding
  overrides, sparse settings, environment themes, on-demand catalogs with digests, provider status
  deltas, and model capability profiles) without its usage-limit and host-pressure options, as
  `rpc/session.ts`'s `SESSION_SERVER_CONFIG_INPUT`, which `state/environmentServers.ts` reuses so it shares
  the session's stream (its `updateSettings` always asks for a sparse result, and its keybinding
  mutations for overrides only). Its refresh always
  asks for on-demand catalogs (and upstream's `machineCatalog` when the held lists are stale) but
  never `omitProviders`. The session sends no batched Acks (#48440;
  its idle-only pings are carried and pass through the gateway to the helper) and no
  `discoveryDeltas`. `ws.ts`'s `withConfigDeltas` covers providers only, and
  `serverConfigProjection.ts` applies no `discoveryUpdated` event or usage-limit source stamps
  (see Contracts); the rest of the server side is upstream's.
- `threads.historyPage` takes #55127's `throughStart` (`rpc.ts`, `coderWs.ts`, client-runtime
  `threadHistoryHttp.ts`), as upstream's HTTP route does. client-runtime's
  `connection/supervisor.ts` wakes a failed setup on `isApplicationActiveWakeup` (#54342), since the
  fork's `wakeups.ts` has no network-changed signal.
- `state/environmentThreads.ts`'s `saveLatestPage` (#59955) loads the page through the supervisor's
  helper session, where upstream uses its HTTP snapshot route.
- Mobile's steady thread list (#34596) is not carried: no `state/steadyShells.ts`, its `shell.ts`
  re-export, or `threadCommands.ts`'s `rowActionsAtom`; `threadInbox.ts`'s stale-exit fix is.
  `state/runtime.ts` has no `queryConnectionAtoms` (#59475): a successful resume probe publishes no
  new connection state here, so no query refetches for it.
- `state/server.ts` (client-runtime) and the web provider list stay limited to the helper's methods
  and the five drivers (`isCoderProviderDriver`, shared `coderProviders.ts`: a driver missing there shows
  in the composer, but picking its model does nothing); `providerClients.ts` registers only those, and the
  Add provider dialog shows all five with no "Show more" fold or ACP Registry search (#25753).
- `ProviderSettingsPanel`'s `ProviderInstanceRow` passes no ACP sign-in, managed Codex runtime, or
  provider setup section (`ProviderInstanceDetail` gets `acpProjects` for Kilo Code's native
  sessions), and
  `ProviderSettingsPanel.tsx` grants operate access (`operateAccess`) without the remote-session check.
- Favorite environments (#49354) keep upstream's pin UI (`BranchToolbarEnvironmentSelector.tsx`,
  `CommandPalette.tsx`, the sidebar), but upstream stores pins in the connection catalog document,
  which the fork does not carry. client-runtime `platform/persistence.ts` adds an
  `EnvironmentPinStore` reference (session-only by default), `connection/registry.ts` reads and
  writes pins through it without reconnecting, `connection/catalog.ts` adds `pinned` to an entry,
  and `state/connections.ts` exposes `setPinned`; web `connection/environmentPinStore.ts` keeps the
  pinned workspace ids in this browser's `localStorage` (non-secret, boundary 9) and
  `connection/storage.ts` provides it. A removed workspace keeps its pin.
- `state/environmentThreads.ts`'s `localKeepAliveEnvironmentIds` (#48443) returns none: every workspace is
  remote (helper stdio over `coder ssh`), the active workspace that stands in for the primary
  environment included, so no running thread keeps a background detail stream.
- `state/clientHostEnvironment.ts` answers false for every workspace (the gateway's loopback URL is
  not the workspace's machine), so file previews never treat a workspace file as local.
- client-runtime `state/pullRequests.ts` carries #48507's scoped refreshes without upstream's pull
  request router (`state/pullRequestRouting.ts` is not carried). The workspace always answers, so
  the detail, preview, and linked-summary queries' `onAnswer` record the reply's `projectId` as the
  serving project, which upstream's router reports when the origin answers.

### Settings

- Upstream's layout, pages, navigation, and search with Coder's Connections, Providers, GitLab, and
  background-activity panels; no access, browser, devices, SnapShot, diagnostics, Integrations,
  secrets, pairing, or `keybindings.json` editor pages. `_chat.settings.connections.tsx` renders the
  Coder deployments, workspaces, port forwards, and workspace links. `SettingsSidebarNav.tsx` and
  `useAvailableSettingsSearchItems.ts` take no settings scope search and have no T3 Connect sign-in,
  local backend, cloud, or WSL entries; `movedSettingsPath` never points at a cut page; Labs' Beta
  section has no guest links or Simlock row; `WorktreesSettings.tsx`'s Fast worktree checkout row (moved
  from Labs in #69000) describes only the prepared worktree, the half that runs on Linux; About has no
  mobile app row, Welcome page row (#33209), privacy link, or update track switch.
- Search carries `sourceControlHostSearchItems` but not `SOURCE_CONTROL_HOST_LABELS`; the MR link
  target row lives on Diffs with GitLab search terms. Agent-credit removal applies only to GitHub
  merges, so `ProjectDefaultsSettings.tsx` has no `removeAgentCreditsOnMerge` row and search has
  no "Remove agent credits when merging" item.
- Appearance's **Add theme** is `ThemeImportDialog` without the remote catalog or desktop picker.
- Each workspace row carries `EnvironmentIconMenu`; the helper reports no `platform.machine`.
  `environmentTransportLabel` names every workspace "Coder workspace", so
  `useEnvironmentTransportLabel` ignores the prepared connection; older links naming one checkout
  resolve to its group.
- `ProviderModelPicker.tsx` has no `ChatGptSharingControl`, inline or in the docked list footer
  (subscription plans are out of scope).
- Providers lists only the five drivers, without sign-in, setup, managed install, per-instance
  environment variables, ACP registry, or usage-limit sources (`settingsSearch.ts` has no "ChatGPT
  account" term, #44547); Source Control appends GitLab workspace status; update checks and the health interval do not mention model catalog updates.
- `ProviderSettingsPanel.tsx`, `ProviderInstanceDetail.tsx`, and `ProviderSettingsForm.tsx` keep the
  plain value and `SecretInput` for secret fields (no secret sources). There is no Account section,
  and the form takes no `part`: no carried provider has sign-in fields or accounts there.
- Client-runtime's provider settings modules (#62888), which upstream shares with mobile, carry what
  the web page uses: `providerInstanceSettings.ts` has no managed policy, sign-in, account setup,
  managed ACP binaries, or session scopes; there is no `providerEnvironmentVariables.ts` (no variable
  editor); `providerSettingsForm.ts` has no secret references; and `state/newThreadProject.ts`
  (#62732) checks no managed policy. `pullRequestActivityFilter.ts` keeps only the comment rules the
  web reads (#36318).
- Labs' Beta section carries **Delete old tool calls** (#63120), off by default; `coderEnvironment.ts`
  advertises `deleteOldToolCalls`. `StepRetention.ts` keeps bridged `send_to_user` and `html_render`
  commands, which no `inline_work_output` mark protects as it does upstream's tool items.
- Background activity uses upstream's profiles without power-monitor intervals or lock pauses.
  `hooks/useEnvironmentDisconnectDelay.ts` keeps only `useEnvironmentStateHeldFor`.
- Scheduled tasks: no "On webhook" option, URL, token rotation, signature, filter, replay, or
  coalesce fields, Deliveries dialog, or "Listening" status (no inbound webhook route); webhook
  tasks created another way keep their schedule but never run or offer Run now, and the
  `schedule_task` tool description (orchestrator `tools.ts`) says so.
- `useNewProject.ts` suggests no app access after publishing; `state/sourceControlActions.ts`
  neither.
- From the 99582d429f sync: `useSettingsSectionPrefetch.ts` (#42567) prefetches no peer links for
  Connections; `ProviderSettingsPanel.tsx`'s `readOnly` gate stands alone (no managed policy);
  `settingsSearch.ts` keeps `SETTINGS_NAV_GROUPS` (no secret-provider variant, as secret providers
  are cut); `ProviderInstanceDetail.tsx` has no `ProviderEnvironmentSection`.

### Migrations

- `persistence/Migrations.ts` is upstream's registry with the same IDs; the auth migrations (20–22,
  31, 32, 41, and T3 Connect's device approval 090–091, #36419), peer links (070, 071, 120),
  Linear's bindings (097, #19274), its teams and accounts (103 and 109, #40023 and #39179), agent
  feedback (108 and 121, #35871), Home Screen widgets (148 and 149, #56206 and #56597), the guest
  share index (152), the usage history index (153), and automatic provider updates (177, #62932)
  keep their IDs and create nothing. Of
  upstream's scanning migrations, only 139 and 185 prefetch pages here. Entries
  are `() => import()` loaders as upstream's (#57461), and the omitted ones share
  `omittedMigration`; the bundle inlines them. `CoderMigrationHistory.ts` finishes the
  fork's old renumbered registry (IDs 41–58 with the `CoderLegacy/` migrations 050 and 055) and
  rewrites the history to upstream's IDs before upstream's migrator runs, reconciling a V2 preview
  ledger first. `migrationEntries` stays exported for those tests; `Migrations.test.ts` omits
  #26288's file-name check. It logs literal messages without the started line, because shared
  `databaseMigrationLog.ts` serves only the desktop's readiness wait (#35056). Upstream's refusal of
  a database from a newer build (#54688, `checkMigrationHistory`) judges a pre-adoption ledger by the
  history it is rewritten to (`adoptedHistory`), and `databaseMigrationHead.ts` keeps only
  `missingDatabaseError` (no desktop update preflight). New migrations take
  upstream's next ID; never add a Coder-only ID.

### Wording

- User-facing text says "merge request", "MR", and `!123` wherever upstream says "pull request",
  "PR", or `#123`, and "T3 Coder" for "T3 Code": the web panels, composer, settings, toasts, and
  keybinding labels; the strings the web shows from client-runtime and shared; and the agent-facing
  server text (`pullRequestWatch.ts`, `PullRequestWatchReactor.ts`, `PullRequestWatchService.ts`
  and `pullRequestTarget.ts` (#33389),
  `ClaudeAdapter.ts`'s background-move instruction,
  `mcp/toolkits/pullRequests/tools.ts` and its handlers' ambiguous-repository error, the
  orchestrator's unconfirmed-answer error, `GitManager` errors, workflows' `WorkflowForge.ts`
  errors and `WorkflowEngine.ts` trigger text, `RestartBackgroundNote.ts`, and provider-core
  `promptSuggestion.ts`, whose filter matches the watch update's "merge request !N").
  Client-runtime `workflows.ts` labels a merge request chip `!123`. Identifiers, wire names, and search haystacks keep upstream's spelling; the composer
  trigger stays `#`; `runtimeInstructions.ts` stays upstream's. GitLab's definition supplies "MR"
  wherever upstream reads a host's terminology, and `!123` is applied by hand. Text for paths GitLab
  never reaches (native stacks, `PullRequestsUnavailableState`'s GitHub link, GitHub-only rows)
  stays upstream's. These pure substitutions are not marked line by line; the seams check recognizes
  them.
- Translated text (#37893) keeps that wording inside the wrapped call: `msg()`, `gt()`, and `<T>`
  sentences say "merge request" and `!` before a number (`!${{ number }}` in General Translation
  v12's `msg`/`gt`/`part` templates, `!<Var>` in `<T>` text in `PullRequestThreadDialog.tsx`, `PullRequestStackHeader.tsx`, and
  `PullRequestStackPopover.tsx`). Sentences that upstream made fixed where the fork had read GitLab's
  terminology are reworded too: `SavedViewsMenu.tsx`'s `pullRequest` branch, `copyThreadReference.ts`'s
  clipboard messages, shared `paletteSearchCopy.ts`'s match hint ("MR"), shared `paletteSearch.ts`'s
  linked-item query and hint (also `mr`, `!12`, and `group/repo!12`, matched against
  `threadPullRequests.ts`'s `group/repo!12` references), `KeybindingsSettings.logic.ts`'s
  `pullRequest.copyNumber` label, and client-runtime `t3ToolSentences.ts`, which is keyed by the
  fork's merge-request tool labels and has no rows for the cut environment-link and theme tools.
  `composerContextRecords.ts`'s `reviewCommentSectionText` matches the fork's `MR !123 review`
  titles. A reworded sentence has no translation and renders English. Settings'
  `threadRowPreviewThreads.ts` samples GitLab merge requests and issues, so its preview shows a
  row's real badges.

### Build tooling and tests

- `apps/web/vite.config.ts` carries upstream's office/pdf asset handling, route splitting and
  build manifest (the gateway reads `.vite/manifest.json` to cache hashed assets) but not the render
  scenarios project, `VITE_RELEASE_CHANNEL`, `bootstrapTitlePlugin`, or source maps.
- Packages carry upstream's one-line `vite.config.ts`, which re-exports the root
  `vite.package.config.ts` (#68871), and run their tests with `vp test run`. The fork's
  `vite.package.config.ts` defines no cached test task.
- Root `vite.config.ts` is upstream's without the remote task cache (`infra/` is cut), the
  per-package test projects (`vite.coder.config.ts` replaces upstream's
  `apps/server/vite.config.ts`, extends the root file, and loads `gitConfig.setup.ts`),
  and the `oxlint-plugin-t3code` and `@shadcn/lint` rules. Upstream's suppressions of `t3code/*`
  rules stay verbatim, so the fork turns `reportUnusedDisableDirectives` off.
  `vite.coder.config.ts` runs the server's Story suites (`*.story.ts`, #53201) with its tests.
- Lint is upstream's (#53347, #53461, #53486): the Effect rules run in Oxlint as `effecttsgo/*`,
  and `pnpm check` (`effect-tsgo --tsrs-lint vp check`) checks format, lint, and types for every
  package, the fork-only ones included. The fork drops upstream's marketing typecheck and keeps
  the per-package `typecheck` scripts deleted in #53461 so the verification commands in
  `AGENTS.md` can run one package at a time.
- `pnpm-workspace.yaml` sets `supportedArchitectures` (Linux x64 glibc) on every host, because the
  helper bundle ships those native modules (upstream sets it in the uncarried `.pnpmfile.cjs`);
  `overrides` pin only the patched packages the fork carries plus Tailwind and lightningcss;
  `@effect/platform-node>undici` is removed; the gateway pins its own `ws`/`@types/ws`;
  `ignoredOptionalDependencies` keeps the Agent SDK's Claude binaries and `@napi-rs/canvas` off the
  laptop. Peers are not auto-installed, so with upstream's `strictPeerDependencies`
  `peerDependencyRules.ignoreMissing` also lists `@effect/platform-node`'s unused `redis` peer and
  the Agent SDK's `@modelcontextprotocol/sdk` peer (the SDK is type-only, so it is never loaded).
- The work npm registry lacks `tsrs`, so pnpm overrides remove it from `vite-plus`
  and `@voidzero-dev/vite-plus-core`.
  `patches/vite-plus@1.12.0.patch` lets Vite+ use the linter path supplied by `effect-tsgo`.
  Both `pnpm check` and `scripts/lint-staged.ts` select the `tsrs` linter already bundled in
  `@effect/tsgo` with `--tsrs-lint`. Bare `vp lint` and `vp check` still require the missing package.
- The per-package `typecheck` scripts, root `typecheck:*` scripts, and `scripts/sync-check.mjs`
  run stable `tsc` from the root `typescript` dependency. The fork keeps upstream's
  `@effect/tsgo` for lint only.
  The root devDependencies include `typescript-legacy` because knip's
  `scripts/knip-schemas.ts` preprocessor needs the JavaScript compiler API (upstream keeps it in the
  uncarried `scripts/package.json`). Upstream's cached knip runner (#46016: `scripts/knip-check.ts`,
  `patches/knip@6.34.0.patch` for `knip --cache`, and the preprocessor's verdict cache, which
  needs `scripts/package.json`'s Effect packages) is not carried; `knip:check` stays the fork's two
  uncached passes. `.vscode/` is not carried, including its `tsdk/tsgo`
  launcher, a tracked shell script (see "No tracked shell scripts"). Root and
  `apps/server` `engines.node` stay `^24.13.1`; upstream's server requires 24.24 (#68529).
- Package manifests (`package.json`) and `tsconfig.json` files drop dependencies, scripts, exports,
  and includes for cut surfaces and uncarried tooling; `routeTree.gen.ts` is regenerated without cut
  routes; `third-party-licenses.config.json` lists no desktop bundle or desktop-only assets;
  `scripts/lib/third-party-licenses.ts` reads no device tool version pins.
- `patches/@ff-labs__fff-node@0.11.0.patch` adds the native grep struct's `fuzzy_score` read at its
  real u16 width.
- `knip.jsonc` lists upstream files whose exports only cut surfaces use.
- `packages/effect-codex-app-server`: the `probe` script is not carried. `client.ts` passes
  `startupPreambleMaxBytes` (16 KiB) for a spawned child, and `protocol.ts` drops non-JSON lines
  within it before the first protocol message, unlogged: a workspace wrapper's startup banner can
  run past upstream's `MAX_CONSECUTIVE_STRAY_LINES`, which handles every later stray line.
- No tracked shell scripts (a corporate download scanner rejects archives with one):
  `ProviderInstanceRegistry.test.ts` and `GitVcsDriverCore.test.ts` write upstream's
  `codexCollabMockPeer.sh` and `GitVcsDriverCore.fixture.sh` into their temp directories.
- No password-protected or disk-image test fixtures: the same scanner blocked the archive while it
  held upstream's `test/fixtures/file-passwords/` (#44008) and `test/fixtures/disk-images/demo.dmg`
  (#48518), even base64-encoded. `AttachmentFilePreview.office.browser.test.tsx` skips its
  password-protected document cases, `PdfViewer.browser.test.tsx` drops the encrypted-PDF unlock
  test, and `diskImage.test.ts` is not carried.
- The real-Coder live harness (`scripts/coder-live-test.mjs`, `scripts/coder-live-template/`) is
  local only and listed in `.gitignore`; `scripts/coder-live-images.mjs` and
  `scripts/coder-live-provider-images.mjs` (`pnpm coder:live:providers`) are tracked;
  `pnpm coder:live:*` and `pnpm test:coder:live` fail in a fresh clone.
- Test adaptations, each marked: upstream's GitHub and Azure DevOps fixtures in the GitManager,
  review-guide, guide-tool, T3 tool bridge, sync-key, and linked-thread tests use GitLab projects
  and `refs/merge-requests/<n>/head`; tests of uncarried hosts' behaviour are cut;
  `GitManager.test.ts` is upstream's fake-provider harness with a GitLab default kind;
  `PullRequestSyncReactor.test.ts` checks changed host addresses with GitLab URLs and a simulated
  port-aware host key, creates with
  `env -u GITLAB_TOKEN glab mr create`, and closes with `glab mr merge`/`glab mr close`.
  `PullRequestWatchReactor.test.ts` expects GitLab references when a slow read overlaps a wake.
  `RuntimePolicy.test.ts` drops upstream's Antigravity Auto case (#23698); the fork-only
  `AcpRegistryAdapter.test.ts` bridge case turns on outgoing protocol logging, which the adapter
  no longer enables by default (#29100); client-runtime's `fileMetadata`, `projectCommands`, and
  `threadCommands` tests build the gateway target in place of upstream's bearer target (#31028);
  `ClaudeAdapter.test.ts` drives the MCP control-channel tests through a fake `claude`;
  `ClaudeAgentSdkQueryRunner.test.ts` stubs the CLI transport's `query`;
  `storageCleanup.test.ts` uses real temp paths; `serverSettings.test.ts`'s duplicate-row case
  (#31337) builds settings without the cut managed policy layer; `serverSettings.test.ts`,
  `DatabaseStorage.test.ts`, `PullRequestService.test.ts`, `SourceControlRepositoryService.test.ts`,
  `presentation.test.ts`, `pullRequests.test.ts`, `threadShell.test.ts`, and `ws.test.ts` omit cases
  for cut surfaces; `SourceControlRepositoryService.test.ts` is the fork's own harness and also lacks
  upstream's clone-progress cases (including #39963's Git LFS progress), whose source is carried;
  `serverSettings.test.ts`'s legacy-field fallback case drops #35871's cut `agentFeedback`;
  `shell-sync.test.ts`'s cold-start cases (#35071) rotate no bearer credential;
  `threads-sync.test.ts` and `threads-atoms.test.ts` fake history pages over the
  helper RPC; `pullRequestsRouteSearch.test.ts` runs under happy-dom;
  `linkCreatedPullRequest.test.ts` and `openPullRequestLink`'s browser test use GitLab URLs (no
  merge request commit-URL case); `GitVcsDriverCore.test.ts` expects `ReviewDiffFileTooLargeError`
  with a branded exit code; `ProviderInstanceRegistry.test.ts` runs the Claude one-probe fallback
  against the CLI `query`; `ProviderRegistry.test.ts` runs without the Antigravity and OpenCode
  layers; `SourceControlProviderRegistry.test.ts` and
  `SourceControlRepositoryService.test.ts` run upstream's cases on GitLab remotes with the fork's
  mocks, and `RepositoryIdentityResolver.test.ts` runs them on GitLab remotes with real Git;
  `PullRequestService.test.ts` passes branded GitLab kinds; `chatCanvasLayout.test.ts` and
  `canvasStore.test.ts` carry no preview cases; the ACP Registry replay harness
  (`AcpRegistryAdapter.testkit.ts`, `AcpAdapter.testkit.ts`) runs without registry, Devin,
  Copilot lost-session (#26651), and session-management cases, plus a Coder test that the bridge command reaches the prompt;
  `AgentScope.test.ts` drops the launcher check (`agentScopeLauncherScript` is cut);
  `ProviderReplayFixtures.ts` lists only the carried drivers; `CodexAdapter.test.ts` expects `T3CODE_THREAD_ID` without
  the MCP servers (through `codexThreadRuntimeParams`, exported for it); client-runtime's `assets.test.ts` builds the gateway `ConnectionTarget` in
  place of upstream's primary target; `useThreadActions.permissions.test.ts` drops the
  mini-player state, `mediaContent.test.ts` the desktop
  media read, and `settingsSearch.test.ts` the browser search row.
  From abac6837e9: provider-acp-registry's `driver.test.ts` runs #35458's learned-models test on a local Kilo
  Code command; `AgentSessionImporter.test.ts` builds the importer without
  the managed-policy settings layer; `useShownThreadRouteTarget.browser` reaches `/new` by `href`
  (no Usage page or prompt-link route); `DraftHeroHeadline.browser.test.tsx` (#29846) is not carried, since it needs
  upstream's cut fake environment harness; `pendingUserInput.test.ts` has no preview annotation;
  `useComposerSelection.browser` runs on a Claude instance without #24872's two Cursor catalog-gap
  cases; `PullRequestWatchService.test.ts` uses GitLab fixtures; `pullRequestWatch.test.ts`
  and shared `orchestrationV2PendingBackgroundWork.test.ts` expect `!N`; `runtimeLayer.test.ts`'s
  live-fork deletion case (#29699) expects the removed attachment to stay; `ProjectionStore.test.ts`
  guards #36146's VM step count on Node 24.
  From 83119ae8bd: `sourceControlDefinitions.test.ts` runs upstream's merge-command cases (#26271)
  as `glab mr merge`;
  `ThreadPullRequestService.test.ts`'s tracked-repository cases (#35925) link a GitLab merge
  request;
  `Orchestrator.control-reads.test.ts` guards #39027's card-read VM steps on Node 24; and
  `GitVcsDriverCore.test.ts`'s background Git lane test returns early on macOS, where upstream's
  own copy fails too.
  Web tests from 83119ae8bd: `PullRequestCodeTab.browser` and
  `PullRequestDetailPanel.permissions.browser` expect the generic change request wording and `!1`
  their GitHub fixture gets under the GitLab-only registry; `chatRouteCommands.browser` drops
  #39207's browser-surface zoom case; `ThreadRelationshipsControl.browser` expects the connect
  hint for a remote task (no linked-thread read); the fork-only `RightPanelTabs.test.tsx` expects
  "Linked items" (#38282) and `workspaceNetwork.connection.test.ts` mocks `runAtomCommand`
  (#38912); shared `orchestrationV2PendingBackgroundWork.test.ts`'s new watch case expects `!4`.
  `VcsStatusBroadcaster.test.ts`'s Coder ref-status and auto-pull mocks stub upstream's
  `readStatusRefreshRefs` and `readStatusPoll` (#43027).
  Tests from 99582d429f: `ComposerPromptEditorTiptap.input.browser`'s harness passes
  `importContextFragment` for #42469's thread-link paste case (the SnapShot import case stays
  cut); `settingsSearch.test.ts` drops the secret-provider nav case and the access and voice
  dictionary rows; `issueLinks.test.ts` drops #43211's Linear host case; and
  `CodexAdapter.test.ts`'s kept-context compaction case (#43771) gives the session a bridge
  command and builds its turn without the browser section. The
  fork-only `RightPanelTabs.test.tsx` passes #43946's `onCloseSelectedSurfaces`, and the fork-only
  `SettingsSidebarNav.test.tsx` mocks #42567's section prefetch hook.
  Tests from 72d700a78c: `ThreadLaunchService.test.ts`'s ACP
  re-import case (#44863) mocks no `ServerRuntimeStartup`, which the fork's `AcpRegistrySessions`
  does not read; `PullRequestService.test.ts`'s multi-repository cases (#44399) pass the fork
  helper's typed provider kind; `PullRequestSyncReactor.test.ts`'s heredoc cases (#44728) run
  `glab mr` commands with GitLab URLs; `pullRequestMarkdown.test.ts`'s new video, line-break,
  list-fence, and comment cases (#44620, #44726, #44798, #44887, #44658) expect the fork's
  `hostLabel`; `storageCleanup.coder.test.ts` provides `PendingSettleScripts`;
  `BackgroundWorkDetails.browser` mocks `coder/remoteThreadOpener.ts` for #44393's remote subagent
  case; `useComposerStash.browser` passes no preview annotations; and `ChatMarkdown.test.tsx` stands
  in for #44452's `ChatMarkdown.permissions.browser` localhost case with a saved Coder forward.
  `Sidebar.search.browser.test.tsx` (#30278) needs upstream's cut fake environment harness, so it
  is not carried.
  From c2e3cec139: the watch race cases in `PullRequestWatchService.test.ts` watch a GitLab merge
  request URL, and
  `DiffPanel.browser.test.tsx`'s nested-repository case (#47394) expects no editor open.
  From 43c58fae01: `PullRequestService.test.ts` drops #48507's two Azure DevOps selector-identity
  cases and `SourceControlProviderRegistry.test.ts` #50226's two-host claim case; #49381's
  heredoc cases in `PullRequestSyncReactor.test.ts`, #49683's in the pull request toolkit's
  `handlers.test.ts`, and #49703's in `IssueService.test.ts` use GitLab URLs;
  `HandoffGit.test.ts` imports `NodeHttpServer` by subpath (the package index loads `NodeRedis`,
  whose `redis` peer is not installed); and `ClaudeAgentSdkQueryRunner.test.ts`'s detached-job
  case (#49350) returns early on macOS, whose `ps -E` prints no launch environment.
  From 48308f146c: `ClaudeAdapter.test.ts` drops #31540's three device and browser block cases;
  shared `markdownLinks.test.ts` drops #51867's "ignores escaped currency after ~\\ while keeping
  Windows home paths" case; `chatCanvasLayout.test.ts` drops #51879's resized left preview case;
  `AcpRegistryProbe.test.ts` drops #40280's Devin skill-category case and gives #50992's response
  timeout case a local-command catalog; `ScheduledTaskService.test.ts`'s #50959 case provides no
  managed-policy layer; `chatRouteCommands.browser`'s #51780 case builds its router with
  optional params; client-runtime `changeRequestLinks.test.ts`'s folder-project case (#51273) and
  `pullRequestMarkdown.test.ts`'s backtick-fence case (#50623) use GitLab URLs;
  `GitManager.test.ts`'s #51541 case publishes GitLab's merge request head ref;
  `canvasStore.test.ts` drops #51635's dragged-preview case; the fork-only
  `useThreadActionMenu.test.tsx` mocks #51000's `readEnvironmentThreadGroupsEnabled`;
  `GitVcsDriver.test.ts`'s empty-checkpoint restore skips only the nested case on macOS, where #50743's
  case-insensitive pass fails it in upstream's own copy too; `ProjectionStore.test.ts` runs #52035's VM-step comparison only where Node has
  `StatementSync.stat`; and `ChatView.bootstrapThreadModel.browser.test.tsx` (#51386) is not carried,
  since it needs upstream's cut fake environment harness.
- Upstream's `*.browser.test.*` files run in headless Chromium as the `browser` Vitest project;
  `reactCompilerCoverage.test.ts` skips `CODER_UNCOMPILED_FILES`. The fork keeps `jsdom` and
  `react-test-renderer` for its unit tests and for `ChatMarkdown.test.tsx`,
  `ProjectSettingsPanel.test.tsx`, and `RightPanelTabs.test.tsx`, which stand in for uncarried
  browser tests (`ChatMarkdown.browser`, `ChatMarkdown.permissions.browser`).
  `CommandPalette.browser.test.tsx` mocks `useCoder`; upstream's `composerContextUndo.test.ts`
  (preview annotations only) is not carried. Carried browser tests drop cut-surface cases:
  `CommandPalette.composition` mocks `useCoder` and picks the workspace first, `StorageSettings`
  keys on the saved-image-artifacts title, `useComposerContextImport` drops linked environments,
  images, and annotations, `FilePreviewPanel` has no remote-open mock, `PullRequestMarkdown` runs on
  the GitLab-only registry, `ProjectSettingsPanel` keeps `projects.getConfig` pending and drops the
  fallback-model search target, `ExpandedImageDialog` drops the SnapShot accessibility case, and
  `ProviderSettingsForm`, `ProviderModelPicker.composition`, and `ReopenClosedViewShortcut` drop
  secret-source, provider, and preview cases, `ChatHeader` mocks `CoderWorkspaceLatency`, and
  `PullRequestStackMenu` drops the GitHub CLI refusal case. `ChatView.modelPick.browser.test.tsx`
  (#31739) and `ChatView.handoffCompaction.browser.test.tsx` (#25986) are not carried, since they
  need upstream's cut fake environment harness. `ThreadDetailsPanel.browser` (#34788) links a
  GitLab merge request, passes no editor props, and mocks `useCoder`;
  `ThreadDetailsPrRow.browser`'s repository-project merge cases use a GitLab project, and
  `usePullRequestActions.browser`'s handoff toast says merge request.
  `PullRequestMarkdown.browser`'s repository media case uses GitLab uploads, and
  `reopenClosedView.test.ts` passes no `openPreview`. Client-runtime's `pullRequests.test.ts` uses
  one connection target without cross-environment routing. Its refused-close case uses complete
  detail and list fixtures to check every cache write.
  `AcpRegistryAdapter.test.ts`'s thread-env case (#30361) checks only `T3CODE_THREAD_ID`.
  Upstream's server tests for cut surfaces are dropped: `ws.test.ts`'s WebSocket compression,
  endpoint and editor discovery, auth access, and usage-limit source cases,
  `PullRequestService.test.ts`'s pinned-account
  preview, `AssetAccess.test.ts`'s GitHub repository-preservation case, and
  `ScheduledTaskService.test.ts`'s policy ceiling (and the managed-policy layer in its named-task
  case). `modelSelection.test.ts` runs
  upstream's OpenCode instance cases on Claude instances and drops the Antigravity alias case
  (#27859). The fork-only `hooks/useThreadActionMenu.test.tsx`
  keeps upstream's deleted hook test. The 1e6e7d745a sync's tests drop Azure DevOps, Bitbucket,
  Jira, Antigravity, voice, relay-target, and `/linked/` route cases (`handlers.test.ts`,
  `pullRequestLinkInput.test.ts`, `pullRequests.test.ts`, `IssueDetailPanel.browser`,
  `ThreadRelationshipsControl.browser`, `settingsSearch.test.ts`, `shell-sync.test.ts`,
  `MessagesTimeline.browser`); `ChatMarkdown.test.tsx` mocks `useDiffThemeName` (#46111) for its static
  renders; and the fork-only `projectAutoPull.test.ts` mocks #45904's remote status read and
  `GitWorkflowService.autoPullDefaultBranch` (#52950), which now decides whether a checkout is dirty.
  The 447c4291c4 sync's tests drop the two
  "Linked environments is off" refusals in `coderHub.test.ts`, the text generator patch case in
  shared `serverSettings.test.ts` (#52334), the Windows and vendor CLI cases of
  `instanceEnvironment.test.ts`, the linked-thread case of `useCopyToClipboard.test.ts`, the
  desktop preview bridge case of `ReopenClosedViewShortcut.browser`, the player-on-the-left case of
  `chatCanvasLayout.test.ts`, and `useComposerAttachmentIntake.browser`'s local path fallback
  case (its last-slot part is kept on its own); `AssetAccess.test.ts`'s deeply nested folder case (#52403) returns
  early on macOS, whose paths cap at 1024 bytes; `CodexTextGeneration.test.ts` uses Pi as the writer that cannot
  investigate a checkout.
  From 9f49fdc79b: `runtimeLayer.test.ts`, `ProviderSessionManager.test.ts`, and
  `testkit/ProviderReplayHarness.ts` run upstream's `layerCore` (#53427) with the workspace file
  bridge's session registry and the gateway hub's peer links, and without the cut device, preview,
  managed-policy, and secret layers; `ProviderSessionManager.test.ts`'s terminal-detach case also
  checks that revoking a credential removes its bridge. The Story suites (`story/`: `Step.ts`,
  `Runner.ts`, `Report.ts`, `Story.ts`) have no `BrowserFocus` step, so
  `stories/RunExecution.story.ts` checks no browser focus. `PullRequestWatchReactor.test.ts` expects
  `!N` and drops #33548's host-change case; `ProviderTurnStartWorkspace.test.ts` provides no
  managed-policy layer; `settingsScopeNavigation.test.ts` drops the redirect to the
  cut Settings → Browser page; and `ChatMarkdown.test.tsx`'s file chip cases label the link with
  its file name, since any other label is now a plain link (#53085).
  From 27a7299ec7: upstream moved the adapter suites onto a shared harness (#54945, #55014), and the
  fork's are rebuilt from them. `AcpRegistryAdapter.test.ts` drops the cases of other agents and
  keeps the fork's Kilo Code ones; `ClaudeAdapter.test.ts` drops Claude in Chrome, gateway sign-in,
  managed policy, and browser or device subagents (`ClaudeQueryFake.ts` fakes no sign-in calls, and
  `ClaudeAdapter.testkit.ts` keeps the SDK's own types); `CodexAdapter.test.ts` drops T3's MCP
  server and its approvals; `adapterContract.test.ts` runs the ACP contract with Kilo Code.
  `CodexDriver.test.ts` drops the managed Codex update, `PortScanner.test.ts` and
  `Manager.test.ts` the Windows FFI reads, `AttachmentFilePreview.browser` the disk image member read
  (its fixture is a disk image), `CommandPalette.composition` the desktop folder picker, and
  `scopedSettings.test.ts`, web `state/server.test.ts`, `state/pullRequests.test.ts`,
  client-runtime `registry.test.ts`, `rpc/session.test.ts`, `providerSkills.test.ts`,
  `threadPullRequests.test.ts`, and `changeRequestLinks.test.ts` one case each for an uncarried
  version check, local environment, Azure row, Connect discovery, configurable ping interval, Antigravity
  command, Cursor Origin link, and TanStack Source host.
  From 0bfb0baf93: `testkit/McpToolkitSupport.ts` and `testkit/ScheduledTaskHarness.ts` build no
  managed policy, secret provider, feature flag, or link request layers; the capturing
  adapter (`testkit/CapturingCodexAdapter.ts`) is carried for the scheduled task tests. Dropped are the
  cases for managed policy ceilings, push hooks over MCP elicitation, GitHub, Azure, and Bitbucket
  credentials, standalone trackers, secret providers, managed Codex accounts, reset credits, usage
  fallback and sample usage, managed ACP binaries, Windows process reads, the machine's links in
  auto balance, closing a stopped device's tab, TanStack Source, and the browser focus story steps.
  From 7a598f56cb: dropped are the cases for a usage hub's refill (`EffectWorker.test.ts`), a limit
  shared by one Claude token (`ProviderInstanceRegistry.test.ts`), HTTP history (`threads-sync.test.ts`),
  usage pace (`claudeUsageLimits.test.ts`), load balancing (`projectGrouping.test.ts`), a Forgejo port
  (`pullRequestLinkInput.test.ts`), host pressure and usage access (environment `handlers.test.ts`,
  `ProviderRegistry.test.ts`), a guest's request after a restart (`GuestShare.test.ts`), and
  mobile's list (`presentation.test.ts`). `PullRequestWatchReactor.test.ts` sweeps where upstream
  waits on the cut pull request change feed, `ProjectionStore.test.ts` names the provider thread of a
  stored fork marker, since Node 24's SQLite refuses an undefined value, and
  `serverConfigDecoding.test.ts` stores no config fields the fork lacks. `runtimeLayer.test.ts`'s
  failed-capture case reads the event sequence before it subscribes, since the cut run metrics and
  voice titles had delayed the next run past the subscription.

## Cut surfaces

Files the fork deletes are listed, with a reason per category, in `DELETED_PATHS` in
`scripts/sync-resolve-deleted.mjs`; that list is the source of truth for whole deleted files and
directories. The surfaces below are cut; where a carried upstream file only loses code for one of
them, the file is named here.

- **Desktop, mobile, hosted web, and T3 Connect.** No Electron shell, desktop IPC
  (`contracts/ipc.ts`, `resolveDesktopTheme`), desktop update notices or pills, window controls,
  `DesktopWebLinkCoordinator`, desktop folder path lookup (`folderDrop.ts`; sidebar folder drops,
  #35202, keep `sidebar/SidebarFolderDrop.tsx`'s drop zone with upstream's browser branch only, so a
  folder dropped from this computer shows a toast pointing at Add project and a file dropped there
  is titled "Files attach to threads", and
  `hooks/useOpenLocalWorkspace.ts`'s desktop activation is not carried), dragging file pills into
  Finder or Explorer (#37768, #38096: `ComposerPromptEditorTiptap.tsx` and
  `UserMessageContextChips.tsx` have no `useNativeFileDrag`), back/forward swipe
  navigation (`HistorySwipeNavigation.tsx`), mobile app links
  (`MobileAppSettingsRow`, #29815's `.well-known` files), hosted app, or prompt links
  (`components/promptLinks/`, the "Copy prompt link" actions, the automation row's link). Copied
  thread links (#26290) use the gateway's own origin: `useActiveCopyReferenceTarget.ts`,
  `Sidebar.tsx`, `useThreadActionMenu.ts`, and `MarkdownThreadLink.tsx` pass
  `window.location.origin` where upstream calls `configuredHostedAppUrl`, and shared
  `threadLinks.ts` declares `DEFAULT_HOSTED_APP_URL` (upstream's `connectAuth.ts` is cut), so
  upstream's hosted links still parse. Cloud link state (`cloud/cloudLinkState.ts`) is cut from
  `ScheduledTasksSettings.tsx` and `useAvailableSettingsSearchItems.ts`. `Icons.tsx` drops `OnePasswordIcon` and `KiroIcon`.
  `media/mediaContent.ts`'s `fetchMediaBlob` has no desktop native read after a failed fetch
  (#29079). Without a desktop host environment (#26324), web `state/server.ts`'s theme atoms
  follow the active workspace (`primaryEnvironmentIdAtom`), as does `themeBackground.ts`, and
  `appInit.tsx` starts no host lookup. T3 Connect agent sign-in approval (#33600, #33632, #33645) is cut: contracts `auth.ts`
  and `environment.ts` (`mcpHostedApproval`), web `routeTree.gen.ts` and `__root.tsx`, server
  `peer/PeerLinks.ts`, and client-runtime's `package.json` keep their form from before it. T3
  Connect device approval (#36419) is cut too; its migrations 090–091 create nothing. Middle-click
  terminal paste (web `terminal/ghostty/host.ts`'s `primaryPasteEnabled`, #26172) pastes as the web build does, with no
  desktop bridge to report GTK's primary-paste setting.
- **Auth, pairing, and relay.** No HTTP/WebSocket listener, session scopes, pairing, DPoP, relay,
  or connection catalog; `settings/AddEnvironmentDialog.tsx` is cut. The server's `auth/` keeps
  `ServerSecretStore`, its utils (only the base64url helpers), `serverInternalPaths.ts` (#28041),
  which the carried file readers import, and `PayloadSigner.ts` (#30523), which the carried
  `assets/AssetSigner.ts` signs asset and upload URLs with; `server.ts`'s `layerServerSettings`
  provides `AssetSigner`. With no session scopes,
  scheduled task lists show every webhook URL.
- **Browser preview and devices.** No in-app browser, preview panel, mini-player, preview MCP
  toolkits, device hosts, or agent device shim (port discovery stays: `preview/PortScanner.ts` and its
  worker `procSocketOwners.raw.cjs`); provider-core's device instructions never reach an
  agent. Without browser preview, `composerDraftStore.ts` keeps no empty draft alive for an open
  page, `mergeDirectPreviewAnnotation` is not carried, and `attachmentStore.ts` deletes no agent
  preview recordings (#29853). Deleting a thread clears its
  right-panel and diff-panel state (`useThreadActions.ts`'s `clearDeletedThreadPanelState`, #28386)
  but has no preview or mini-player state to clear. `ResourceCleanupService.ts`'s
  `cleanupDevices` (#34175) releases nothing. `Sidebar.logic.ts`'s thread shortcuts read
  `previewFocus` as false; the Files panel's Cmd+F (#34346) works from inside the panel only:
  `FileBrowserPanel.tsx` has no browser preview command. In the modal `FilePreviewDialog.tsx`,
  `preview.find` goes to the file. `ChatView.tsx` checks `previewFocus.ts` for this dialog alone.
  `CommandPalette.tsx`
  has no find-in-browser action (#22960); `chat/CollapsedComposerPromptPreview.tsx` has no
  preview-annotation chip.
- **Telemetry, usage, and diagnostics.** No T3 telemetry, analytics, client-origin attribution,
  metrics, OTLP or trace export (upstream's OTLP `config.test.ts`), diagnostics page, NDJSON event
  logs, resource telemetry, `observability/EventLoopMonitor.ts` (no host-freeze toast or
  `lastEventLoopStall`), usage page or dashboard (shared `usageLimits.ts` keeps only the allowance helpers that provider
  snapshots and delegate pacing read; no provider-core or provider-pi `usage.ts`; `ProviderDriver.usage` is `never`), the thread details usage-limit rows
  (`ThreadDetailsUsage`'s limit windows), `useUsageLimitsPanel`, or upstream's out-of-usage fallback
  (`lib/seedDraftModelSelection.ts`; #26164;
  `textGeneration/TextGeneration.ts` keeps #29607's fallback from a provider that cannot run but
  not the exhausted-window trigger, and `CodexTextGeneration.test.ts` has no "exhausted" case;
  `fallbackModelSelection` stays in the schema only; `ProjectDefaultsSettings.tsx` has no fallback
  row or effort picker and `settingsSearch.ts` no "Fallback model" item). Without the usage page, `timestampFormat.ts`
  has no `resolveHour12`. #33800's usage hubs leave provider-core `managedProvider.ts` and
  `snapshot.ts` in their form from before it, except `managedProvider.ts` keeps its guard that a
  probe without usage does not erase a report published during the probe, #34030's streamed usage-scan cache leaves shared
  `atomicWrite.ts` taking only a string, and #34243's zero-credit test (`codexUsageLimits.test.ts`)
  is not carried. #36238's hub reset fallback is cut from `ProviderEventIngestor.ts` and its test
  (no `UsageLimitResetFallback`); its endpoint auth metadata, `windowLimitsModel`, and the
  orchestrator's usage-limit queue hold are upstream's. #34146's OpenCode server usage limits are
  cut with the OpenCode driver; contracts `providerUsageLimits.ts`'s optional `modelIds` and
  `providerIds` and provider-core `usageLimits.ts`'s comparison of them stay upstream's. #34106's Fable reset options reach only the contracts and provider-core
  `driver.ts`'s `consumeResetCredit` signature, which no driver implements: `ClaudeDriver.ts` and
  `ws.ts` redeem no resets. #41726's usage probes are carried (its
  `managedProvider.ts` probe keeps no `usageAuthLabel`, since plan labels are cut, and
  `ClaudeDriver.ts`'s `checkUsageLimits` reads no organization ID or reset credits and names the
  account by email), but its request path is not: only the cut usage page sends `limitsOnly`, so
  the contracts field, `ws.ts`'s branch, client-runtime's key part and
  `ProviderRegistry.refreshUsageLimits` are cut. #43948's usage-history and sign-in consent is cut with
  the usage page; its skipped startup skill scan (`ClaudeProvider.ts`) and its `ClaudeHome.ts`
  guard that a turned-off Claude reads no settings are carried.
- **Server self-update and CLI.** No npm release check (`cloud/npmRelease.ts`), "Update
  everything", update tracks, `t3 doctor` (`persistence/DatabaseMaintenance.ts` is carried for
  Settings' Reclaim, so its `inspect` and `removeLegacyDatabase` have no caller), `t3 triage`, or
  desktop update button in `lib/bootError.ts`; client-runtime `state/server.ts`'s shared lifecycle
  state (#48443) has no `updateOutcome`. Neither is the `t3` command installer (#33150,
  #33153): shared `shell.ts` has no `readUserLoginShell`, `pathSetup`, or `pathSetupCommand`.
  `t3 service` on Windows (#34524) is cut with it (`docs/user/install.md` keeps the fork's text),
  and #26763's CLI ownership check: `persistence/Sqlite.ts` has no `ServerOwnsDatabaseError`,
  `runMigrationsAsOwner`, or `layerCliConfig`.
- **Local editors and open targets.** #21661's host-environment Open in (`ChatView.tsx`,
  `ChatView.logic.test.ts`, `FilePreviewPanel.tsx`) is not carried. No `OpenInPicker`, open-in-editor, reveal, file manager, or
  remote open mode (`MarkdownFileLink.logic.ts` has no `canUseMarkdownFileShellActions`). Chat
  links to `cursor://file/…` and `vscode://file/…` (#23486) stay inert, since they would open a
  laptop editor on a workspace path: shared `markdownPipeline.ts`, web `markdown-links.ts`, and
  `ChatMarkdown.tsx` keep their form from before it (contracts `editor.ts` is not carried), and the
  `@pierre/words` pipeline (#27866) has no local-editor link normalizer or editor schemes in
  shared `markdownHast.ts`'s sanitize schema or web `markdown/wordsHast.ts`.
- **Other providers and provider setup.** Cursor, OpenCode, Muse, Grok, Antigravity, fx, the
  dev-only replay provider (#26207: `DevReplayHost.tsx`, `apps/server/scripts/dev-replay*`,
  `window.t3dev`), their replay fixtures (`testkit/fixtures/index.ts` and `shared.ts` drop their
  entries), managed Codex (`CodexManagedTokenBroker`, `__managed-chatgpt-token`, ChatGPT Business
  admin requests #23361), provider sign-in, and Kilo Code's registry index, installs, auth
  controller, logout, native session deletion, and agent provider configuration (`copilotAcp.ts`,
  `devinAcp.ts`, `nativeLogging.ts`), the Antigravity send block, and
  Antigravity's native child work (#28629: `NativeChildWorkQuery.ts`, `NativeChildWorkDialog.tsx`,
  client-runtime `state/orchestration.ts`'s `nativeChildWork` atom, and the `ChatView.tsx` slot
  that rendered it). Codex
  feedback upload (client-runtime `threadCommands.ts` has no `uploadFeedback`), the ChatGPT
  plan-sharing notice (#25341: `UsageLimitRecoveryBanner.tsx`, `ThreadErrorBanner.tsx`'s workspace
  limit), and SnapShot sources are cut, with #37771's copying a SnapShot into another composer
  (`ComposerPromptEditorTiptap.tsx`'s paste handler takes no pasted context with files). Kimi's
  ACP flavor (#37555) and Cursor's native resume (#36918) are cut with their providers.
- **Hosted source control other than GitLab.** GitHub, Azure DevOps, Bitbucket, Forgejo,
  GitCafe, and Cursor Origin (#33093) packages, host settings, tokens, accounts, routing, forge app sign-in (#26245,
  `SourceControlSignIn`), app-access notices (`sourceControlAppAccessToast.ts`), and the GitHub star
  prompt (#27832, `GitHubStarPrompt`, `checkStarred`, `useComposerSend`'s `recordPromptSent`; the
  idle prompt and confetti #29922 and #29987, so `sourceControl.star` is not served and
  source-control-core's driver has no `starRepository`). Web
  `SourceControlAppAccessNotice.tsx`, `T3AppIcon.tsx`, and
  `settings/SourceControlAppSignInSettings.tsx` are cut, and client-runtime `state/sourceControl.ts`
  and `sourceControlClients.ts` have no app-access or sign-in atoms or `appSignInTargetForRemote`.
  GitHub's watched-PR host events (#33548) are cut: `PullRequestService.ts` (no `changes`),
  source-control-core's `PullRequestProvider.ts` (no `changeRequestEvents`), and
  `runtimeLayer.test.ts` keep their form from before it. `PullRequestWatchReactor.ts` is upstream's
  (its `pass(changed)` sweep and #37741's first read for a new watch) without the host change
  feeds, so its `PullRequestWatchSource` (#53528) has no `changes`.
- **Linked-environment client pieces.** The hub replaces pairing, so web
  `chat/LinkRequestCard.tsx`, `settings/LinkAccessPicker.tsx`, `LinkMachineSelect.tsx`,
  `LinkedEnvironmentsSettings.tsx`, `state/peerLinks.ts`, `state/peerPairingCode.ts`,
  client-runtime `linkRequest.ts`, `PeerLinkRequests`, the link-request timeline card
  (`TimelineV2EventRow.tsx`, `session-logic.ts`), and the `t3_environment_link`/`unlink` tool
  presentations (`t3McpToolPresentation.ts`, `t3ToolSummary.ts`) are cut. The peer tests that pair two HTTP servers
  (`PeerForwarding.test.ts`, `RemoteDelegation.test.ts`, `linkOrigin.test.ts`,
  `PeerMcpClient.test.ts`, `handoff/ThreadHandoff.test.ts` and its test kit) are
  not carried, and `PeerLinks.testkit.ts` keeps only the `descriptorOf` carried tests read;
  `coderHub.test.ts` and the gateway's `hub.test.ts` test the transport.
- **Guest sharing** (#24104). `appInit.tsx`'s window title (#18442) has no guest-page case. Guest routes, pages, share controls, the "share-guest" thread action
  (`threadActionMenu.logic.ts`, `useThreadActionMenu.ts`, `Sidebar.tsx`, `contextMenuFallback.ts`),
  guest footers and bubbles (`ChatView.tsx`, `TimelineUserMessageRow.tsx`, `QueuedRunsControl.tsx`,
  which has no guest names or per-item `editable` flag), the guest-request pill (`Sidebar.logic.ts`,
  `SidebarThreadRow.tsx`), Labs' guest-links row (`LabsSettingsPanel.tsx`), `mainAppLocation.ts`'s
  guest page, the `--guest*` CSS tokens, and guest screenshots (#26323: `HostImageUrlContext`,
  `TOP_STATUS_ICONS`' guest entry). `runtimeLayer.ts` provides no
  `GuestShareService`; the contracts, decider, commands, and projection columns stay for the unions.
- **Triage** (#22753). `apps/server/src/triage/**`, `server.prepareTriage`, the palette entry
  (`CommandPalette.tsx`), the draft hero (`DraftHeroHeadline.tsx`), `useHandleNewThread`'s `prompt`
  option, client-runtime's `prepareTriage`, and `docs/user/triage.md`.
- **Secret providers** (#25709, #27044, #27115, #27746, and the host-token, usage-limit-key, and
  EAS readers #27756, #27760, #27763). The secrets settings, 1Password, the
  secret providers feature flag, the `/settings/secrets` route, `@t3tools/secret-provider-core`, and
  the server's `secrets/SecretResolver.ts`, `secretProviderDefinitions.ts`, and
  `secrets/settingsSecretValue.ts`. `secrets/coderSecretResolver.ts` stands in for the resolver in
  `ProviderInstanceRegistry.ts`, `ProviderInstanceRegistryHydration.ts`, and `serverSettings.ts`: it
  reads no reference (an instance whose variable points at one is unavailable with upstream's "Could
  not read …" reason) and lists no kind (`secretProviders` writes are rejected); `ws.ts` does not
  advertise `secretReferences` or `secretRequestReferences`. Answering a secret request with a
  provider reference (#31670: server `SecretRequests.ts`, web `chat/SecretRequestCard.tsx`,
  client-runtime `secretRequest.ts`), clearing fields when a provider is removed (#31651:
  `settingsSecrets.ts`, `serverSettings.ts`), and the hydration watcher's secret reload when a
  provider changes (#31226's `ProviderInstanceRegistryHydration.ts` part) are not carried; the
  contract fields stay. #31226's parking of unreadable instances in `ProviderInstanceRegistry.ts`
  is carried. #31723's check before saving a reference (`server.checkSecretSource`, the
  `secretSourceCheck` capability, `secrets/SecretCheck.ts`, and #43541's scope check in contracts
  `clientRpcPermissions.ts`) is not carried: contracts
  `settingsSecretValue.ts`, `ProviderInstanceRegistryMutator.ts` (no `applySecret`) keep their form from
  before it, and `testUtils/providerRegistryMock.ts` has no secret calls.
- **Voice input** (#30623, #30624, #30625, #31059, #31769, #31778, #31799, #32035, #32045,
  #32142, #32197, #33133, #33140). Work workspaces cannot download the speech models, and the audio transport
  would add a second laptop-to-workspace upload. Not carried: server `speech/`, web `speech/`, the
  voice settings page and composer controls, `TranscriptionPostProcessing.ts`, contracts
  `speech.ts` with its settings fields (including #33140's `voiceMicrophones` and web
  `MicrophoneOrderList.tsx`), #33336's model recommendations, #34380's native streaming toggle,
  #35761's background recording (`chat/backgroundThread.ts`'s `HiddenThreadContext` only closes a
  hidden thread's composer menus, as upstream's later use of it does),
  the `voiceTranscription` and `cloudVoiceTranscription`
  capabilities (`environment.ts`), the `composer.dictation` command (contracts `keybindings.ts`)
  and its default binding (shared `keybindings.ts`), shared `speech.ts` and `HostProcess.ts`'s
  `LinuxLibc` and `GlibcVersion`, provider-core `textGeneration.ts` and `textGenerationOperations.ts`'s transcript
  cleanup, `ui/button.tsx`'s pill sizes (used only by the speech button), and the dictation hunks
  in carried files: `AssistantCitationChip.tsx`, `AssistantCitationCommentEditor.tsx`,
  `issue/IssueCommentComposer.tsx`,
  `ChatComposer.tsx` (including the prompt suggestion's dictation check, #28047),
  `ComposerFooterControls.tsx`, `ComposerPrimaryActions.tsx` (the `voiceInputActive` gate,
  #33133's mic slot beside the send button, and #33140's `hideCompactToggle` for a compact
  footer), `AnnotatableCodeView.tsx`, `DiffCommentAnnotation.tsx`,
  `DiffPanel.tsx`, `FilePreviewPanel.tsx`, `PullRequestCodeTab.tsx`, `PullRequestCommentForm.tsx`,
  `PullRequestComposer.tsx`, `PullRequestReviewAnnotation.tsx`, `PullRequestReviewForm.tsx` (its
  Cmd/Ctrl+Enter submit stays), `KeybindingsSettings.logic.ts`, `settingsLayout.tsx`
  (`searchTargetFallbacks`), `settingsSearch.ts`, `SettingsSidebarNav.tsx`, and `routeTree.gen.ts`.
  Those files are upstream's with the voice hunks reverted; the later PR completion hunks (#30747,
  #30857) stay. #30623's non-voice changes are carried: `commentSubmitShortcut.ts`,
  `ui/textarea.tsx`, `useLocalStorage.ts`, and shared `keybindingMatching.ts` (#30624; its package
  export returned with #35210's terminal copy on non-Latin layouts).
- **Managed policy** (#27197). Organization-wide policy files, the Windows registry and macOS
  profile readers (`ffi-rs`), `t3 policy`, policy-locked settings and providers, runtime-mode
  ceilings, and their notices are cut: no contracts `managedPolicy.ts`, shared
  `managedPolicyFile.ts`, server `policy/`, web `ManagedPolicy.tsx` or `state/managedPolicy.ts`, or
  `docs/user/managed-policy.md`. The sync merged #27197 with the tree of its parent, so these carried
  files keep upstream's code from before it in place of its hunks: contracts `auth.ts`, `index.ts`,
  `orchestratorMcp.ts`, `providerPolicy.ts`, `scheduledTask.ts`
  (`blockedByPolicy`), `server.ts`, and `settings.ts`; provider-core `ProviderAdapter.ts`
  (`maxRuntimeMode`) and `instanceEnvironment.ts`; provider-acp `adapter.ts`
  (`runtimeModeForSessionMode`); server `auth/utils.ts`, `mcp/McpInvocationContext.ts`,
  `mcp/OrchestratorMcpService.ts`, `mcp/threadAccess.ts`, `mcp/toolkits/project/handlers.ts`,
  `ClaudeAdapter.ts`, `CheckpointRollbackService.ts`, `DispatchModeLimit.ts`, `Orchestrator.ts`,
  `ProviderTurnStartService.ts`, `RestartContinuation.ts`, `RuntimePolicy.ts`,
  `ThreadMessageIntake.ts`, `testkit/ProviderReplayHarness.ts`, `AgentSessionImporter.ts`,
  `ProviderInstanceRegistry.ts`, `ProviderInstanceRegistryHydration.ts`, `ScheduledTaskService.ts`,
  `server.ts`, `serverSettings.ts`, and `ws.ts`; web `ChatComposer.tsx`,
  `ComposerFooterControls.tsx`, `ModelPickerSidebar.tsx`, `ThreadAutomationsPanel.tsx`,
  `AddProviderInstanceDialog.tsx`, `LabsSettingsPanel.tsx`, `ProjectDefaultsSettings.tsx`,
  `ProviderInstanceDetail.tsx`, `ProviderSettingsForm.tsx`, `ProviderSettingsPanel.tsx`,
  `ScheduledTasksSettings.tsx`, `SettingsPanels.tsx`, `StorageSettings.tsx`, and
  `settingsLayout.tsx`; and `docs/user/install.md` and `permission-modes.md`. The later Group
  Policy template, Kiro coverage, and update mirror (#29862, #29915, #29911) are cut with it, so
  `runtimeModeConfig.ts`'s `resolveRuntimeModeOptions` takes no policy (`ChatComposer.tsx`,
  `ComposerContextPermissions.tsx`) and resolves upstream's `resolveRuntimeModeOption` labels.
  client-runtime `contractLabels.ts` (#37893) has no managed-update, runtime-mode-ceiling, or
  capability-denial labels, no browser cookie import failure messages, and only the Git, Jujutsu,
  and GitLab install hints. Later upstream code
  that builds on #27197's non-policy refactors takes upstream's form (`CodexDriver.ts` passes
  `HostProcess.Environment` to `mergeProviderInstanceEnvironment`).
- **Add to another machine** (#22180, #22254). It copies ignored files such as `.env` between
  workspaces through the browser: no `listIgnoredFiles`, `projects.listIgnoredFiles`
  (`ignoredFileListing` omitted), client-runtime `projectCommands.ts` command, `BranchToolbar.tsx`
  menu entry (`BranchToolbar.logic.ts`'s `ADD_TO_MACHINE_LABEL_CLASS`), or `ChatView.tsx` file-copy
  banner.
- **Upstream's mobile-only helpers.** See [Web state and persistence](#web-state-and-persistence).
- **Text generators** (#33147). Model APIs that write titles, commit messages, and transcript
  cleanup take an API key entered in Settings, which the provider scope rules out (no local
  credential entry). Not carried: server `textGeneration/TextGenerators.ts` and
  `textGeneratorDrivers.ts`, web `TextGeneratorsSettings.tsx` and `textGenerators.ts`, and
  `server.listTextGeneratorModels`. These carried files keep their form from before it: contracts
  `settings.ts` (`textGenerators`, `TextGeneratorConfig`, `textGeneratorForSelection`,
  `resolveTextGenerationSelectionEnabled`), `rpc.ts`, and `clientRpcPermissions.ts`; shared
  `serverSettings.ts` and `projectSettings.ts`; server `TextGeneration.ts`, `settingsSecrets.ts`,
  `sourceControlHostSecrets.ts`, and `ws.ts`; client-runtime `state/server.ts`; and web
  `ProviderInstanceIcon.tsx`, `Icons.tsx`, `ProviderSettingsPanel.tsx`, `SettingsPanels.tsx`,
  `SourceControlWritingSettings.tsx`, `settingsSearch.ts`, `useAvailableSettingsSearchItems.ts`,
  `useScopedModelAvailability.ts`, and `useSettings.ts`.
- **Use T3 Code in another app** (#33196). Outside agents reach T3 over its MCP HTTP server with
  OAuth, pairing codes, and T3 Connect (`AGENTS.md` boundaries 3 and 6): no
  `mcp/UseInAnotherAppDialog.tsx`, `mcpApps.ts`, or `mcpGate.ts`, no palette action in
  `CommandPalette.tsx`, no dialog host in `LazyRootDialogs.tsx` (which keeps only the custom
  snooze host), no MCP approval codes in contracts `auth.ts`, and no `mcpApprovalCodes`
  capability in `environment.ts`. Its narrow-screen layout for `FoldedSettingsSection.tsx` is
  carried. #34245's deferred tool exposure for Copilot over HTTP MCP is cut too: no
  `mcp/McpToolExposure.ts` or `toolSearch` toolkit. Provider-core `mcpSession.ts` keeps
  `MCP_TOOL_EXPOSURE_HEADER` and its modes as upstream's (99582d429f), because #39362's
  Antigravity tool proxy added them to provider-acp's `adapter.ts` and `mcpOverAcpBridge.ts` and
  provider-core's `orchestrationInstructions.ts` as generic hooks only the cut driver sets. #37825's peer-link pairing codes extend those approval codes, so
  contracts `auth.ts` keeps its form from before it; `environment.ts`'s `peerLinkPairingCodes`
  capability stays and `coderEnvironment.ts` omits it.
- **Keep awake** (#34128). A sleep inhibitor in a Linux workspace cannot keep the laptop awake: no
  `background/KeepAwake.ts`, `keepAwakeWhileAgentsWork` setting, Settings row, or search item.
- **Agent theme tools** (#35247). Theme CSS is carried (`themeCss.ts`, `ThemeCssEditor.tsx`, the
  `css` theme field); `t3_theme_read` and `t3_theme_set`, `environmentTheme.ts`'s `read` and
  `apply`, shared `themeCss.ts`'s `THEME_GUIDE`, and their tool presentations are not. The
  `defaultAppearance` settings and `ClientServerSettingsPatch` stay in contracts.
- **WSL paths** (#26030). Windows drive paths are not translated through `wslpath`:
  `AssetAccess.ts` and `WorkspaceFileSystem.ts` keep their form from before it.
- **Welcome page** (#33209). The first-run wizard was already cut, so the page that replaces it is
  too: no `onboarding/WelcomePage.tsx`, `welcomePage.logic.ts`, `welcomeState.ts`, `/welcome`
  route, or `docs/user/welcome-page.md`, and settings search has no `welcome-page` item
  (`primaryEnvironmentOnly`, `hasPrimaryEnvironment`). `AppSidebarLayout.tsx` keeps upstream's
  `showSidebar` prop, which `__root.tsx`'s minimal shell never sets, and
  `AddProviderInstanceDialog.tsx` takes no `showMoreProviders` (there is no "Show more" fold).
- **Cached worktree checkouts** (#32927). Upstream clones new worktrees from a cached checkout with
  macOS `clonefile`, so that half never runs in a Linux workspace. `vcs/gitIndexStat.ts` carries only
  the index flag scan that checkpoints use (#59340), and `vcs/worktreeCheckoutCache.ts` only
  `runPostCheckoutHook`, which worktrees prepared while the user types need (#66141). Not carried:
  the rest of that file, server `vcs/CheckoutCloner.ts`, the server's direct `ffi-rs` dependency, and
  `worktreeCheckoutCacheDir`; server `config.ts`, `GitManager.ts`, `GitVcsDriver.ts`,
  `GitVcsDriverCore.ts`, and `ProviderReplayHarness.ts` keep their form from before it. The
  `fastWorktreeCheckout` setting, capability, and row are carried since #56559, which prepares a
  new thread's worktree while its first message is typed.
- **Upstream repository tooling and CI-only checks.** Scenarios and e2e proofs (#34007, #34121):
  `.gitignore`, `AGENTS.md`, `package.json`, the app manifests, and `knip.jsonc` keep the fork's
  form. `apps/web/scripts/verify-built-boot.ts`,
  `AgentContextBudget.test.ts` and `agentContextBudget.json`, `.pnpmfile.cjs`, and upstream's
  14k-line `AcpAdapter.test.ts`. The v1 importer carries only messages, so pre-v2 screenshot
  `artifacts` are not shown, as on upstream.
- **Standalone issue trackers** (#19274's Linear layer, and Jira). They sign requests with a
  credential entered in Settings, which the provider scope rules out. Not carried:
  `@t3tools/issue-tracker-linear`, #38003's `@t3tools/issue-tracker-jira` (with
  `IssueTrackerHostLive.test.ts`), server `issue/IssueTrackerConnections.ts`,
  `issue/IssueTrackerHostLive.ts`, and `persistence/IssueTrackerBindings.ts` (migration 097 keeps
  its ID and creates nothing), source-control-core `IssueTrackerHost.ts`, web
  `settings/IssueTrackerSettings.tsx` and `state/issueTrackers.ts`, client-runtime
  `state/issueTrackers.ts`, the `issueTrackers.*` handlers in `ws.ts`, and the settings search
  item. `IssueService.ts` reads only a project's git-host tracker, `IssueTrackerRegistry.ts` keeps
  its form from before #19274, source-control-core `IssueTracker.ts` has no standalone tracker
  types, and **Settings → Source control & issues** (`SourceControlSettings.tsx`) has no tracker
  connections. The contracts stay. Linear's several teams (#40023) and accounts (#39179) are cut
  with it, but their tracker-agnostic parts are upstream's: `IssueService.projectScope`'s
  `select` (key prefix or named scope), the issue toolkit's `create_issue` `scope` (#40299), and
  plural git-host bindings, which a GitLab fork listing its upstream's issues (#39159) uses;
  `IssueService.ts`'s summaries carry a null `accountId`, and its standalone link resolution
  (#38425, #39169, #40587) is cut. `coderEnvironment.ts` omits `issueTrackerAccounts`.
- Also cut with their surfaces: WSL distributions (#38281), Git Bash drive paths and the
  Windows uninstall shell (#38104, #38043), OTLP export and per-RPC traces (#38091, #36863), the
  Android widget (#34390), usage history retention (#28111), agent theme tools (#36724, #37259),
  HTTP MCP for Command Code (#34004), GitHub's denounced-author closing (#37017), CLI JSON log
  output (#30898), OpenCode's background replies (#36887), Browser device preferences
  (#36846), and #37893's translatable copies for cut surfaces or mobile: shared `speechCopy.ts`,
  `promptLinksCopy.ts`, `usageFormatCopy.ts`, `usageLimitsCopy.ts`, and
  `t3McpToolPresentationCopy.ts`, and `KeybindingsSettings.logic.ts`'s dictation and Usage labels.
- **Cut in the 83119ae8bd sync** (each reverted whole, in upstream's context, so the carried files
  named keep their form from before it):
  - Agent feedback (#35871: T3-owned problem reports through telemetry): no `feedback/` service,
    feedback toolkit, `FeedbackRequestCard.tsx`, contracts `agentFeedback.ts`, Labs toggle, or
    `mcp/ToolFailures.ts` (#46222's failure codes, which `McpToolAccess.ts` does not record);
    migration 108 keeps its ID and creates nothing. `MessagesTimeline.browser.test.tsx` has
    no feedback report case (#52937). `McpInvocationContext.ts`,
    `OrchestratorMcpService.ts`, `ClaudeAdapter.ts`, `CodexAdapter.ts`, `Orchestrator.ts`,
    `ProviderRuntimeRecoveryService.ts`, `ProviderSessionManager.ts`, `runtimeLayer.ts`,
    `CodexDeveloperInstructions.ts`, `serverSettings.ts`, `ws.ts`, `TimelineV2EventRow.tsx`,
    `LabsSettingsPanel.tsx`, `settingsSearch.ts`, `useAvailableSettingsSearchItems.ts`,
    `_chat.settings.tsx`, `session-logic.ts`, client-runtime `state/server.ts`, contracts
    `clientRpcPermissions.ts`, `environment.ts`, `index.ts`, `orchestrationV2.ts`, `rpc.ts`, and
    `settings.ts`, provider-acp `adapter.ts`, and provider-core `ProviderAdapter.ts` and
    `runtimeInstructions.ts`.
  - MCP server sign-in (#39921: OAuth for an agent's MCP servers, AGENTS.md boundaries 3 and 5): no
    `mcpApps/McpSignIn.ts`, `McpSignInAction.tsx`, or `provider.mcpSignIn.*` RPCs; Claude and Codex
    adapters, `runtimeLayer.ts`, `ws.ts`, `TimelineWorkEntryRow.tsx`, client-runtime
    `threadCommands.ts`, contracts `clientRpcPermissions.ts`, `orchestrationV2.ts`, `provider.ts`,
    `providerSetup.ts`, and `rpc.ts`, and provider-core `ProviderAdapter.ts`.
  - Stack merge (#38973), GitHub-only: pull request `handlers.ts` and `tools.ts` and
    `PullRequestService.ts`. Agents' CI log and re-run tools (#26752) are carried since #45027 gave
    GitLab pipelines their logs and retries; their descriptions say MR.
  - TanStack Source (#40207, #40741): no `@t3tools/source-control-tanstack-source` or private pull
    requests (`visibility`, `privateChangeRequestRemote`); `GitManager.ts`, pull request
    `handlers.ts` and `tools.ts`, `PullRequestService.ts`, `SourceControlProviderRegistry.ts`,
    `sourceControlDefinitions.ts`, `PullRequestDetailLayout.tsx`, `PullRequestDetailPanel.tsx`,
    `PullRequestRow.tsx`, contracts `pullRequest.ts`, source-control-core
    `PullRequestProvider.ts` and `SourceControlProvider.ts`, source-control-definitions'
    `registry.ts`, and client-runtime `contractLabels.ts`. #49105's private pull requests on
    Source are cut with it: `GitManager.ts`, `Orchestrator.ts`, `GitVcsDriver.ts`,
    `GitVcsDriverCore.ts`, `PullRequestThreadDialog.tsx`, `useRightPanelActions.ts`,
    `PullRequestDetailPanel.tsx`, `pullRequestDetail.logic.ts`, `useThreadLinkedPullRequest.ts`,
    `useOpenPanelPullRequestUrl.ts`, `useProactivePanels.ts` (no `withPullRequestUrlHost`),
    `rightPanelStore.ts`, and source-control-core `threadPullRequests.ts`.
  - Feature flags (#40594), whose only flags gate cut surfaces: no shared `FeatureFlags.ts`;
    `os-jank.ts`, `server.ts`, `ws.ts`, `SourceControlProviderRegistry.ts`, `builtInDrivers.ts`,
    `sourceControlDefinitions.ts`, `SecretRequestCard.tsx`, `SettingsSidebarNav.tsx`,
    `settingsSearch.ts`, `useAvailableSettingsSearchItems.ts`, `env.ts`, `vite-env.d.ts`, web
    `vite.config.ts`, client-runtime `state/server.ts`, contracts `server.ts`
    (`ServerFeatureFlags`), source-control-core `driver.ts`, and source-control-definitions'
    `registry.ts`.
  - The `/ws` heartbeat (#40932; the helper has no `/ws` route): no `socketHeartbeat.ts`; `ws.ts`.
  - Linked environments' pairing and session extras that the gateway hub replaces: links renewed
    while used (#39399), linking several at once (#39426), the environments map (#39445), linking
    through another environment (#40036), and connecting from a read-only linked thread (#39439):
    `McpInvocationContext.ts`, `PeerLinks.ts`, `PeerMcpClient.ts`, `server.ts`, `ws.ts`, web
    `state/environments.ts` and `state/session.ts`, client-runtime `package.json`, and contracts
    `clientRpcPermissions.ts`, `environment.ts`, `peerLink.ts`, and `rpc.ts`.
  - Pairing-link renewal with a device key (#37980, #37990): contracts `auth.ts` and
    `environment.ts`, and client-runtime `connection/catalog.ts`, `driver.ts`, `model.ts`,
    `registry.ts`, and `resolver.ts`.
  - The preview tunnel and desktop port forwards (#37947, #37948, #38045, #39393, #39415): no
    `PreviewTunnel.ts`, web `state/previewTunnel.ts` or `state/portForwards.ts`, or
    `CommandPalettePortForwardItems.tsx`; `server.ts`, `ThreadServersPanel.tsx`,
    `CommandPalette.tsx`, `settingsSearch.ts`, client-runtime `contractLabels.ts`,
    `state/session.ts`, and `package.json`, and contracts `environment.ts` and `settings.ts`.
  - Duplicating browser tabs (#29681): `ChatView.tsx`, `RightPanelTabs.tsx`, and
    `useRightPanelActions.ts`.
  - Proxied usage limits by model (#30778): `ChatView.tsx`, `ThreadDetailsUsage.tsx`, contracts
    `providerUsageLimits.ts`, and the replay harness's `ProviderReplayFixtures.ts`,
    `ProviderReplayHarness.ts`, and `fixtures/index.ts` (no `usage_limit` fixture).
  - Linear issue links in messages (#38854): `ChatMarkdown.tsx`, `openIssueLink.ts`, client-runtime
    `issueLinks.ts`, contracts `issue.ts`, and source-control-core `IssueTracker.ts`.
  - Cursor out of process (#39526), fx Full access (#26969, `RuntimePolicy.ts`), Antigravity Auto
    review (#39378, provider-acp `adapter.ts`), mobile guest sharing (#29391,
    `GuestShareDecider.ts`), Apple Speech (#34027) and voice setup (#39552), mobile feed (#31907),
    and mobile:audit (#40102): `ProviderOrchestrationAdapterInfrastructure.ts`, `package.json`, and
    `pnpm-workspace.yaml`.
  - MCP events for outside agents (#40774): no `milestones/MilestoneEvents.ts`,
    `McpInvocationContext.hiddenFromThreads`, or MCP Events extension in
    upstream's `patches/effect@4.2.0.patch`, which the fork does not carry: effect 4.2.0 ships
    #41379's SqlClient transaction fix, the only part the fork's earlier effect patch kept. The
    milestone hub #40774 adds is carried (see Providers and orchestration).
  - Reading a linked environment's threads through this one (#39406's relay, and #39515's linked
    thread page): no `PeerThreadRelay.ts`, `linkThreadHttp.ts`, `eventStreamResponse.ts`, web
    `LinkedThreadPane.tsx`, `LinkedThreadPage.tsx`, `ReadOnlyThreadTimeline.tsx`,
    `linkedThreadSurface.ts`, `state/linkedThreadView.ts`, or `/linked/…` route, client-runtime
    `linkedThread.ts` or `state/threadStream.ts`, or `peerLinks.names`, `subscribeThread`,
    `threadHistoryPage`, and `threadItem` handlers (`CoderWsRpcGroup` omits them, and
    `coderEnvironment.ts` omits `linkThreadStream`); `PeerLinks.ts` has no `names`. The gateway hub
    lets the browser open a connected workspace's threads directly. #39406's general refactor
    (`ReadOnlyComposerBar.tsx`, optional `commandOutput`) and #39515's side threads
    (`SideThreadPane.tsx`, `rightPanelStore.openThread`, the `sideThreadOpenTarget` setting) are
    carried. `rightPanelStore.ts`, `closedViewStore.ts`, `reopenClosedView.ts`,
    `RightPanelTabs.tsx`, `RightPanelSurfaceContent.tsx`, `useOpenSurfaceInMainView.ts` (thread
    surfaces only), `lib/sideChatPane.ts`, `MarkdownThreadLink.tsx`, `routeTree.gen.ts`, and
    client-runtime `rpc/client.ts` have no linked-thread surface; `V2LifecycleRow.tsx` and
    `ThreadRelationshipsControl.tsx` open a delegated task in another workspace through
    `coder/remoteThreadOpener.ts` (in place when that workspace is connected, else a hint to
    connect it; the delegated parent's row does the same), as does `BackgroundWorkDetails.tsx`'s Open subagent button (#44393); `SettingsPanels.tsx`'s side-thread description names no linked environment.
  - Later voice and preview commits that build on cut code: #40553's detached dictation send
    (`useComposerSend.ts`, `ChatComposer.tsx`, `ChatView.tsx` keep its route guards only), #40253's
    `speechInput` checks in `ChatComposer.tsx`, and #40390's forwarded remote-server click
    (`ThreadServersPanel.tsx` keeps the fork's form). #40191's link-only machines in the `@` menu
    are empty (`useComposerMenuItems.ts`). #39331 (deleted sessions in pending lists) serves only
    the cut ACP session delete, so `AcpSessionManagementSection.tsx` keeps its form from before it.
- **Cut in the 30a7aae9a3 sync** (reverted whole in upstream's context, except where a carried
  part is named):
  - User-hosted HTTP usage sources (#41291; usage dashboards are out of scope): contracts as above,
    `serverSettings.ts`, `ws.ts`, `ThreadDetailsUsage.tsx`, client-runtime
    `connection/compatibility.ts`.
  - Push-hook approval for agents below Full access (#42535; it needs MCP elicitation the bridge
    lacks): `GitManager.ts`, `vcs/GitVcsDriver.ts`, `GitVcsDriverCore.ts` and its tests, pull
    request `handlers.ts` and `tools.ts`, the Claude and Codex adapters, `TimelinePendingApprovalRow.tsx`,
    `ChildThreadApprovals.tsx`, client-runtime `threadRequests.ts`, and provider-core
    `McpProviderSessions.ts`. Its `RepositoryHooks` policy is carried with `all` and `none` only
    (`GitVcsDriver.ts`; `GitVcsDriverCore.ts`'s `hookLimits`, and `readConfiguredHooks` returning
    names), so worktree handoffs below Full access (#53385) and background fetches (#53376) run
    no repository hooks, as upstream.
  - GitHub-only: stack auto-merge through `includeStack` (#41809: `PullRequestService.ts`,
    `PullRequestDetailPanel.tsx`, `PullRequestStackMenu.tsx`, pull request `handlers.ts` and
    `tools.ts`), issue statuses (#41795), and same-repository workflow approvals (#26561).
  - Desktop, relay, and Connect: database migration progress (#37209: `server.ts`,
    `persistence/Migrations.ts`, `httpResponseErrorGuard.ts`; `Migrations.ts` keeps the fork's
    "(n of m)" log text), Connect device sign-in notices (#42311), WSL readiness proofs (#41985:
    `config.ts`, `http.ts`), remote file opening over SSH (#29771: `FileBrowserPanel.tsx`,
    `contextMenuFallback.ts`, `fileContextMenu.ts`), preview app links (#41168), relay tracing
    (#42356, #42450, #42464: `ws.ts`, `ScheduledTaskService.ts`, client-runtime `state/server.ts`;
    contracts keep the field), the desktop's thread-sound unlock (#41518:
    `ThreadNotificationCoordinator.tsx`), and #41757's preview page world (`ChatMarkdown.tsx`'s
    `onAuxClick`).
  - #41769's hosted pairing part (`PairingRouteSurface.tsx`); `serverSettings.ts`'s unreadable-file
    fallback sets only carried fields. Its approval text is carried.
  - Later commits on cut surfaces: #42263's per-thread MCP sign-in (on #39921), #42856's citation
    dictation (`AssistantCitationChip.tsx`, `AssistantCitationCommentEditor.tsx`), #42286's
    floating-preview inset (`MessagesTimeline.tsx`), #42882's in-app web search links
    (`V2ItemInspector.tsx`), and #41852's find bar in a maximized pull request
    (`shortcuts/chatRouteCommands.ts`; `PullRequestsColumn.tsx` is carried).
  - Workflow pieces with no carrier here: the `t3 workflow` CLI, workflow evals, the
    `skills/t3-workflows` skill, workflow webhook routes, and #41202's workflow event types for
    outside clients (`McpInvocationContext.ts`'s `hiddenUnlessWorkflowEvents`, with MCP events).
  - Tooling: `scripts/metrics/` (client, server, and mobile metrics), the dev runner's
    `scripts/lib/dev-runner-lock.ts`, and #39662's `bench` scripts (the `.bench.ts` files are not
    carried).
- **Cut in the 99582d429f sync** (reverted whole in upstream's context, except where a carried
  part is named):
  - Jira Cloud as a standalone issue tracker (#38003; see Standalone issue trackers above).
  - Mobile and desktop pieces: #44015's mobile EPUB WebView page (`apps/web/epub-preview.html`,
    `src/epubPreviewMain.tsx`, the second Vite input and knip entry, and shared `filePreview.ts`'s
    `epubPreviewRequest`), the `@exodus/bytes` patch and its `pnpm-workspace.yaml` hunk (#43214's
    mobile TextDecoder; its GB18030 fallback is carried), #44008's Hermes-only `@zip.js/zip.js`
    patch (the password unlock is carried), and the desktop's history buttons in
    `SidebarChrome.tsx`.
  - Later commits on cut surfaces: #43212's macOS resource monitor (resource telemetry), #42567's
    peer-link prefetch, #43211's Linear host
    check, #43401's auto-balanced draft move (load balancing; its shared draft workspace default
    is carried), #44176's theme publish lock in `environmentTheme.ts` (the `t3 theme` CLI), #43043's
    redirected-secret guard (secret providers and the uncarried provider clients), #43782's hub
    `unreadProviders` (usage sources), and #43674's saved-route refusal (relay routes).
  - Docs for cut surfaces: `docs/user/browser.md`, `cli.md`, `diagnostics.md`, and
    `providers-grok.md`. The rest of #43206's copy pass is carried: upstream-first pages take its
    text with the fork's wording and deltas, while `install.md`, `permission-modes.md`,
    `source-control.md`, `project-settings.md`, and `composer.md` keep the fork's text with the
    carried features' paragraphs added; `docs/user/README.md` indexes carried pages only.
- **Cut in the 72d700a78c sync** (reverted whole in upstream's context, except where a carried
  part is named):
  - Host pressure (#44713): no sidebar memory, disk, or load warnings, `hostPressure` config event
    or capability, or machine load in the environment T3 tool; they read the cut resource
    telemetry. Contracts have no `hostPressure` subscription option (`environment.ts`, `rpc.ts`)
    or `hostPressureUpdated` config event (`server.ts`), shared `AgentScope.ts` has no
    `controlGroups` or `AgentControlGroups`, and the server's `process/agentScope.ts` lists none.
  - Thread details machine load (#44714): no `ThreadDetailsMachineLoad` or `machineLoad` item; the
    workspace header's health card shows `coder stat` CPU, memory, and disk instead.
  - Jira Service Management's internal note or customer reply (#39942), with Jira.
  - #45137's peer reachability outcomes (upstream's HTTP peer client and relay); migration 120 stays
    as an omitted entry.
  - The composer's attach-folder item (#33261, desktop folder picker), saved-environment rename
    (#31948, Coder names workspaces), and #45013's queued `/usage-limits` edit (usage panel).
  - Projects settings' import row (#44662), which opens the cut Welcome page:
    `ProjectsSettings.tsx` has no "Import projects and their threads" row.
  - Usage-history and sign-in consent (#43948): contracts' `providerInstance.ts` has no
    `usageAccess`, `ProviderUsageAccess`, or `withProviderUsageAccess`, and there is no
    `UsageAccessDialog` or registry grant. Its startup skill scan skip (`ClaudeProvider.ts`) and
    `ClaudeHome.ts` guard are carried (see Usage).
  - Later commits on cut surfaces: #45058's provider event log sweep (`storageCleanup.ts`; the fork
    writes no provider event logs), #44462's Antigravity native goal command (`provider-acp`
    `adapter.ts`), #39938's standalone tracker branch (`IssueService.ts`), #43541's secret source
    scope check, and #44547's "ChatGPT account" settings search term.
- **Cut in the c2e3cec139 sync** (reverted whole in upstream's context, except where a carried
  part is named):
  - Upstream's Blume docs site (#44630): no `apps/docs/`, page frontmatter in `docs/user/`, or
    its guide images (`docs/user/images/`), which show desktop, phone, and cut panel tabs.
  - GitHub HTTPS clones retried over SSH (#47239): `SourceControlRepositoryService.ts` keeps its
    SSH-to-HTTPS fallback only; the registry parses no GitHub remote.
  - Uploads and HTTP requests rechecking a stale host route (#47906): the gateway is the one route,
    so client-runtime `connection/supervisor.ts` has no `checkHttpOrigin` or `activeLease` reset,
    `state/connections.ts` no `createCheckHttpOriginCommand`, and web
    `lib/attachmentUploadQueue.ts` no transport-failure origin check.
  - Pull request tool failure reasons (#47725, telemetry codes): no `reason` on the
    `pullRequests` toolkit's `PullRequestForgeError` (`tools.ts`, `handlers.ts`) or in
    `PullRequestService.ts`'s project list errors (see Contracts).
  - The desktop app's `.asar`-safe file system (#48001): no `AsarSafeFileSystem.ts`; `server.ts`
    keeps Node's file system.
  - Later commits on cut surfaces: #47289's dropped-folder path (desktop folder drops,
    `ChatComposer.tsx`), #47714's base refresh in web draft routing (load balancing;
    `GitVcsDriverCore.ts`'s refresh is carried), #48335's binary install lock (registry installs),
    #48338's and #48407's session-delete parts (`driver.ts`, `AcpSessionManagementSection.tsx`,
    `sessionPages.ts`'s `forgetSession` with its test case and call;
    #48407's import ownership is carried), #47677's panel find check and #47830's `previewOpen`
    (browser preview), #47693's and #47748's address-bar URL parsing (shared `preview.ts`),
    #48148's dictation cancel (`DiffCommentAnnotation.tsx`), #47463's Antigravity HTTP MCP
    (provider-acp `AcpSessionRuntime.ts`), #48531's Cursor SDK bump, #47610's editor-open path in
    `GitActionsControl.tsx` (local editor), #47789's browser and access settings redirects,
    #47234's WSL and file manager folder picks in `CommandPalette.tsx` (desktop folder picker),
    #47883's dictation check in `lib/moveDraftToProject.ts`, #48518's show-in-file-manager action
    in `AttachmentFilePreview.tsx` (its disk image preview is carried), #47677's panel find
    responder in `FileBrowserPanel.tsx` and its `chatRouteCommands.browser.test.ts` case, and the
    `feedback_request` item in client-runtime `turnFoldReplies.ts` (agent feedback).
  - Upstream's new browser tests that need the fake app environment (`test/fakeEnvironment.ts`, not
    carried): the citation draft (#47282) and Workflows page (#47997) ones.
  - #47997's wait for a primary environment in `workflows/useWorkflowEnvironmentIds.ts`: there is
    none, since every workspace is remote.
- From the 70ec4c2d73 sync:
  - #47943's Labs MCP gateway (`McpGateway.ts`, `McpGatewayHttp.ts`, `McpClientOAuth.ts`,
    `mcpGatewayPolicy.ts`, `McpSignIn.ts`, `McpSignInNotices.ts`, web `McpSignInDialog.tsx`,
    `McpSignInCard.tsx`, `McpServerIconsContext.tsx`, client-runtime `mcpGatewayRevision.ts`),
    whose agents would reach a T3 MCP server (boundary 6) and whose sign-ins T3 would hold.
    `mcpUpstreamDestination.ts` stays for `McpServerIcons.ts`. Carried files keep none of its
    hunks, nor #47948's gateway sign-in hunks: `ProviderSessionManager.ts` (gateway routing and
    revocation), `ClaudeAdapter.ts` and `CodexAdapter.ts` (`gatewaySignInRequired`, the
    sign-in reconnect, the `failed` sign-in status), provider-acp `adapter.ts` (servers routed
    through the gateway), provider-core `ProviderAdapter.ts` (`reconnect`) and `mcpSession.ts`
    (`gatewaySignInRequired`), `runtimeLayer.ts` (`McpSignIn` and `McpSignInNotices` layers),
    and contracts `clientRpcPermissions.ts` (the `mcpGateway.signIn*` and `signOut` scopes) and
    `settings.ts` (`mcpGatewayEnabled`).
  - #49141's Nitro mobile port (`apps/mobile-nitro/`) and the shared modules only it imports:
    client-runtime `pullRequestAgentTasks.ts`, `pullRequestList.ts`, `pullRequestStack.ts`,
    `rpc/backgroundActivity.ts`, `state/homeProjectScopes.ts`, `threadOrderHold.ts`,
    `threadOutbox.ts`, `threadProviderInstance.ts`, `state/workspace.ts`, and shared
    `mobileTheme.ts`, and its additions to `issueList.ts`, `operations/projects.ts`,
    `reviewGuideTour.ts`, `state/checkpointDiff.ts`, `state/threadRepositories.ts`,
    `state/threadSubagents.ts`, shared `composerContextReferences.ts`, and `markdownLinks.ts`.
    Carried code imports `threadListLayout.ts`, `threadOrder.ts`, and `threadListEnvironments.ts`,
    which stay. The history paging cases in `threads-sync.test.ts` (#48561, #48720) use the
    fork's `historyPage` RPC harness.
  - #48468's mobile resume replacement socket in client-runtime `connection/supervisor.ts`.
  - #48244's host pressure split: web `presentation.ts` reads the config as is and has no
    `environmentHostPressureAtom`; `ChatCanvas.tsx`'s `previewEndInset` is always null, since no
    floating preview covers the timeline.
  - #45136's usage navigation entry: client-runtime `navigationEntries.ts` and
    `SidebarNavigationSettings.tsx` list only merge requests and issues.
  - Upstream's browser tests on cut harnesses: the sidebar's woken row (fake app environment) and `settings/LinkEnvironmentDialog.browser.test.tsx` (peer-link pairing).
- From the 43c58fae01 sync:
  - Read-aloud (#35910 and its follow-ups), like voice input: carried files keep none of its
    hunks (`AssistantSelectionToolbar.tsx`'s read-from-here action, `markdownRenderer.ts`'s speech
    offsets, `wordsHast.ts`'s math source range and #50217's checks of it in `wordsHast.test.ts`,
    `ChatMarkdown.tsx`'s and `MarkdownFileLink.tsx`'s `spoken` prop, shared
    `fileLinks.ts`'s `fileLinkLabelParts`, and the export of `markdownMath.ts`'s
    `mayContainMath`).
  - Install and sign-in from Welcome (#49783) and renaming an environment (#49799): Coder names
    workspaces, and providers are configured in the workspace.
  - #49448's headless host approval (relay), #48440's Ack batching (see Contracts; its idle pings
    are carried), #48474's response compression and compact peer reads (contracts'
    `PeerLinkSubscribeThreadInput`; `peerLinksSubscribeThread` keeps `PeerLinkThreadInput`),
    #48486's and #48507's mobile and incremental usage parts (contracts'
    `ServerProcessResourceHistoryInput.sinceTimestamp` and its result's `incremental`), and
    #48443's device and preview stream changes.
  - #49422's Codex direct-tools MCP registration (provider-core `mcpSession.ts` has no
    `MCP_DIRECT_TOOLS_HEADER` or `CODEX_DIRECT_ONLY_T3_TOOLS`). #39930's `preferResumeSession` hook in provider-acp's
    `adapter.ts` is upstream's, and only the cut Antigravity driver sets it, so Kilo Code still
    loads a session before it tries to resume one.
  - Later commits on cut surfaces: #49966's no-copy-on-write probe for `t3 service`
    (`noCopyOnWrite.ts`'s `setNoCopyOnWrite`), #49745's oversize attachment local path (desktop;
    `useComposerAttachmentIntake.ts`, which is otherwise upstream's), #49891's agent feedback inheritance label
    (`SettingInheritance.tsx`), the mobile Home reorder exports of client-runtime
    `threadShell.ts` (#49742), contracts `previewAutomation.ts`'s `profileWarning` (#50155,
    browser preview), #50503's trace upload pacing, the wire benchmark environment names in shared
    `testing/providerEnv.ts`, the doctor-only `directory` of `DatabaseMaintenance.ts`'s space
    shortfall (#49774), #50492's `desktopBridge` image copy in `MediaActions.tsx`, the MCP sign-in rekey
    in `ClaudeAdapter.ts`, and the fast-checkout row's clone wording (`settingsSearch.test.ts`).
- From the 48308f146c sync:
  - The Windows reveal worker (#51623) and custom desktop frontends (#51214, with
    `docs/user/custom-frontends.md`), as local reveal and the desktop app are cut.
  - Later commits on cut surfaces: the Jira assignee search (#50581: `IssueListFilterPickers.tsx`,
    `IssueListFilterPickers.logic.ts`, client-runtime `issues.ts`'s `assigneeSearch`), external
    clients' force stop (#50935), T3 Connect pairing (#51174), peer name lookups (#51284), `t3
    doctor`'s settings check (#51317), provider event log flushing (#51606), the ACP HTTP MCP
    notice (#47724), Devin skills (#40280), OpenCode's pre-update stop (#51876), usage limit bar
    fill (#49835), environment auth failure reasons (#49759), the MCP sign-in dismissal (#51141;
    its move-failure dismissal is carried), device tools by opened id (#51711), the Browser
    panel's history and startup errors (#50624, #50651), Claude's device guidance
    block (#31540).
- From the 447c4291c4 sync:
  - Attachments up to 2 GiB on a direct route (#51627): every upload goes through the gateway, so
    web `composerAttachmentFiles.ts`'s `environmentFileAttachmentBytes` takes only the server config
    and applies `PROVIDER_SEND_TURN_MAX_FILE_BYTES`, as `http.ts`'s upload route does;
    contracts and client-runtime keep upstream's larger constant and helper.
  - Windows kill jobs (#52705: `windowsJob.ts`, `process/agentScope.ts`) and the peer name lookup
    cap (#52654); agents run in Linux workspaces only.
  - The copy shortcut for the active right-panel surface (#52141) is carried without browser pages
    (`useActiveCopyReferenceTarget.ts`, `ReopenClosedViewShortcut.tsx`) or linked-thread surfaces
    (`copyThreadReference.ts`).
  - Keeping the chosen base branch when Run on changes (#52182) is carried for the manual switch
    only (`useDraftEnvironmentRouting.ts`); auto balance stays cut.
  - A stash's thread mentions (#52363) are checked with no linked machines (`ChatComposer.tsx`).
  - Voice input across thread switches (#52134; its saving and closing of a hidden thread's open citation
    comment is carried: `assistantCitationCommentDismissal.ts`,
    `usePendingThreadRequests.ts`, `questionAttachments.ts`), the voice composer and settings
    redesign (#52979, #53176, #53099: `AdvancedSettings.tsx`), and PCM16 voice uploads (#52990).
  - #52997's MCP sign-in notice in chat (its `disabledAgentMcpServers` setting is carried since the
    27a7299ec7 sync, see Settings → Tools above), text generator `{ update }` patches
    (#52334: contracts `TextGeneratorUpdate`, shared `serverSettings.ts`), custom frontends in the
    palette (#51722), T3 Connect on first run (#53061), the Tailscale Serve output (#53127),
    agent recording clips (#52993), the Browser address bar's search (#53223) and background tabs
    (#53257), #52341's `xs-multiline` button size, #52378's provider environment rows, and the
    ACP tool proxy for other agents in #50365 (its gate scripts are carried).
- From the 9f49fdc79b sync: dictation cleanup's plain-text JSON reply (#53616, voice input:
  provider-core `textGenerationOperations.ts`, `ClaudeTextGeneration.ts` and its
  `testing/ClaudeTextGeneration.fixture.mjs`, `CodexTextGeneration.ts`), and `ProviderRegistry.ts`'s
  `layerEmpty` (#53528) stubs no secret, update, or usage-limit method. Antigravity's background
  command, worker watchdog, and steering fixes (#53485, #52163, #53525) leave generic hooks in
  provider-acp's `adapter.ts` as upstream's, though no carried driver sets them.
- From the 27a7299ec7 sync (reverted whole in upstream's context, except where a carried part is
  named):
  - Voice input, like the rest of it: dictation in comment editors (#53102), the split microphone and
    send buttons (#53995), model prewarming (#53103), cleanup tagging (#53104), the missing
    microphone text (#53894), the device switch (#54148), and recordings as attachments (#55091:
    `AudioPreview.tsx`, `InlineAudioPreview.tsx`, `ComposerAttachmentStrip.tsx`,
    `TimelineUserMessageRow.tsx`, `composerContextPresentation.tsx`, `composerContextRecords.ts`,
    client-runtime `threadTitle.ts` and `userMessage.ts`, provider-core `attachmentPrompt.ts`, and the
    ACP adapter's audio blocks). MP3 and M4A files still reach Codex (#54619) through `CodexAudio.ts`,
    which checks the WAV header itself, and `speech/synthesisTimings.ts`, cut to its MP3 frame reader.
  - Usage and machine state: usage limits in thread details (#55118, #55339, #54608), quota by
    account (#54605), the sidebar footer's machine warnings (#55047), and agent memory on macOS
    (#55323: shared `AgentScope.ts`, `process/agentScope.ts`, and each adapter's
    `trackAgentProcess`).
  - Telemetry: pull request and wait failure codes (#53661, #47781: pull request `handlers.ts` and
    `tools.ts`, the orchestrator toolkit's `handlers.ts`), client names on RPC spans (#55202: `ws.ts`),
    and the older-history read counters (#55675: `CommandOutputHub.ts`, `ContextHandoffService.ts`,
    `ThreadManagementService.ts`, `OrchestratorMcpService.ts`, and `server.ts`).
  - Windows FFI reads of processes, environments, and listeners (#55472, #55358, #55430, #55403):
    agents run in Linux workspaces, and the fork has no `ffi-rs`. `windowsProcessEnvironment.ts`,
    `windowsTcpListeners.ts`, `PortScanner.ts`, and `terminal/Manager.ts` keep the form from before
    them.
  - Claude in Chrome (#52256: `ClaudeAdapter.ts`), theme
    routing for Codex (#53642: `CodexDeveloperInstructions.ts`, provider-core
    `orchestrationInstructions.ts`), the Browser's spaced addresses (#53865), SSH discovery past
    tunnels (#55552: shared `HostProcess.ts`), Connect host wake-up (#53817: client-runtime
    `connection/layer.ts`), the mobile socket resume (#54292), desktop wake and update notices
    (#55415, #54700, #55313), the mobile Issues project filter (#52120: client-runtime
    `issueList.ts`), and upstream's startup chunk budget (#54937).
  - The load balancer's offline move (#55121: `useDraftEnvironmentRouting.ts`) and the startup
    welcome thread lookup (#55567: `serverRuntimeStartup.ts`).
  - Generic hooks that only uncarried providers and hosts set stay as upstream's: Antigravity's
    steering and questions (#53768, #55295), OpenCode's shell output (#54630), and the GitHub,
    Cursor Origin, and TanStack Source list fixes (#55316, #55622, #45657, #55389).
- From the 0bfb0baf93 sync:
  - Dictation (#55959), device, simulator, desktop, Connect, and pairing changes, and usage by account
    (#55810: `ThreadDetailsUsage.tsx`).
  - Long database upgrade progress (#55742: `Migrations.ts`, `index.html`, and the startup status's
    `long` in contracts `server.ts`), which the desktop and hosted startup screens show.
  - Windows idle release of Codex workers (#55933: `CodexAdapter.ts`, `agentScope.ts`, shared
    `AgentScope.ts`) and prompt suggestions in usage totals (#56045: `CodexAdapter.ts`).
  - Auto balance over linked machines (#56052: `composerSend.logic.ts`, `useComposerSend.ts`,
    `useDraftEnvironmentRouting.ts`).
  - Agents arranging sidebar thread rows (#45791), with the agent theme tools above. The row
    layout setting is carried; `SidebarRowLayoutRow.tsx` and `SettingsPanels.tsx` write no
    `sidebarRowLayoutSetAt`, which orders a device's choice against an agent's.
  - Windows drive paths (#55930, #56122): `coderEnvironment.ts` advertises `windowsDrivePaths: false`,
    so chat and `ThreadFind.ts` show them as text, and `MessageMediaSizes.ts` translates none. The
    mobile-only regex helpers in shared `markdownLinks.ts` are not carried.
  - `state/sharedSettings.ts` in client-runtime, which only mobile reads since #56108.
  - Generic hooks kept as upstream's: the conversation read `mode` and cursors that cut GitHub's
    query cost (#55624; GitLab's driver ignores them) and settings form description links
    (`ProviderSettingsForm.tsx`, #52947, set by Bitbucket's form).
- From the ca9acf868e sync (reverted whole in upstream's context, except where a carried part is
  named):
  - Home Screen widgets (#56206, #56238, #56597), which only the phone apps draw: contracts
    `homeWidget.ts`, `baseSchemas.ts` (`HomeWidgetId`), `clientRpcPermissions.ts`, and the three
    RPCs; `ws.ts`, `server.ts`, and the toolkit; provider-core `orchestrationInstructions.ts` and
    `CodexDeveloperInstructions.ts`; shared `toolOutput.ts` and `t3McpToolPresentation.ts`;
    client-runtime `t3ToolSummary.ts` and `work-log/presentation.ts`; and the timeline card
    (`session-logic.ts`, `MessagesTimeline.logic.ts`, `MessagesTimeline.tsx`).
  - Automatic provider CLI updates (#55152: `ProviderSettingsPanel.tsx`, `settingsSearch.ts`,
    contracts `settings.ts`, `server.ts`, and `providerMaintenanceCommandCoordinator.ts`'s
    `workLease` and `machineHasWork`). Updating a CLI by hand stays.
  - Remembered approvals for T3's own tools (#56425: `CodexAdapter.ts`, `CommandPolicy.ts`,
    `CodexMcpElicitation.ts`, `Orchestrator.ts`, `ws.ts`, `ComposerPendingApprovalActions.tsx`,
    contracts and shared `serverSettings.ts`), since T3's tools are never an MCP server here.
  - The linked-thread view's unchanged snapshots and text deltas (#57163, #56325: contracts
    `orchestrationV2.ts` and `peerLink.ts`, client-runtime `state/peerLinks.ts`), as the view is cut.
  - Terminal pages opening in the Browser (#44437: `terminal/Manager.ts`, `server.ts`, contracts
    `environmentHttp.ts`), Claude's remote sign-in code (contracts `providerSetup.ts`), and the
    registry PATH reader for Windows hosts (#56458: shared `shell.ts`, its `koffi` dependency).
  - GitHub's and Cursor Origin's agent-made stacks (#57042: pull request `handlers.ts` and
    `tools.ts`, `PullRequestService.ts`, source-control-core `linkChangeRequestStack`), and
    Bitbucket's **Open settings** button for missing credentials (#55995: `PullRequestsPage.tsx`; the
    server and source-control-core half is carried).
  - Dictation's locks on the composer (#56328; the rest of that change is carried), per-account usage
    rows (#47178: `ThreadDetailsUsage.tsx`), Claude wrappers behind Windows `.cmd`
    shims (#57357: `ClaudeExecutable.ts`; shared `resolveSpawnCommand` is upstream's), and the sort
    and link check in shared `directoryEntries.ts` that only uncarried drivers call.
  - Upstream's client-runtime stories (#57011: `packages/client-runtime/stories` and `testkit`) run
    over fake relay, SSH, and HTTP sign-in hosts that the fork has no code for. The fork keeps the
    client-runtime tests that commit deleted where they cover carried code.
  - Generic hooks kept as upstream's: the ACP adapter flavor's `idleTimeoutMs` and stdin-wait and
    parked-worker hooks (#57252, #56626, #56209), set only by Antigravity.
- From the 00a98a03cb sync:
  - GitHub's workflow artifacts beside a pull request (#56933: `pullRequestArtifact.ts`,
    `PullRequestArtifactsTab.tsx`, client-runtime `pullRequestReferences.ts` and
    `state/pullRequests.ts`, contracts `pullRequest.ts` and `rpc.ts`, `PullRequestService.ts`, the
    pull request toolkit, and source-control-core `PullRequestProvider.ts`), which no GitLab driver
    offers. Its generic refactors are carried.
  - The offer to move a heavy thread off an overloaded machine (#46872: `ProjectionStore.ts`,
    `ThreadHandoff.ts`, and the contract fields above) and the disk-wait half of the host pressure
    readout (#58649), which read host telemetry the helper does not collect.
  - Titles for voice-only threads (#57499, #57909: `Orchestrator.ts`, provider-core
    `textGenerationPrompts.ts` and `threadTitleContext.ts`), since dictation is cut.
  - One server per base directory: `loopbackClaim.ts`, `ProviderHost.ts`'s `isBaseDirShared`, and
    `serverOwnership.ts`; the gateway starts one helper per workspace.
  - Upstream's build-time HTML scripts (`scripts/generate-html-render.ts`, #57576): the generated
    files are carried, but the root has no esbuild or Effect to regenerate them.
  - Node's compile cache (`scripts/lib/compile-cache.ts`), the
    browser's focus check in `usePasteToFocusComposer.ts` (#58567), mobile's swipe check
    (`threadListLayout.ts`) and group editor (`threadGroupEditor.ts`), and replacing a peer's old
    token over HTTP (`PeerLinks.ts`).
  - Generic code kept as upstream's: Azure, Bitbucket, and `visualstudio.com` URL forms in shared
    helpers, and the ACP adapter's steer and subagent settling (#58146, #58132), and provider-core
    `managedProvider.ts`'s `refreshUsageOnInterval` option, which only OpenCode passes.
- From the d39a0b1a31 sync:
  - Agents' feedback controls (#59791, #59831, #59839), so `orchestrationInstructions.ts` has no
    feedback lines and `composerDispatch.ts` no `/feedback`; the prompt-envelope stripping (#60470) is
    carried.
  - Voice input, like the rest of it: Cohere's local models (#50877), its setup renders (#60530),
    and saved recordings (#59982, #60569: `voiceRecordingStore.ts`, `restoreFileBytes` in
    `composerDraftStore.ts`). Audio attachments to Codex are carried, with
    `speech/synthesisTimings.ts` trimmed to its MP3 frame parsing.
  - Accounts of source-control hosts (#21581, #21582): the settings rows, `accountRules`,
    `credentialNamespace`, and contracts `pullRequest.ts`'s `repository` routing field. The per-agent
    `agentEnvironment` hook (#21583:
    `AgentSourceControlEnvironment.ts`, `RuntimePolicy.ts`, source-control-core `driver.ts`) is kept
    as upstream's generic code, but only GitHub sets it, so `runtimeLayer.ts` provides `layerNone` and
    a turn looks up no repository.
  - Merging usage-limit accounts (#60580: shared `usageLimits.ts`), the issue page's filter for machines expected
    offline (#59112: `IssuesPage.tsx`), and the owner check for a base directory shared by several
    SSH hosts (#60407: `serverOwnerMachine.ts`).
  - Upstream's GitHub and Forgejo live change feeds stay out of the pull request watch:
    `PullRequestService.ts` polls checks for GitLab.
- From the 6620d0316d sync (reverted whole in upstream's context, except where a carried part is
  named):
  - Tiered telemetry and client error reports (#56412, #63468: `DefectReporter.ts`,
    `RenderErrorBoundary.tsx`, `ProviderEventIngestor.ts`, `RunExecutionService.ts`,
    `serverRuntimeStartup.ts`, `Sqlite.ts`, `CodexProvider.ts`, `ws.ts`, the settings page, and
    contracts `server.ts`, `settings.ts`, and `rpc.ts`).
  - The MCP gateway's relay for Claude's command servers and its refresh in open threads (#59040,
    #62509: `ClaudeAdapter.ts`, `ClaudeAdapterSupport.ts`, `ProviderSessionManager.ts`,
    provider-core `mcpSession.ts`, shared `serverSettings.ts`), and the gateway leaving Labs (#64068;
    its removal of `simlockDeviceHostsEnabled` is taken). #62514's retry of a server that failed to connect is carried without its
    Claude in Chrome part, with `ClaudeCli.ts` sending `mcpServers` in `initialize`
    (`mcpServersDelivery`, `--await-initialize`), as the SDK does.
  - LAN and Tailscale listeners for linked devices (#62720, #64023, #62693), remote managed policy
    refresh (#62725), T3 Connect sign-in recovery (#56953: `useSystemComposerBanners.tsx`), agent
    feedback on resumed and compacted turns (#63605), and a failed provider sign-in's recovery
    (#62545: `ProviderAuthService.ts`).
  - Find in published visuals (#55354: `HtmlRender.ts`, `ThreadFind.ts`, `threadFindHighlights.ts`,
    `TimelineAssistantRows.tsx`), which reads text through the headless browser that is not carried.
  - The desktop app's **Copy file** (#63576: `useFileDownload.ts`, `fileContextMenu.ts`,
    `FileBrowserPanel.tsx`, `MarkdownFileLink.tsx`, `ChatMarkdown.tsx`, `MediaActions.tsx`,
    `WorkflowsPage.tsx`, client-runtime `mediaActions.ts`), its preview DevTools (#63981:
    `closeRightPanel.ts`), and its macOS notification workaround (#63629, #63198:
    `ThreadNotificationCoordinator.tsx`).
  - macOS process environments through `ffi-rs` (#63250: `PortScanner.ts`, `agentScope.ts`): agents
    run in Linux workspaces.
  - The shell probe beside module loading (#63185: `serverStartup.ts`, `server.ts`): the helper
    reads no login shell at startup.
  - The 2 GB hint for direct connections (#62495: `composerAttachmentFiles.ts`,
    `useComposerAttachmentIntake.ts`, client-runtime `state/attachments.ts`): every upload goes
    through the gateway.
  - GitHub's checks shared with a running detail read (#62534: `PullRequestService.ts`) and a CLI's
    database connection (#61921: `Sqlite.ts`).
  - The linked-thread half of opening a message's or task's source thread (#62957:
    `useThreadLifecycle.tsx`, `ThreadRelationshipsControl.tsx`, `ScheduledTasksSettings.tsx`): a
    thread in a workspace this browser is not connected to stays closed.
  - `FilePreviewDialog.tsx` (#63563) has no local editors or open-in keybinding.
  - Upstream's per-package Vite+ test tasks (#63523, #63599, #63812); each package keeps its `test`
    script.
- From the 7278b14c95 sync:
  - Direct Effect and contracts imports (#64050, #64051) include the gateway and helper. The
    contracts package exposes `coderGateway` through its types condition alone. `ImageAnnotationOverlay.tsx`
    and `annotationStroke.ts` read geometry from `preview.ts` without desktop IPC.
  - Project MCP edits (#64122, #64285) use `projectMcpServerEdits` in `coderEnvironment.ts`.
    `ToolsSettingsPanel.tsx` keeps workspace icons off project rows and edits the selected project
    through `mcpServerForm.ts`. The argument rows in `McpServerDialog.tsx` are carried. The
    startup switch in contracts `agentTools.ts` and `settings.ts` goes with the excluded MCP
    relay (#64123, `CommandRelay.ts` and `StdioCatalog.ts`). `ClaudeAdapter.ts` releases its agent
    and stops descendant tracking on exit without draining any relay (#63972).
  - `AddProviderInstanceDialog.tsx` uses client-runtime's `newProvider.ts` for the workspace
    drivers; upstream's `newProvider.test.ts` stays out, as it drives the cut sign-in, ACP registry,
    and secret forms. `providerUpdate.ts` and its tests omit mobile. `serverSettings.ts` and its
    tests keep invalid provider entries across saves (#62067) without managed policy or a CLI report.
    `DatabaseStorageNotice.tsx` names the helper that restarts on Reclaim (#64302).
  - `CodexAdapter.ts` keeps the binary replacement notice (#64133) alongside file bridge tools.
    Provider ACP keeps Kilo Code's goal behavior. The Antigravity-only driver changes in #62805,
    sharing and access (#64131), and mobile-only screens stay out.
  - `pullRequestComposerTrigger.ts` recognizes GitLab merge request references. `VcsProcess.ts`
    suppresses update checks for every `glab` invocation (#64245), including `GitLabCliMediaFetch.ts`
    through the source control host. The desktop browser page's focus return (#64246) stays out. The
    merged page tests (#63894) use the same mock host as their fixture projects.
- From the f6e88cec57 sync:
  - Bitbucket Data Center, T3 Code Wrapped (server, web, and shared halves, and the `/wrapped`
    command in `composer-logic.ts`; `t3WordmarkPath.ts` and `logoPaths.ts` stay), the GitHub
    workflow Artifacts tab with its links
    (`pullRequestAnchor.ts`, `PullRequestSummaryTab.tsx`), and the client-runtime modules only the
    mobile app or a cut settings page reads.
  - Provider settings: upstream's redesign is carried without its environment variables section
    (`ProviderEnvironmentSection.tsx`), sign-in, or setup steps.
  - Sharing and access: `SettingsScopeSentence.tsx` has no sentence for the access page.
  - Read-aloud's "Read from here" in `AssistantSelectionMenu.tsx`.
  - Trimmed to what the web imports: client-runtime `providerModels.ts`, `providerAdvanced.ts`,
    `providerUpdateAll.ts`, and `reviewGuideTour.ts`, whose other halves serve the mobile pages.
  - Desktop fallbacks: `useNotificationMode.ts` offers no desktop app, `useFileDownload.ts` reads
    the file URL itself (upstream's `useFileUrl` also serves **Copy file**) and always shows progress,
    and `markdownUrlTransform.ts` keeps no local editor links. `ui/open-popups.tsx` tells Android from
    the user agent, as `clientMetadata.ts` is not carried.
  - Binary project file transfer (`base64FileTransfer`, #65094), which only Add to another machine
    sends.
  - The ACP adapter's late end of a settled turn's tools (#64911), which only Antigravity turns on:
    `AcpRegistryAdapter.test.ts` drops its case.
- From the d162f3e2f8 sync:
  - Settings' list of shared guest threads (#66787: `SharedThreadsSettings.tsx`,
    `guestShare.list`, its result schema (contracts `guestShare.ts`) and capability, and `ProjectionStore.ts`'s query).
  - The browser dialog id of the cut browser tools (#66484: contracts `previewAutomation.ts`).
  - Parts of client-runtime only mobile calls: `reviewGuideTour.ts`'s `guideDiffFiles` (#65910) and
    `pullRequestMarkdown.ts`'s `expandGithubEmojiAliasesInMarkdown` (#65400).
  - The Shift state of popped-out windows (#66669: `shortcutModifierState.ts`), which only the cut
    editor picker reads.
  - Refused server updates (#66385: contracts `server.ts`, `ws.ts`, `serverConfigProjection.ts`,
    `useSystemComposerBanners.tsx`): the helper never updates itself.
  - Model fallback on a used-up plan stays out where #66374 skips hidden default models
    (`project/handlers.ts`, `WorkflowAgentThreads.ts`); shared `listedModels.ts` reads no managed
    policy or provider account switch.
  - The repair of managed npm agents (#66408: `AcpRegistrySupport.ts`, `probe.ts`,
    `terminal/Manager.ts`), as Kilo Code is the user's own command.
  - macOS's search for jobs an agent left running (#66613: `agentScope.ts`, shared
    `AgentScope.ts`), and commands kept after a model error, which only Antigravity reports
    (#65747: provider-acp `adapter.ts`).
  - Plain http links between machines on a LAN (#52416: `PeerLinks.ts`, `PeerMcpClient.ts`) and a
    move failure's separate text for the agent (#66078: `ThreadHandoff.ts`), as the gateway carries
    those calls.
  - Preview annotations in queued message edits (#65359: `queuedMessageEdit.ts`,
    `useQueuedRunEdit.ts`): a save keeps the records it finds. Terminal and review context is
    carried.
  - Desktop state: hidden windows (#66110: `documentActivity.ts`), the running app version (#66152:
    `AboutVersionTitle.tsx`), the title bar's context menu offset (#66789:
    `contextMenuFallback.ts`), window zoom in terminals (#66657: `terminal/ghostty/host.ts`), and
    local file paths in `useComposerAttachmentIntake.ts` (#67083, whose ordering is carried).
  - #64432 is carried without the desktop's update check and mobile's `providerUpdateFooter`.
  - The `ws` patch (#66156): the gateway turns compression off, and the helper has no WebSocket.
- From the baf86b3537 sync:
  - Managed ChatGPT connections and the offer to switch to the Codex CLI (#67562,
    `codexCliSwitch.ts`, `CodexCliSwitch.tsx`, `codexCliSwitchCopy.ts`, `useCodexCliNotice.tsx`),
    ChatGPT sharing (#61299), and T3 Connect's device removal (#66790).
  - Mobile background connections, longer ping timeouts and machine scheduling (#65488, #64536,
    #66858, `backgroundUse.ts`, and the session options and longer ping deadline in
    client-runtime `rpc/session.ts`), the mobile color picker (`colorPicker.ts`), mobile model
    favorites (#67261) and template rendering (`codexArtifactTemplatesMarkdown.ts`).
    `olderSettledThreads.ts` omits the mobile project thread count atom (#67987).
    `scheduledTaskDraftRebase.ts` keeps the common field and schedule merges without the mobile
    form (#67800). `processSignal.ts` belongs to diagnostics (#67727).
  - Desktop file reading in `clientSettingsFile.ts` (#67398). The browser uses the saved settings
    schema. `navigationHistory.ts` keeps browser navigation without desktop swipe controls.
    `hostImageUrl.ts` keeps only `AttachedImagesContext` for notebook images (#67053).
    `PullRequestGuideRunCoordinator.tsx` focuses the browser window without a desktop bridge.
    `settingsSearch.ts` indexes section headings only for controls this build shows (#67188).
  - GitHub CLI clone commands (#67682). Client-runtime `operations/projects.ts` accepts pasted
    Git clone commands. GitLab shorthand keeps its meaning. UTF-16 review expansion (#67678)
    in `GitVcsDriverCore.ts` retains `MAX_REVIEW_DIFF_FILE_BYTES` and the typed size error.
  - The Windows server's watcher (#67004, `WatchWorker.ts`, `WatchWorker.test.ts`,
    `watch.raw.cjs`, worker readiness in `watchDirectoryReplacements.ts`). The Linux helper
    uses the native watcher. Upstream test sharding
    (#67642) does not change the fork's `vite.coder.config.ts` or package test selection.
- From the 2962e95827 sync:
  - Tool failure and wait analytics (#68952, #68960) and the text generation, usage access
    (`usageAccessDenied`), and `t3` command's error message changes that serve cut surfaces
    (`UnsupportedMigrationHistoryError` has no class of its own).
  - T3 Connect session renewal (`ConnectRenewal.ts`, `AccountSignIn.ts`, the
    `connectSessionRenewal` capability), and sockets opened with a header or ticket, in
    client-runtime `connection/` and `rpc/session.ts`. Guest shares carry no `expiresAt`.
  - Desktop: native app icons, Windows notifications, agent-opened previews, the preview address
    bar's searches (`browserAddressEdit.ts`), the Mac modifier-pair helper, and the
    `INLINE_CODE_MAC_APP` links. `KeybindingsConfigWarning.tsx` has no button that opens
    `keybindings.json`. The voice half of `ComposerBannerStack.tsx`, `discardComposerDraft.ts`, and
    composer attachments (`attachStoredVoiceRecording.ts`) stays out.
  - macOS and Windows reads of another process's environment, and Windows' live `PATH`
    (`PortScanner.ts`, provider-core).
  - GitHub's stacks when a merge settles its thread (pull request toolkit `handlers.ts`,
    `settleThread`), and GitHub issue summaries (`coderEnvironment.ts` omits
    `gitHubIssueSummaries`).
  - `SharedAcpProcess.ts` (#68880): only Antigravity shares an agent between sessions, so
    `AcpSessionRuntime.ts`'s `spawnAcpAgent` always starts its own.
  - Client-runtime modules only upstream's mobile settings pages read. Trimmed to what the web
    imports: `settingsModels.ts`, `sourceControlWriting.ts`, `settingsSaveQueue.ts`,
    `environmentIdentity.ts`, `themeEditor.ts`, and `state/threadSelection.ts`. `knip.jsonc` excuses the
    exports only mobile reads in `hexColor`, `pullRequestEditing`, `queuedRunEdit`,
    `scopedSettings`, `state/threadTagFilter`, and `worktreeCleanupSettings`.
  - `scripts/vite.config.ts` (upstream's cached script tests) and the web build's `MIMALLOC_*`
    prefix, which Windows' shell cannot run.
  - User guide: upstream's rewrite (#69380) merges the activity log, diffs, keyboard focus,
    open-source licenses, portable handoffs, and question attachments pages into others, as the
    fork does. `thread-migration.md` stays the fork's own page, since upstream moved it into the
    uncarried `updating.md`.
- From the 7a598f56cb sync:
  - Relay phone alerts: the alert hold (#70434: `PhoneAlertHoldSetting.tsx`, `phoneAlertHold.ts`,
    the `phoneAlertHold` capability) and `threadAlertKinds.ts`'s `liveActivityEnvironmentId`.
  - Mobile's launch and list work in client-runtime: `homeShellRow.ts`, `launchQuiet.ts`,
    `runEach.ts`, `groupedUpdates.ts`, `headerAddressStore.ts`, and placeholder rows.
  - The server's own WebSocket: `rpcFrameSocket.ts` and the compression queue (#69969, #70370). The
    gateway bridges stdio without compression.
  - Release and commit links from the version (`appCommit.ts`, #70380, #63733): the fork's version
    is not an upstream release.
  - The guest page's preload switch in `router.ts`, its expiry notice after a restart, and live
    dictation in `draftHasUnsentWork.ts`.
  - SSH connection errors from Electron (`ipcError.ts`, #69509), managed Codex releases
    (`managedRelease.ts`), and a saved connection's replacement (#61061) in `connection/`.
- Shared helpers only cut surfaces used: client-runtime `providerInstanceDisplay.ts` drops
  `createProviderInstanceBadgeResolver`, `composerModelMentions.ts` drops
  `composerModelMentionSources` and `modelMentionLinkPattern`, `secretRequest.ts` drops
  `secretRequestReasonLinks` (each with its test cases), and shared `hostClassification.ts` drops
  `isMachineLocalUrlHost`; `shared/t3ProjectFile.ts` drops
  `buildT3ProjectFileJsonSchema`, shared `AgentScope.ts` drops `agentScopeLauncherScript`, shared
  `shell.ts` drops the desktop's `applyShellEnvironment` (#28556), and
  `PullRequestsPage.tsx` and `issue/IssuesPage.tsx` drop their preview-session placeholders.

## Distribution

`npm start` builds the web client and a Linux x86-64 helper bundle from the checked-out source and
lockfile, including the locked native runtime packages needed by terminals and workspace search,
then starts the local gateway and opens its loopback URL in the default browser. Connecting never installs from npm or
downloads an application update. The first connection may download the pinned Node.js package
through Nix if it is not already in the workspace's Nix store. The gateway hashes the locally
built helper bundle (SHA-256 over its relative paths and contents) once per session and passes the
hash to the helper launch, which compares it with the `.t3-bundle-sha256` file in the installed
helper directory. When they differ, the launch prints `T3_CODER_HELPER_INSTALL_REQUIRED` and exits
before starting the helper; the gateway then replaces the remote helper directory with the local
bundle over `coder ssh` stdin, verifies and records the hash, and launches again. A workspace whose helper
is current therefore connects with one `coder ssh` session and no transfer. Connection diagnostics
show the preflight, any installation, and helper negotiation as separate phases.

### Workspace retention

The helper runs upstream's opt-in storage cleanup policies. Worktree cleanup holds the same
workspace lease as provider startup and terminal open, rechecks sessions and Git state,
and preserves branches and thread history. Artifact retention maps upstream's browser-artifact
store to the legacy `screenshotArtifactsDir`; it never visits `attachmentsDir` or current image
source paths. Artifact, worktree, and rotated-log policies are disabled by default; every hourly
sweep also prunes deleted threads' checkpoint refs, as upstream's does (#24140).
Upstream's **Delete now** action and latest cleanup report travel over the helper's
`server.runStorageCleanup` and `server.getStorageCleanupReport` RPCs; the report keeps only the
latest sweep in helper memory. Each of these is marked `Coder:`:

- `coderServer.ts` builds `StorageCleanup.layer` after `CoderRuntimeStartup` completes, where upstream
  parks its sweeps until server activation.
- The report calls artifact rows "saved image artifacts".
