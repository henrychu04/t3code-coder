import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ChatAttachment,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "./chatAttachment.ts";

const decodeAttachment = Schema.decodeUnknownEffect(ChatAttachment);
const encodeAttachment = Schema.encodeEffect(ChatAttachment);

it.effect("tolerates attachment types from newer builds", () =>
  Effect.gen(function* () {
    const attachment = yield* decodeAttachment({
      type: "somethingnew",
      id: "thread-1-00000000-0000-4000-8000-000000000003-glb",
      name: "scene.glb",
      mimeType: "model/gltf-binary",
      sizeBytes: 12,
    });
    assert.strictEqual(attachment.type, "somethingnew");
  }),
);

it.effect("writes a file past the usual cap in a form older readers accept", () =>
  Effect.gen(function* () {
    const sizeBytes = 300 * 1024 * 1024;
    const file = {
      type: "file" as const,
      id: "thread-1-00000000-0000-4000-8000-000000000004-mp4",
      name: "recording.mp4",
      mimeType: "video/mp4",
      sizeBytes,
    };
    const wire = yield* encodeAttachment(file);
    // Older readers reject the whole thread when `sizeBytes` is past the cap they know.
    assert.deepStrictEqual(wire, {
      ...file,
      sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      fullSizeBytes: sizeBytes,
    });
    assert.deepStrictEqual(yield* decodeAttachment(wire), file);
  }),
);

it("Coder: rejects GIF composer images", () => {
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("image/gif"), false);
});

it("Coder: decodes earlier pasted images as legacy image attachments", () => {
  const decode = Schema.decodeUnknownSync(ChatAttachment);
  const id = "11111111-1111-4111-8111-111111111111.png";
  assert.deepEqual(decode({ type: "image", id }), {
    type: "image",
    id: "legacy-11111111-1111-4111-8111-111111111111-png",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 0,
  });
  assert.deepEqual(decode({ type: "image", id, name: "checkout.png" }).name, "checkout.png");
  assert.throws(() => decode({ type: "image", id: "../checkout.png", name: "checkout.png" }));
  assert.throws(() => decode({ type: "image", id, name: "x".repeat(256) }));
  const current = {
    type: "image",
    id: "pending-11111111-1111-4111-8111-111111111111-png",
    name: "checkout.png",
    mimeType: "image/png",
    sizeBytes: 12,
  };
  assert.deepEqual(decode(current), current);
});
