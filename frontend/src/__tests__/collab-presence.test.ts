import { describe, expect, it } from 'vitest';
import { presenceUsers } from '../components/collab/CollabPresence';

describe('presenceUsers', () => {
  it('keeps named remote users and drops self plus empty server states', () => {
    const states = new Map([
      [1, { user: { name: 'Dennis', color: 'red' } }], // remote
      [2, {}], // server/awareness entry with no user
      [3, { user: { name: 'Test' } }], // self
    ]);
    expect(presenceUsers(states as never, 3)).toEqual([
      { clientId: 1, name: 'Dennis', color: 'red', file: null },
    ]);
  });

  it('does not render an unnamed state as Guest', () => {
    const states = new Map([[1, { user: {} }], [2, {}]]);
    expect(presenceUsers(states as never, 99)).toEqual([]);
  });

  it('reports the file a remote user is viewing', () => {
    const states = new Map([
      [1, { user: { name: 'Dennis', color: 'red' }, file: { name: 'sketch.ino' } }],
      [2, { user: { name: 'Test', color: 'blue' }, file: { name: '  ' } }],
    ]);
    expect(presenceUsers(states as never, 99)).toEqual([
      { clientId: 1, name: 'Dennis', color: 'red', file: 'sketch.ino' },
      { clientId: 2, name: 'Test', color: 'blue', file: null },
    ]);
  });
});
