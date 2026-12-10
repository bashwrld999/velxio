import { afterEach, describe, expect, it } from 'vitest';
import { installCollabFileWriter, writeCollabFileContent } from '../lib/collabFileWriter';
import { shouldWriteModelChange } from '../collab/collabTextBinding';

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
});
