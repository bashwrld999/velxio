/**
 * Monaco <-> Y.Text binding.
 *
 * Adapted from the MIT-licensed y-monaco binding. It is deliberately built on
 * the `Monaco` namespace that `@monaco-editor/react` hands to `onMount`, so the
 * editor and the binding share one Monaco instance (the app loads Monaco from
 * the AMD assets in public/monaco/vs; importing monaco-editor's ESM API in a
 * separate package would create a second instance).
 */
import type { IDisposable, editor as MonacoEditor } from 'monaco-editor';
import type { Monaco } from '@monaco-editor/react';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

interface RelativeSelection {
  start: Y.RelativePosition;
  end: Y.RelativePosition;
  direction: 'ltr' | 'rtl';
}

export interface CollabTextBindingOptions {
  ytext: Y.Text;
  model: MonacoEditor.ITextModel;
  editor: MonacoEditor.IStandaloneCodeEditor;
  awareness: Awareness;
  monaco: Monaco;
}

export function shouldWriteModelChange(
  modelValue: string,
  ytextValue: string,
  applyingRemote: boolean,
): boolean {
  return !applyingRemote && modelValue !== ytextValue;
}

export class CollabTextBinding {
  readonly ytext: Y.Text;
  readonly doc: Y.Doc;
  readonly model: MonacoEditor.ITextModel;
  readonly editor: MonacoEditor.IStandaloneCodeEditor;
  readonly awareness: Awareness;
  readonly undoManager: Y.UndoManager;

  private readonly monaco: Monaco;
  private locked = false;
  private applyingRemote = false;
  /** True while a remote Y.Text delta is being applied to the Monaco model.
   *  The editor's onChange must not forward that intermediate model state back
   *  into the document (it echoes a delete/insert mid-delta). */
  get isApplyingRemote(): boolean {
    return this.applyingRemote;
  }
  private savedSelections = new Map<MonacoEditor.IStandaloneCodeEditor, RelativeSelection>();
  private decorations: string[] = [];
  private styleEl: HTMLStyleElement;
  private disposed = false;
  private modelChangeDisposable: IDisposable;
  private modelDisposeDisposable: IDisposable;
  private cursorDisposable: IDisposable;
  private typingTimer: number | null = null;

  constructor(options: CollabTextBindingOptions) {
    this.ytext = options.ytext;
    this.doc = options.ytext.doc!;
    this.model = options.model;
    this.editor = options.editor;
    this.awareness = options.awareness;
    this.monaco = options.monaco;

    this.undoManager = new Y.UndoManager(this.ytext, {
      trackedOrigins: new Set([this]),
    });

    this.styleEl = document.createElement('style');
    this.styleEl.setAttribute('data-velxio-collab-cursors', '');
    document.head.appendChild(this.styleEl);

    this.doc.on('beforeAllTransactions', this.beforeTransaction);
    this.ytext.observe(this.ytextObserver);
    this.modelChangeDisposable = this.model.onDidChangeContent(this.modelChangeHandler);
    this.modelDisposeDisposable = this.model.onWillDispose(this.destroy);
    this.cursorDisposable = this.editor.onDidChangeCursorSelection(this.cursorHandler);
    this.awareness.on('change', this.renderDecorations);

    const value = this.ytext.toString();
    if (this.model.getValue() !== value) this.model.setValue(value);
    this.publishSelection();
    this.renderDecorations();
  }

  private mux(fn: () => void): void {
    // Reentrant edits are DROPPED, not queued: the inner event is the echo of
    // the edit the outer callback just made. Queueing it would apply the same
    // insert twice (and is exactly what lib0's createMutex avoids).
    if (this.locked) return;
    this.locked = true;
    try {
      fn();
    } finally {
      this.locked = false;
    }
  }

  private beforeTransaction = (): void => {
    this.mux(() => {
      this.savedSelections.clear();
      const selection = this.editor.getSelection();
      if (!selection) return;
      const start = Y.createRelativePositionFromTypeIndex(
        this.ytext,
        this.model.getOffsetAt(selection.getStartPosition()),
      );
      const end = Y.createRelativePositionFromTypeIndex(
        this.ytext,
        this.model.getOffsetAt(selection.getEndPosition()),
      );
      this.savedSelections.set(this.editor, {
        start,
        end,
        direction: selection.getDirection() === 1 ? 'rtl' : 'ltr',
      });
    });
  };

