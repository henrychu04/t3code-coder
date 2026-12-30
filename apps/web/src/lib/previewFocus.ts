export const FILE_PREVIEW_DIALOG_ID = "file-preview-dialog";
export const COMPOSER_FILE_PREVIEW_DIALOG_ID = "composer-file-preview-dialog";

/** `doc` is the window to ask about: each thread pop-out has its own focus. */
export function isPreviewFocused(doc: Document = document): boolean {
  // File dialogs are modal: keys pressed in a menu over them are not for the chat behind them either.
  // Looked up by id because this runs on key presses, where a selector would walk the whole thread.
  // Coder: no browser surface or desktop webview.
  return (
    doc.getElementById(FILE_PREVIEW_DIALOG_ID) !== null ||
    doc.getElementById(COMPOSER_FILE_PREVIEW_DIALOG_ID) !== null
  );
}
