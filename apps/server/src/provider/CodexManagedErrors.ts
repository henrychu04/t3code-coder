// Coder: ChatGPT sharing (managed Codex) is not carried, so of upstream's table only Codex's own
// encrypted-history rejection (#36643) is classified, for CodexAdapter's failure rewrite and
// ProviderTurnStartService's recovery; `usageLimit` is always false.
const failures = {
  invalid_encrypted_content: {
    message:
      "Codex could not verify this session's encrypted conversation history. Send another message to continue in a fresh session with the visible conversation history.",
  },
};

function unwrapError(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return value;
    }
  }
  return typeof value === "object" && value !== null && "error" in value ? value.error : value;
}

function isManagedCode(value: unknown): value is keyof typeof failures {
  return typeof value === "string" && Object.hasOwn(failures, value);
}

function sharingCode(value: unknown) {
  const error = unwrapError(value);
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : error;
  return isManagedCode(code) ? code : undefined;
}

/** Codex keeps a rejected audio input in its native thread, so every later turn there fails too. */
export function isCodexRejectedAudioInput(failure: { code: string | null; message: string }) {
  return (
    (failure.code === "badRequest" && failure.message.includes("The audio input is too long")) ||
    // Codex reports an oversized audio data URL with code "other".
    failure.message.includes(".audio_url': string too long") ||
    // Codex can list audio support for a model whose backend rejects it.
    failure.message.includes("Audio input is not supported by this model")
  );
}

export function classifyCodexManagedError(value: unknown) {
  const error = unwrapError(value);
  const messages =
    typeof error === "string"
      ? [error]
      : typeof error === "object" && error !== null
        ? [
            "message" in error ? error.message : null,
            "additionalDetails" in error ? error.additionalDetails : null,
          ].filter((message): message is string => typeof message === "string")
        : [];
  const code = sharingCode(error) ?? messages.map(sharingCode).find((code) => code !== undefined);
  if (code === undefined) return undefined;
  return { ...failures[code], code, usageLimit: false };
}
