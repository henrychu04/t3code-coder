// Coder: only #43209's routine-span markers, which carried server services pass to their spans.
// The local trace file that samples them, and every other trace export, is cut.
import * as Effect from "effect/Effect";
import * as References from "effect/References";

const ROUTINE_ATTRIBUTE = "t3.trace.routine";
/** Marks high-volume bookkeeping spans the local trace file may sample. SQLite spans count without it. */
export const routineSpan = { [ROUTINE_ATTRIBUTE]: true } as const;

/** Runs real work that a routine context (such as the workflow engine) calls without the routine marker. */
export const withoutRoutineSpans = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.updateService(effect, References.TracerSpanAnnotations, (annotations) => {
    const { [ROUTINE_ATTRIBUTE]: _, ...rest } = annotations;
    return rest;
  });
