import * as Schema from "effect/Schema";

/**
 * Coder: one asset response or upload request body chunk between the gateway and the helper.
 * 1 MiB of bytes is about 1.4 MiB of base64, well under the gateway's RPC frame limit.
 */
export const CODER_ASSET_BODY_CHUNK_BYTES = 1024 * 1024;

/** Coder: one RPC frame between browser, gateway and helper; bounds per-message buffering at each hop. */
export const CODER_RPC_FRAME_MAX_BYTES = 8 * 1024 * 1024;

/** Coder: the longest forwarded Origin; a real one is a scheme, host, and port. */
export const CODER_ASSET_ORIGIN_MAX_LENGTH = 2048;

/** Coder: the longest forwarded Sec-Fetch-Mode or Sec-Fetch-Dest; standard values are short tokens. */
export const CODER_ASSET_SEC_FETCH_MAX_LENGTH = 64;

/**
 * Coder: the longest forwarded If-None-Match; the asset route's weak ETags are short, and a longer
 * one is dropped, which only costs a full response.
 */
export const CODER_ASSET_IF_NONE_MATCH_MAX_LENGTH = 256;

/**
 * Coder: an upstream asset (`/api/assets/*`, `GET`/`HEAD`) or attachment upload
 * (`/api/attachments/upload/*`, `POST`) request the gateway forwards to the helper. An upload's
 * body follows over `coder.writeRequestBody` under `bodyId`.
 */
export const CoderServeAssetInput = Schema.Struct({
  method: Schema.Literals(["GET", "HEAD", "POST"]),
  /**
   * The request path, starting with upstream's `/api/assets/` or `/api/attachments/upload/`; an
   * asset path keeps its query (upstream's HTML render fullscreen flag, #49356).
   */
  path: Schema.String.check(Schema.isMaxLength(8192)),
  range: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  ifRange: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  // Lets upstream's asset route answer 304 for an unchanged file (#48474).
  ifNoneMatch: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(CODER_ASSET_IF_NONE_MATCH_MAX_LENGTH)),
  ),
  contentType: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  contentLength: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  bodyId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  // Upstream's asset route reads these to tell a frame navigation from a readable fetch (#49267).
  origin: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(CODER_ASSET_ORIGIN_MAX_LENGTH)),
  ),
  secFetchMode: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(CODER_ASSET_SEC_FETCH_MAX_LENGTH)),
  ),
  secFetchDest: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(CODER_ASSET_SEC_FETCH_MAX_LENGTH)),
  ),
});
export type CoderServeAssetInput = typeof CoderServeAssetInput.Type;

export const CoderServeAssetPart = Schema.Union([
  Schema.TaggedStruct("head", {
    status: Schema.Int,
    headers: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.TaggedStruct("body", {
    dataBase64: Schema.String,
  }),
]);
export type CoderServeAssetPart = typeof CoderServeAssetPart.Type;

/** Coder: the next chunk of a forwarded request's body; `done` ends it. */
export const CoderWriteRequestBodyInput = Schema.Struct({
  bodyId: Schema.String.check(Schema.isMaxLength(128)),
  dataBase64: Schema.String,
  done: Schema.Boolean,
});
export type CoderWriteRequestBodyInput = typeof CoderWriteRequestBodyInput.Type;

export class CoderRequestBodyError extends Schema.TaggedError<CoderRequestBodyError>()(
  "CoderRequestBodyError",
  { message: Schema.String },
) {}
