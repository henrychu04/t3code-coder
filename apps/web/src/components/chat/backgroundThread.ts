import { createContext } from "react";

/**
 * True for a thread kept mounted under Settings or Usage, or shown as a side chat in its
 * parent's panel; its global shortcuts and listeners stand down.
 */
export const BackgroundThreadContext = createContext(false);

// Coder: no `HiddenThreadContext`; it kept dictation recording in a hidden thread (#35761, voice is cut).
