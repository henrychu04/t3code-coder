// Coder: there is no floating browser or device preview, so the chat lane never yields to a
// player. The shapes below keep upstream's canvas API; a reported preview is ignored.
interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

interface HorizontalSpan {
  readonly left: number;
  readonly right: number;
}

export interface ChatCanvasFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type ChatCanvasDetailsCardObstacle = (HorizontalSpan & { readonly bottom: number }) | null;

export interface ChatCanvasPreview {
  readonly key: string;
  readonly width: number | null;
  readonly position: { readonly x: number; readonly y: number } | null;
  readonly source: CanvasSize;
  readonly lastInteraction?: "drag" | "resize" | null;
}

export const DETAILS_CARD_CLEARANCE = 32;

/** Pure geometry shared by the conversation, composer, and workspace card. */
export function resolveChatCanvasLayout({
  container,
  padding = 48,
  maxChatWidth = 768,
  maxHtmlPreviewWidth = maxChatWidth,
  detailsCard = null,
}: {
  container: CanvasSize;
  preview?: ChatCanvasPreview | null;
  padding?: number;
  maxChatWidth?: number;
  maxHtmlPreviewWidth?: number;
  minChatWidth?: number;
  composerHeight?: number;
  detailsCard?: ChatCanvasDetailsCardObstacle;
  findBar?: ChatCanvasDetailsCardObstacle;
}) {
  const centeredWidth = Math.max(0, Math.min(maxChatWidth, container.width - padding * 2));
  const laneRight = detailsCard
    ? detailsCard.left - DETAILS_CARD_CLEARANCE
    : container.width - padding;
  const normalWidth = Math.max(0, Math.min(centeredWidth, laneRight - padding));
  const canvasCenterLeft = (container.width - normalWidth) / 2;
  const normalLeft = Math.max(padding, Math.min(canvasCenterLeft, laneRight - normalWidth));
  const chat = {
    left: normalLeft,
    width: normalWidth,
    insetStart: 0,
    insetEnd: Math.max(0, container.width - normalLeft * 2 - normalWidth),
  };
  // A wider HTML preview stays centered on the chat column while that fits, and clear of the
  // details card. Coder: no mini player, so the lane ends where the chat lane does.
  const htmlPreviewWidth = Math.min(maxHtmlPreviewWidth, laneRight - padding);
  const htmlPreview =
    htmlPreviewWidth > chat.width
      ? {
          left: Math.max(
            padding,
            Math.min(chat.left + (chat.width - htmlPreviewWidth) / 2, laneRight - htmlPreviewWidth),
          ),
          width: htmlPreviewWidth,
        }
      : { left: chat.left, width: chat.width };
  const frame: ChatCanvasFrame | null = null;
  return { chat, htmlPreview, frame, overlapsChat: false, overlapsDetailsCard: false };
}
