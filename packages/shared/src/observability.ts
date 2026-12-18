// Coder: only #43209's routine-span markers, which carried server services pass to their spans, and
// the error tags that carried log lines name. The local trace file that samples the spans, and every
// other trace export, is cut.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as References from "effect/References";

import { ROUTINE_ATTRIBUTE } from "./routineSpan.ts";

export { routineSpan } from "./routineSpan.ts";

/** Runs real work that a routine context (such as the workflow engine) calls without the routine marker. */
export const withoutRoutineSpans = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.updateService(effect, References.TracerSpanAnnotations, (annotations) => {
    const { [ROUTINE_ATTRIBUTE]: _, ...rest } = annotations;
    return rest;
  });

function isStructuralTag(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z][A-Za-z0-9._:/-]*$/.test(value)
  );
}

export function errorTag(error: unknown): string {
  try {
    if (typeof error === "object" && error !== null && "_tag" in error) {
      return isStructuralTag(error._tag) ? error._tag : "TaggedError";
    }
    if (error instanceof Error) {
      return isStructuralTag(error.name) ? error.name : "Error";
    }
  } catch {
    return "UnknownError";
  }
  return typeof error;
}

export function causeErrorTag(cause: Cause.Cause<unknown>): string {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    return errorTag(failure.value);
  }
  return cause.reasons[0]?._tag ?? "Empty";
}
