import { describe, expect, it } from "vite-plus/test";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { resolveThreadDetailsCardLayout } from "./threadDetailsCardLayout";

// Coder: there is no floating preview, so these are upstream's cases without one.
describe("html preview lane", () => {
  const wide = (
    width: number,
    options: Partial<Parameters<typeof resolveChatCanvasLayout>[0]> = {},
    maxHtmlPreviewWidth = 1152,
  ) =>
    resolveChatCanvasLayout({
      container: { width, height: 900 },
      preview: null,
      maxChatWidth: 736,
      maxHtmlPreviewWidth,
      composerHeight: 180,
      ...options,
    });
  it("matches the chat column unless the setting allows more", () => {
    const result = wide(1600, {}, 736);
    expect(result.htmlPreview).toEqual({ left: result.chat.left, width: result.chat.width });
  });
  it("widens around a chat column that stays where it was", () => {
    const result = wide(1600);
    expect(result.chat).toEqual(wide(1600, {}, 736).chat);
    expect(result.htmlPreview).toEqual({ left: 224, width: 1152 });
    expect(wide(1200).htmlPreview).toEqual({ left: 48, width: 1104 });
    expect(wide(1600, {}, 1600).htmlPreview).toEqual({ left: 48, width: 1504 });
  });
  it("is never narrower than the chat column", () => {
    const result = wide(1600, { maxChatWidth: 1600 }, 1152);
    expect(result.htmlPreview).toEqual({ left: result.chat.left, width: result.chat.width });
  });
  it("stops short of the details card", () => {
    const detailsCard = { left: 1308, right: 1588, bottom: 400 };
    const result = wide(1600, { detailsCard });
    expect(result.chat).toEqual(wide(1600, { detailsCard }, 736).chat);
    expect(result.htmlPreview).toEqual({ left: 124, width: 1152 });
    expect(wide(1600, { detailsCard }, 1600).htmlPreview).toEqual({ left: 48, width: 1228 });
  });
});

describe("workspace card beside chat", () => {
  const withCard = (width: number, maxChatWidth = 736) =>
    resolveChatCanvasLayout({
      container: { width, height: 900 },
      maxChatWidth,
      composerHeight: 180,
      detailsCard: { left: width - 292, right: width - 12, bottom: 400 },
    });
  it("keeps chat centered while the card fits beside it", () => {
    expect(withCard(1500).chat).toEqual({ left: 382, width: 736, insetStart: 0, insetEnd: 0 });
  });
  it("narrows chat only after it reaches the left padding", () => {
    expect(withCard(1108).chat).toMatchObject({ left: 48, width: 736 });
    expect(withCard(1028).chat).toEqual({ left: 48, width: 656, insetStart: 0, insetEnd: 276 });
    expect(withCard(1012).chat).toMatchObject({ left: 48, width: 640 });
  });
  it("reserves the marker gutter across widths where the details card fits", () => {
    for (let width = 1012; width <= 1440; width++) {
      const container = { width, height: 900 };
      const card = resolveThreadDetailsCardLayout({
        container,
        width: 280,
        lane: { padding: 48, minChatWidth: 640 },
        frame: null,
      })!;
      const chat = withCard(width).chat;
      expect(chat.left).toBeGreaterThanOrEqual(48);
      expect(chat.width).toBeGreaterThanOrEqual(640);
      expect(card.x - chat.left - chat.width).toBeGreaterThanOrEqual(32);
    }
  });
  it("moves the chat left only as far as a details card it would crowd requires", () => {
    const { chat } = resolveChatCanvasLayout({
      container: { width: 1344, height: 988 },
      maxChatWidth: 736,
      detailsCard: { left: 1052, right: 1332, bottom: 339 },
      preview: null,
    });
    expect(chat).toMatchObject({ left: 1052 - 32 - 736, width: 736 });
  });
  it("keeps the chat canvas-centered when it clears the details card", () => {
    const result = resolveChatCanvasLayout({
      container: { width: 2200, height: 988 },
      maxChatWidth: 736,
      detailsCard: { left: 1876, right: 2188, bottom: 339 },
      preview: null,
    });
    expect(result.chat.left).toBe((2200 - 736) / 2);
  });
  it("moves the chat smoothly as a window with a details card grows", () => {
    const leftAt = (width: number) =>
      resolveChatCanvasLayout({
        container: { width, height: 988 },
        maxChatWidth: 736,
        detailsCard: { left: width - 292, right: width - 12, bottom: 339 },
        preview: null,
      }).chat.left;
    for (let width = 1300; width < 1800; width += 1) {
      expect(Math.abs(leftAt(width + 1) - leftAt(width))).toBeLessThanOrEqual(1);
    }
  });

  it("stays out of a panel animation that ends or starts too narrow for it", () => {
    const place = (width: number, narrowestWidth: number) =>
      resolveThreadDetailsCardLayout({
        container: { width, height: 900 },
        narrowestWidth,
        width: 280,
        lane: { padding: 48, minChatWidth: 640 },
        frame: null,
      });
    expect(place(1344, 1344)).toMatchObject({ x: 1052 });
    expect(place(1344, 804)).toBeNull();
    expect(place(1344, 1124)).toMatchObject({ x: 1052 });
    // A window resize mid-animation leaves the sampled ends wider than the canvas.
    expect(place(900, 1344)).toBeNull();
  });
});
