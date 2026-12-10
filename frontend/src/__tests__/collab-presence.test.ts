import { describe, expect, it } from 'vitest';
import { presenceUsers, samePresence, viewersByFile } from '../collab/presence';

describe('presenceUsers', () => {
  it('keeps named remote users and drops self plus empty server states', () => {
    const states = new Map([
      [1, { user: { name: 'Dennis', color: 'red' } }], // remote
      [2, {}], // server/awareness entry with no user
      [3, { user: { name: 'Test' } }], // self
    ]);
    expect(presenceUsers(states as never, 3)).toEqual([
      { clientId: 1, name: 'Dennis', color: 'red', fileId: null, file: null, typing: false },
    ]);
  });

  it('does not render an unnamed state as Guest', () => {
    const states = new Map([[1, { user: {} }], [2, {}]]);
    expect(presenceUsers(states as never, 99)).toEqual([]);
  });

  it('reports the file a remote user is viewing and whether they type', () => {
    const states = new Map([
      [
        1,
        {
          user: { name: 'Dennis', color: 'red' },
          file: { id: 'main', name: 'sketch.ino' },
          typing: true,
        },
      ],
      [
        2,
        {
          user: { name: 'Test', color: 'blue' },
          file: { id: 'util', name: '  ' },
        },
      ],
    ]);
    expect(presenceUsers(states as never, 99)).toEqual([
      {
        clientId: 1,
        name: 'Dennis',
        color: 'red',
        fileId: 'main',
        file: 'sketch.ino',
        typing: true,
      },
      { clientId: 2, name: 'Test', color: 'blue', fileId: 'util', file: null, typing: false },
    ]);
  });
});

describe('samePresence', () => {
  it('ignores identical lists but notices typing', () => {
    const build = (typing?: boolean) =>
      presenceUsers(
        new Map([
          [
            1,
            {
              user: { name: 'Dennis', color: 'red' },
              file: { id: 'a', name: 'a.ino' },
              typing,
            },
          ],
        ]) as never,
        9,
      );
    expect(samePresence(build(false), build(false))).toBe(true);
    expect(samePresence(build(false), build(true))).toBe(false);
  });
});

describe('viewersByFile', () => {
  it('groups people by file and skips people without one', () => {
    const users = presenceUsers(
      new Map([
        [1, { user: { name: 'Dennis', color: 'red' }, file: { id: 'a', name: 'a.ino' } }],
        [2, { user: { name: 'Test', color: 'blue' }, file: { id: 'a', name: 'a.ino' } }],
        [3, { user: { name: 'Ana', color: 'green' } }],
      ]) as never,
      99,
    );
    const grouped = viewersByFile(users);
    expect([...grouped.keys()]).toEqual(['a']);
    expect(grouped.get('a')?.map((u) => u.name)).toEqual(['Dennis', 'Test']);
  });
});
