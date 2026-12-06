// Coder: the fork's unit tests render components (`renderToStaticMarkup`, react-test-renderer)
// that call GT's hooks since #37893. gt-react's node build has no SPA setup to initialize, so its
// hooks and components render the English source here; everything else stays gt-react's own.
import type { ReactNode } from "react";
import { vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gt-react")>();
  const english = actual.mFallback;
  const isTemplate = (value: unknown): value is TemplateStringsArray =>
    Array.isArray(value) && "raw" in value;
  // `gt` is a tag, or takes options and returns one, as gt-react's GT does.
  const gt = (first: unknown, ...holes: unknown[]): unknown => {
    const tag = actual.msg as unknown as (...args: unknown[]) => unknown;
    if (isTemplate(first)) return english(tag(first, ...holes) as Parameters<typeof english>[0]);
    const tagged = tag(first) as (...args: unknown[]) => unknown;
    return (strings: TemplateStringsArray, ...nested: unknown[]) =>
      english(tagged(strings, ...nested) as Parameters<typeof english>[0]);
  };
  const passthrough = ({ children }: { readonly children?: ReactNode }) => children;
  return {
    ...actual,
    useGT: () => gt,
    useMessages: () => english,
    useLocale: () => "en",
    T: passthrough,
    Var: passthrough,
  };
});
