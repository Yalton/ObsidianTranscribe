import { describe, expect, it, vi } from "vitest";
import {
  captureInsertionTarget,
  insertOrRecover,
  type EditorLike,
  type EditorPosition,
  type RecoverySink,
} from "../src/editor";

/**
 * Models an Obsidian editor faithfully enough to express the real hazard: the
 * Editor belongs to the leaf (tab), not to the document, so switching notes in
 * the same tab keeps this very instance alive and swaps the document under it.
 * `showDocument` performs that swap without changing the editor's identity.
 */
type FakeEditor = EditorLike & {
  replaceRange: ReturnType<typeof vi.fn>;
  getValue: ReturnType<typeof vi.fn>;
  getDocumentId: ReturnType<typeof vi.fn>;
  cursors: { from: EditorPosition; to: EditorPosition };
  showDocument(documentId: string | undefined): void;
};

function fakeEditor(overrides: Partial<EditorLike> = {}): FakeEditor {
  const cursors = { from: { line: 2, ch: 4 }, to: { line: 2, ch: 9 } };
  const state = { documentId: "Notes/A.md" as string | undefined };
  const getCursor = vi.fn((mode: "from" | "to") => cursors[mode]);
  const replaceRange = vi.fn();
  const getValue = vi.fn(() => "document contents");
  const getDocumentId = vi.fn(() => state.documentId);

  return {
    getCursor,
    replaceRange,
    getValue,
    getDocumentId,
    cursors,
    showDocument(documentId: string | undefined) {
      state.documentId = documentId;
    },
    ...overrides,
  } as FakeEditor;
}

function fakeRecovery(overrides: Partial<RecoverySink> = {}): RecoverySink & {
  writeClipboard: ReturnType<typeof vi.fn>;
  showCopyModal: ReturnType<typeof vi.fn>;
} {
  return {
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    showCopyModal: vi.fn(),
    ...overrides,
  } as RecoverySink & {
    writeClipboard: ReturnType<typeof vi.fn>;
    showCopyModal: ReturnType<typeof vi.fn>;
  };
}

describe("captureInsertionTarget", () => {
  it("throws when there is no active Markdown editor", () => {
    expect(() => captureInsertionTarget(undefined)).toThrow("No active Markdown editor.");
  });

  it("captures copies of both selection endpoints, immune to later cursor mutation", () => {
    const editor = fakeEditor();

    const target = captureInsertionTarget(editor);

    expect(target.from).toEqual({ line: 2, ch: 4 });
    expect(target.to).toEqual({ line: 2, ch: 9 });

    // Mutate the objects the editor originally handed back (as a real cursor move would).
    editor.cursors.from.line = 99;
    editor.cursors.from.ch = 99;
    editor.cursors.to.line = 99;
    editor.cursors.to.ch = 99;

    expect(target.from).toEqual({ line: 2, ch: 4 });
    expect(target.to).toEqual({ line: 2, ch: 9 });
  });
});

describe("insertOrRecover", () => {
  it("replaces the captured range and reports success without touching recovery", async () => {
    const editor = fakeEditor();
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    const route = await insertOrRecover(target, "hello world", recovery);

    expect(route).toBe("inserted");
    expect(editor.replaceRange).toHaveBeenCalledExactlyOnceWith(
      "hello world",
      { line: 2, ch: 4 },
      { line: 2, ch: 9 },
    );
    expect(recovery.writeClipboard).not.toHaveBeenCalled();
    expect(recovery.showCopyModal).not.toHaveBeenCalled();
  });

  it("recovers through the clipboard when replaceRange throws", async () => {
    const editor = fakeEditor();
    editor.replaceRange.mockImplementation(() => {
      throw new Error("editor is gone");
    });
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("clipboard");
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
    expect(recovery.showCopyModal).not.toHaveBeenCalled();
  });

  it("recovers through the disposed-editor check when getValue throws", async () => {
    const editor = fakeEditor();
    editor.getValue.mockImplementation(() => {
      throw new Error("editor is disposed");
    });
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("clipboard");
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
  });

  it("falls back to the copyable modal with the complete text when clipboard writing also fails", async () => {
    const editor = fakeEditor();
    editor.replaceRange.mockImplementation(() => {
      throw new Error("editor is gone");
    });
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery({
      writeClipboard: vi.fn().mockRejectedValue(new Error("clipboard denied")),
    });

    const longText = "This is the full transcribed text that must never be lost.";
    const route = await insertOrRecover(target, longText, recovery);

    expect(route).toBe("modal");
    expect(recovery.showCopyModal).toHaveBeenCalledExactlyOnceWith(longText);
  });
});

describe("insertOrRecover when the captured editor was retargeted", () => {
  it("never writes into a different document and recovers through the clipboard", async () => {
    const editor = fakeEditor();
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    // The user switched notes while "Transcribing…" was showing. Obsidian keeps
    // the same leaf, view, and Editor instance and swaps the file into it, so
    // the editor is still perfectly usable — it is just aimed at note B now.
    editor.showDocument("Notes/B.md");

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("clipboard");
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
    expect(recovery.showCopyModal).not.toHaveBeenCalled();
  });

  it("falls back to the copyable modal when the clipboard also fails", async () => {
    const editor = fakeEditor();
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery({
      writeClipboard: vi.fn().mockRejectedValue(new Error("clipboard denied")),
    });

    editor.showDocument("Notes/B.md");

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("modal");
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(recovery.showCopyModal).toHaveBeenCalledExactlyOnceWith("transcribed text");
  });

  it("still inserts when the same document is still open in the captured editor", async () => {
    const editor = fakeEditor();
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    // Switching away and back leaves the captured document displayed again.
    editor.showDocument("Notes/B.md");
    editor.showDocument("Notes/A.md");

    const route = await insertOrRecover(target, "hello world", recovery);

    expect(route).toBe("inserted");
    expect(editor.replaceRange).toHaveBeenCalledExactlyOnceWith(
      "hello world",
      { line: 2, ch: 4 },
      { line: 2, ch: 9 },
    );
    expect(recovery.writeClipboard).not.toHaveBeenCalled();
    expect(recovery.showCopyModal).not.toHaveBeenCalled();
  });

  it("refuses insertion when the document identity is unknown at insertion time", async () => {
    const editor = fakeEditor();
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    // A fileless view: the editor is alive but cannot prove what it displays.
    editor.showDocument(undefined);

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("clipboard");
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
  });

  it("refuses insertion when the document identity was unknown at capture time", async () => {
    const editor = fakeEditor();
    editor.showDocument(undefined);
    const target = captureInsertionTarget(editor);
    const recovery = fakeRecovery();

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("clipboard");
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
  });

  it("recovers rather than crashing when reading the document identity throws", async () => {
    const editor = fakeEditor();
    const target = captureInsertionTarget(editor);
    editor.getDocumentId.mockImplementation(() => {
      throw new Error("view is detached");
    });
    const recovery = fakeRecovery();

    const route = await insertOrRecover(target, "transcribed text", recovery);

    expect(route).toBe("clipboard");
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
  });
});
