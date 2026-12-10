import { afterEach, describe, expect, it } from 'vitest';
import { installCollabFileWriter, writeCollabFileContent } from '../lib/collabFileWriter';
import { shouldWriteModelChange } from '../collab/collabTextBinding';
import { registerCollabUndoCommands } from '../collab/undoCommands';

afterEach(() => installCollabFileWriter(null));

describe('code sync guards', () => {
  it('does not write a model change back while applying a remote edit', () => {
    expect(shouldWriteModelChange('same', 'same', false)).toBe(false);
    expect(shouldWriteModelChange('different', 'same', true)).toBe(false);
    expect(shouldWriteModelChange('different', 'same', false)).toBe(true);
  });

  it('forwards programmatic content through the installed writer', () => {
    const calls: Array<[string, string, string]> = [];
    installCollabFileWriter((g, f, c) => calls.push([g, f, c]));
    writeCollabFileContent('g', 'f', 'x');
    expect(calls).toEqual([['g', 'f', 'x']]);
    installCollabFileWriter(null);
    writeCollabFileContent('g', 'f', 'y');
    expect(calls).toHaveLength(1);
  });

  it('overrides Ctrl/Cmd+Z and redo with the local Yjs undo', () => {
    const commands: Array<[number, () => void]> = [];
    const editor = {
      addCommand: (key: number, fn: () => void) => {
        commands.push([key, fn]);
        return null;
      },
    };
    const monaco = {
      KeyMod: { CtrlCmd: 1, Shift: 2 },
      KeyCode: { KeyZ: 3, KeyY: 4 },
    };
    let undos = 0;
    let redos = 0;
    registerCollabUndoCommands(editor as never, monaco as never, {
      undo: () => undos++,
      redo: () => redos++,
    });
    expect(commands).toHaveLength(3);
    commands[0][1]();
    commands[2][1]();
    expect(undos).toBe(1);
    expect(redos).toBe(1);
  });
});
