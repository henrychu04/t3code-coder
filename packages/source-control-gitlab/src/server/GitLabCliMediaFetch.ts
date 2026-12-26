import * as HostProcess from "@t3tools/shared/HostProcess";
import type { SourceControlMediaRequest } from "@t3tools/source-control-core/server/driver";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { parseGitLabUpload } from "../shared/gitLabMedia.ts";

import * as GitLabCli from "./GitLabCli.ts";
import * as GitLabMediaFetch from "./gitLabMediaFetch.ts";

/** `glab api` hands over a whole upload at once, so this bounds the workspace's memory per file. */
const GITLAB_MEDIA_MAX_BYTES = 64 * 1024 * 1024;
const GITLAB_MEDIA_TIMEOUT_MS = 60_000;
/** GitLab refuses a login that cannot see the upload, or redirects it to an HTML sign-in page. */
const isRefused = ({ status, headers }: HttpClientResponse.HttpClientResponse) =>
  status === 401 ||
  status === 403 ||
  status === 404 ||
  (status === 200 && headers["content-type"]?.startsWith("text/html") === true);
// An MR with many screenshots would otherwise start a `glab` for each at once.
const GITLAB_MEDIA_CONCURRENCY = { key: "GitLabCliMediaFetch", limit: 4 } as const;

/**
 * Coder: upstream's streaming fetch, then `glab api` where that cannot read the upload: a login held
 * only in an environment token, a stored login GitLab refuses, a separate API host, or a GitLab behind
 * a private CA or proxy that `glab` trusts and Node's fetch does not. `glab` runs in the repository the media was minted for and
 * without `--hostname`, so its credential goes only to the host it already uses there. Where both
 * fail, null sends the browser to the upload's own URL.
 */
export const make = Effect.gen(function* () {
  const { process } = yield* SourceControlHost.SourceControlHost;
  const gitlab = yield* GitLabCli.GitLabCli;
  const environment = yield* HostProcess.Environment;
  const fetchMedia = yield* GitLabMediaFetch.make;

  const fetchWithCli = Effect.fnUntraced(function* (request: SourceControlMediaRequest) {
    const upload = parseGitLabUpload(new URL(request.url));
    if (upload === null) return null;
    const respond = (status: number, body: Uint8Array<ArrayBuffer> | null = null) =>
      HttpClientResponse.fromWeb(
        HttpClientRequest.get(request.url),
        new Response(body, {
          status,
          headers: body === null ? {} : { "content-length": String(body.byteLength) },
        }),
      );
    const withholdToken =
      GitLabCli.hasEnvironmentToken(environment) &&
      (yield* gitlab.checkoutHasOtherHost(request.cwd));
    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;
    const output = yield* process
      .run({
        operation: "GitLabCliMediaFetch.fetchMedia",
        command: "glab",
        args: [
          "api",
          `projects/${encodeURIComponent(upload.project)}/uploads/${upload.secret}/${upload.fileSegment}`,
        ],
        cwd: request.cwd,
        env: withholdToken ? GitLabCli.WITHOUT_ENVIRONMENT_TOKEN : {},
        timeoutMs: GITLAB_MEDIA_TIMEOUT_MS,
        maxOutputBytes: GITLAB_MEDIA_MAX_BYTES,
        concurrency: GITLAB_MEDIA_CONCURRENCY,
        // Chunks keep coming past the limit, and a truncated upload is refused.
        onStdoutChunk: (chunk) => {
          receivedBytes += chunk.byteLength;
          if (receivedBytes <= GITLAB_MEDIA_MAX_BYTES) chunks.push(chunk);
        },
      })
      .pipe(
        Effect.tapError((cause) => Effect.logWarning("Failed to fetch GitLab media.", { cause })),
        Effect.option,
      );
    if (output._tag === "None") return null;
    return output.value.stdoutTruncated ? respond(413) : respond(200, Buffer.concat(chunks));
  });

  return Effect.fn("GitLabCliMediaFetch.fetchMedia")(function* (
    request: SourceControlMediaRequest,
  ) {
    const response = yield* fetchMedia(request).pipe(Effect.orElseSucceed(() => null));
    if (response !== null && !isRefused(response)) return response;
    return yield* fetchWithCli(request);
  });
});
