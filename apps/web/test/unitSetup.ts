// Coder: the fork's unit tests render components (`renderToStaticMarkup`, react-test-renderer)
// that call GT's hooks since #37893. gt-react's node build has no SPA setup to initialize, so its
// hooks and components render the English source here; everything else stays gt-react's own.
import type { ReactNode } from "react";
import { vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gt-react")>();
  const english = (message: unknown, variables: Record<string, unknown> = {}) => {
    if (typeof message !== "string") return message;
    const decoded = actual.decodeOptions(message);
    const encoded = typeof decoded?.$_source === "string";
    const source = encoded ? (decoded.$_source as string) : message;
    return actual.gtFallback(source, { ...(encoded ? decoded : variables), $locale: "en" });
  };
  const passthrough = ({ children }: { readonly children?: ReactNode }) => children;
  return {
    ...actual,
    useGT: () => english,
    useMessages: () => english,
    useLocale: () => "en",
    T: passthrough,
    Var: passthrough,
    Branch: ({
      branch,
      children,
      ...branches
    }: {
      readonly branch: string;
      readonly children?: ReactNode;
    } & Record<string, ReactNode>) => branches[branch] ?? children,
  };
});
