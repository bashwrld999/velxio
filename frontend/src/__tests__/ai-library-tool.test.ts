import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

vi.mock('../services/libraryService', () => ({
  installLibrary: vi.fn(async () => ({ success: true })),
}));

import { installLibrary } from '../services/libraryService';
import { installLibraryTool, missingLibraryError } from '../ai/tools/libraries';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };

describe('install_library', () => {
  it('installs a library and names it in the result', async () => {
    const result = await installLibraryTool.run(
      { name: 'LiquidCrystal_I2C' },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.content).toContain('LiquidCrystal_I2C');
    expect(installLibrary).toHaveBeenCalledWith('LiquidCrystal_I2C', undefined);
  });

  it('reports a failed install with the library name', async () => {
    vi.mocked(installLibrary).mockResolvedValueOnce({
      success: false,
      error: 'not found',
    });
    const result = await installLibraryTool.run(
      { name: 'MissingLib' },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('MissingLib');
  });
});

describe('missingLibraryError', () => {
  it('names the header arduino-cli could not find', () => {
    const message = missingLibraryError(
      'sketch.ino:3:10: fatal error: LiquidCrystal_I2C.h: No such file or directory',
    );
    expect(message).toContain('LiquidCrystal_I2C');
    expect(message).toContain('install_library');
  });

  it('stays quiet for other compiler errors', () => {
    expect(missingLibraryError('expected ; before }')).toBeNull();
  });
});