  private ytextObserver = (event: Y.YTextEvent): void => {
    this.mux(() => {
      this.applyingRemote = true;
      try {
        let index = 0;
        for (const op of event.delta) {
          if (op.retain !== undefined) {
            index += op.retain;
          } else if (op.insert !== undefined) {
            const text = String(op.insert);
            const pos = this.model.getPositionAt(index);
            const range = new this.monaco.Range(
              pos.lineNumber,
              pos.column,
              pos.lineNumber,
              pos.column,
            );
            this.model.applyEdits([{ range, text }]);
            index += text.length;
          } else if (op.delete !== undefined) {
            const start = this.model.getPositionAt(index);
            const end = this.model.getPositionAt(index + op.delete);
            const range = new this.monaco.Range(
              start.lineNumber,
              start.column,
              end.lineNumber,
              end.column,
            );
            this.model.applyEdits([{ range, text: '' }]);
          }
        }
      } finally {
        this.applyingRemote = false;
      }

      const saved = this.savedSelections.get(this.editor);
      if (saved) {
        const start = Y.createAbsolutePositionFromRelativePosition(saved.start, this.doc);
        const end = Y.createAbsolutePositionFromRelativePosition(saved.end, this.doc);
        if (start && end && start.type === this.ytext && end.type === this.ytext) {
          const startPos = this.model.getPositionAt(start.index);
          const endPos = this.model.getPositionAt(end.index);
          this.editor.setSelection(
            new this.monaco.Selection(
              startPos.lineNumber,
              startPos.column,
              endPos.lineNumber,
              endPos.column,
            ),
          );
        }
      }
      this.renderDecorations();
    });
  };

  private modelChangeHandler = (event: MonacoEditor.IModelContentChangedEvent): void => {
    if (!shouldWriteModelChange(this.model.getValue(), this.ytext.toString(), this.applyingRemote)) {
      return;
    }
    this.mux(() => {
      this.doc.transact(() => {
        for (const change of [...event.changes].sort(
          (a, b) => b.rangeOffset - a.rangeOffset,
        )) {
          this.ytext.delete(change.rangeOffset, change.rangeLength);
          this.ytext.insert(change.rangeOffset, change.text);
        }
      }, this);
    });
    this.markTyping();
  };

  /** Broadcast a short-lived "typing" flag for the presence chips. */
  private markTyping(): void {
    if (this.disposed) return;
    if (this.awareness.getLocalState()?.typing !== true) {
      this.awareness.setLocalStateField('typing', true);
    }
    if (this.typingTimer !== null) window.clearTimeout(this.typingTimer);
    this.typingTimer = window.setTimeout(() => {
      this.typingTimer = null;
      if (this.disposed) return;
      this.awareness.setLocalStateField('typing', false);
    }, 1500);
  }

  private cursorHandler = (): void => {
    this.publishSelection();
  };

  private publishSelection(): void {
    if (this.disposed) return;
    const selection = this.editor.getSelection();
    if (!selection) return;
    let anchor = this.model.getOffsetAt(selection.getStartPosition());
    let head = this.model.getOffsetAt(selection.getEndPosition());
    if (selection.getDirection() === 1) [anchor, head] = [head, anchor];
    this.awareness.setLocalStateField('selection', {
      anchor: Y.createRelativePositionFromTypeIndex(this.ytext, anchor),
      head: Y.createRelativePositionFromTypeIndex(this.ytext, head),
    });
  }

  private renderDecorations = (): void => {
    if (this.disposed) return;
    const rules: string[] = [];
    const decorations: MonacoEditor.IModelDeltaDecoration[] = [];
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.doc.clientID) return;
      const color = typeof state.user?.color === 'string' ? state.user.color : '#0071e3';
      rules.push(
        `.yRemoteSelection-${clientId}{background:${color}33}`,
        `.yRemoteSelectionHead-${clientId}{border-color:${color}}`,
      );
      const selection = state.selection as
        | { anchor?: Y.RelativePosition; head?: Y.RelativePosition }
        | undefined;
      if (!selection?.anchor || !selection.head) return;
      const anchor = Y.createAbsolutePositionFromRelativePosition(selection.anchor, this.doc);
      const head = Y.createAbsolutePositionFromRelativePosition(selection.head, this.doc);
      if (!anchor || !head || anchor.type !== this.ytext || head.type !== this.ytext) return;
      const a = this.model.getPositionAt(anchor.index);
      const h = this.model.getPositionAt(head.index);
      const forward = anchor.index < head.index;
      const start = forward ? a : h;
      const end = forward ? h : a;
      const headClass = `yRemoteSelectionHead yRemoteSelectionHead-${clientId}`;
      decorations.push({
        range: new this.monaco.Range(
          start.lineNumber,
          start.column,
          end.lineNumber,
          end.column,
        ),
        options: {
          className: `yRemoteSelection yRemoteSelection-${clientId}`,
          ...(forward ? { afterContentClassName: headClass } : { beforeContentClassName: headClass }),
        },
      });
    });
    this.styleEl.textContent = rules.join('\n');
    this.decorations = this.editor.deltaDecorations(this.decorations, decorations);
  };

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  canUndo(): boolean {
    return this.undoManager.canUndo();
  }

  canRedo(): boolean {
    return this.undoManager.canRedo();
  }

  destroy = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    if (this.typingTimer !== null) {
      window.clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    try {
      this.awareness.setLocalStateField('selection', null);
      if (this.awareness.getLocalState()?.typing === true) {
        this.awareness.setLocalStateField('typing', false);
      }
    } catch {
      // provider already gone
    }
    this.modelChangeDisposable.dispose();
    this.modelDisposeDisposable.dispose();
    this.cursorDisposable.dispose();
    this.awareness.off('change', this.renderDecorations);
    this.ytext.unobserve(this.ytextObserver);
    this.doc.off('beforeAllTransactions', this.beforeTransaction);
    this.undoManager.destroy();
    this.styleEl.remove();
  };
}
