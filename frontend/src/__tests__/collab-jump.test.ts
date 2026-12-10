import { describe, expect, it } from 'vitest';
import { positionAtOffset } from '../collab/jumpToUser';

describe('positionAtOffset', () => {
  const content = 'int x = 1;\nvoid loop() {\n}';

  it('maps the start and line boundaries', () => {
    expect(positionAtOffset(content, 0)).toEqual({ lineNumber: 1, column: 1 });
    const secondLine = content.indexOf('void');
    expect(positionAtOffset(content, secondLine)).toEqual({ lineNumber: 2, column: 1 });
  });

  it('maps a column inside a line', () => {
    expect(positionAtOffset(content, 6)).toEqual({ lineNumber: 1, column: 7 });
  });

  it('clamps offsets outside the document', () => {
    expect(positionAtOffset(content, -5)).toEqual({ lineNumber: 1, column: 1 });
    const end = positionAtOffset(content, content.length + 100);
    expect(end.lineNumber).toBe(3);
  });
});
