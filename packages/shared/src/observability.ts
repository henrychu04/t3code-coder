// Coder: only #43209's routine-span markers, which carried server services pass to their spans.
// The local trace file that samples them, and every other trace export, is cut.
import * as Effect from "effect/Effect";
import * as References from "effect/References";

import { ROUTINE_ATTRIBUTE } from "./routineSpan.ts";

export { routineSpan } from "./routineSpan.ts";

/** Runs real work that a routine context (such as the workflow engine) calls without the routine marker. */
export const withoutRoutineSpans = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.updateService(effect, References.TracerSpanAnnotations, (annotations) => {
    const { [ROUTINE_ATTRIBUTE]: _, ...rest } = annotations;
    return rest;
  });
