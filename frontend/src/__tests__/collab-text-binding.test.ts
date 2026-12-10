// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CollabTextBinding } from '../collab/collabTextBinding';

class FakeRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;

  constructor(
    startLineNumber: number,
    startColumn: number,
    endLineNumber: number,
    endColumn: number,
  ) {
    this.startLineNumber = startLineNumber;
    this.startColumn = startColumn;
    this.endLineNumber = endLineNumber;
    this.endColumn = endColumn;
  }
  getStartPosition() {
    return { lineNumber: this.startLineNumber, column: this.startColumn };
  }
  getEndPosition() {
    return { lineNumber: this.endLineNumber, column: this.endColumn };
  }
}

class FakeSelection extends FakeRange {
  direction: number;
  constructor(
    startLineNumber: number,
    startColumn: number,
    endLineNumber: number,
    endColumn: number,
    direction = 0,
  ) {
    super(startLineNumber, startColumn, endLineNumber, endColumn);
    this.direction = direction;
  }
  getDirection() {
    return this.direction;
  }
}

class FakeModel {
  private listeners = new Set<(event: { changes: unknown[] }) => void>();
  private value: string;
  constructor(value: string) {
    this.value = value;
  }
  getValue() {
    return this.value;
  }
  setValue(value: string) {
    this.value = value;
  }
  getOffsetAt(position: { column: number }) {
    return position.column - 1;
  }
  getPositionAt(offset: number) {
    return { lineNumber: 1, column: offset + 1 };
  }
  applyEdits(edits: Array<{ range: FakeRange; text: string; rangeLength?: number }>) {
    for (const edit of edits) {
      const offset = this.getOffsetAt(edit.range.getStartPosition());
      const length = edit.rangeLength ?? 0;
      this.value = `${this.value.slice(0, offset)}${edit.text}${this.value.slice(offset + length)}`;
      for (const listener of [...this.listeners]) {
        listener({
          changes: [{ rangeOffset: offset, rangeLength: length, text: edit.text }],
        });
      }
    }
  }
  onDidChangeContent(listener: (event: { changes: unknown[] }) => void) {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }
  onWillDispose() {
    return { dispose: () => undefined };
  }
}

function fakeMonaco() {
  return {
    Range: FakeRange,
    Selection: FakeSelection,
    KeyMod: { CtrlCmd: 1, Shift: 2 },
    KeyCode: { KeyZ: 3, KeyY: 4 },
  };
}

function fakeAwareness() {
  return {
    clientID: 2,
    getStates: () => new Map(),
    getLocalState: () => ({}),
    setLocalStateField: () => undefined,
    on: () => undefined,
    off: () => undefined,
  };
}

function fakeEditor(model: FakeModel) {
  return {
    getModel: () => model,
    getSelection: () => new FakeSelection(1, 1, 1, 1),
    setSelection: () => undefined,
    onDidChangeCursorSelection: () => ({ dispose: () => undefined }),
    deltaDecorations: () => [],
    addCommand: () => null,
    focus: () => undefined,
  };
}

describe('CollabTextBinding integration', () => {
  it('applies local and remote edits exactly once', () => {
    const doc = new Y.Doc();
    const ytext = doc.getText('t');
    ytext.insert(0, 'abc');
    const model = new FakeModel('abc');
    const editor = fakeEditor(model);
    const monaco = fakeMonaco();
    const awareness = fakeAwareness();
    const binding = new CollabTextBinding({
      ytext,
      model: model as never,
      editor: editor as never,
      awareness: awareness as never,
      monaco: monaco as never,
    });

    model.applyEdits([{ range: new FakeRange(1, 1, 1, 1), text: 'X' }]);
    expect(ytext.toString()).toBe('Xabc');
    expect(model.getValue()).toBe('Xabc');

    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const otherText = other.getText('t');
    otherText.insert(otherText.length, 'Z');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)));
    expect(ytext.toString()).toBe('XabcZ');
    expect(model.getValue()).toBe('XabcZ');

    binding.destroy();
    doc.destroy();
  });
});
