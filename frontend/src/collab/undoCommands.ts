import type { editor as MonacoEditor } from 'monaco-editor';
import type { Monaco } from '@monaco-editor/react';

export interface CollabUndoBinding {
  undo: () => void;
  redo: () => void;
}

/**
 * Override Monaco's native Ctrl/Cmd+Z and redo bindings while a Yjs binding is
 * active. The native undo stack contains remote applyEdits, so leaving these
 * alone lets one participant undo another participant's work.
 */
export function registerCollabUndoCommands(
  editor: MonacoEditor.IStandaloneCodeEditor,
  monaco: Monaco,
  binding: CollabUndoBinding,
): void {
  const { CtrlCmd, Shift } = monaco.KeyMod;
  const { KeyZ, KeyY } = monaco.KeyCode;
  editor.addCommand(CtrlCmd | KeyZ, () => binding.undo());
  editor.addCommand(CtrlCmd | KeyY, () => binding.redo());
  editor.addCommand(CtrlCmd | Shift | KeyZ, () => binding.redo());
}
