export interface EditorPosition {
  line: number;
  ch: number;
}

export interface EditorLike {
  getCursor(mode: "from" | "to"): EditorPosition;
  replaceRange(text: string, from: EditorPosition, to: EditorPosition): void;
  getValue(): string;
  /**
   * A live read of which document this editor is displaying *right now*. An
   * Obsidian editor belongs to the leaf (tab), not to the document, so the same
   * editor instance survives a note switch with a different file inside it;
   * comparing this value across the upload is the only way to tell those apart.
   * Returns undefined when the view has no identifiable document.
   */
  getDocumentId(): string | undefined;
}

export interface RecoverySink {
  writeClipboard(text: string): Promise<void>;
  showCopyModal(text: string): void;
}

export interface InsertionTarget {
  editor: EditorLike;
  from: EditorPosition;
  to: EditorPosition;
  /** The document the editor was displaying at capture time, if identifiable. */
  documentId: string | undefined;
}

export type InsertionRoute = "inserted" | "clipboard" | "modal";

/**
 * Freezes the current selection before the (slow) transcription upload begins.
 * The endpoints are copied so that later cursor movement in the live editor
 * cannot mutate the target we insert into once the transcription returns. The
 * displayed document is recorded alongside them, because the editor reference
 * alone does not identify a document: the same editor can be showing a
 * different note by the time the transcription comes back.
 */
export function captureInsertionTarget(editor: EditorLike | undefined): InsertionTarget {
  if (!editor) {
    throw new Error("No active Markdown editor.");
  }

  return {
    editor,
    from: { ...editor.getCursor("from") },
    to: { ...editor.getCursor("to") },
    documentId: editor.getDocumentId(),
  };
}

/**
 * Inserts transcribed text into the captured target. If insertion is no longer
 * possible (the editor closed, moved, or the range is stale), the text is never
 * dropped: it is recovered through the clipboard, and if that also fails, through
 * a copyable modal the user can read from directly.
 */
export async function insertOrRecover(
  target: InsertionTarget,
  text: string,
  recovery: RecoverySink,
): Promise<InsertionRoute> {
  try {
    // Touching the editor first surfaces a disposed/closed editor as a thrown
    // error here, before we attempt to replace a range that may no longer exist.
    target.editor.getValue();

    // A live editor is not enough: switching notes in the same tab leaves this
    // editor valid but pointed at another document, where replaceRange would
    // happily corrupt the wrong file with the captured coordinates. Insert only
    // while the captured document is still the one on screen. An unknown
    // identity on either side is treated as a mismatch: recovering text the
    // user can paste is always cheaper than editing the wrong note.
    const documentId = target.editor.getDocumentId();
    if (documentId !== undefined && documentId === target.documentId) {
      target.editor.replaceRange(text, target.from, target.to);
      return "inserted";
    }
  } catch {
    // Fall through to clipboard recovery below.
  }

  try {
    await recovery.writeClipboard(text);
    return "clipboard";
  } catch {
    // Fall through to the modal below.
  }

  recovery.showCopyModal(text);
  return "modal";
}
