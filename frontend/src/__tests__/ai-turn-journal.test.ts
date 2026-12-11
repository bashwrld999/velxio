import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

const h = vi.hoisted(() => {
  const sim = {
    components: [] as Array<Record<string, unknown>>,
    wires: [] as Array<Record<string, unknown>>,
    boards: [] as Array<Record<string, unknown>>,
    removeComponent: vi.fn(),
    addComponent: vi.fn(),
    updateComponent: vi.fn(),
    removeWire: vi.fn(),
    addWire: vi.fn(),
    updateWire: vi.fn(),
    removeBoard: vi.fn(),
    addBoard: vi.fn(),
    updateBoard: vi.fn(),
    recalculateAllWirePositions: vi.fn(),
  };
  const editor = {
    fileGroups: {
      g1: [
        { id: 'f1', name: 'sketch.ino', content: 'old', modified: false },
      ],
    } as Record<string, Array<{ id: string; name: string; content: string }>>,
  };
  return { sim, editor };
});

vi.mock('../store/useSimulatorStore', () => ({
  useSimulatorStore: { getState: () => h.sim },
  livePropertyKeys: () => new Set<string>(),
}));

vi.mock('../store/useEditorStore', () => ({
  useEditorStore: { getState: () => h.editor },
}));

import {
  MAX_FILE_BEFORE_CHARS,
  diffTurnState,
  hashText,
  mergeTurnJournal,
  revertTurnJournal,
  trimTurnJournal,
  type TurnState,
} from '../ai/turnJournal';
import type { TurnJournal } from '../ai/types';
import { MAP_FILE_META, MAP_FILE_TEXTS } from '../collab/docSchema';

function state(): TurnState {
  return {
    files: {},
    components: {},
    wires: {},
    boards: {},
  };
}

beforeEach(() => {
  h.sim.components = [];
  h.sim.wires = [];
  h.sim.boards = [];
  for (const fn of [
    h.sim.removeComponent,
    h.sim.addComponent,
    h.sim.updateComponent,
    h.sim.removeWire,
    h.sim.addWire,
    h.sim.updateWire,
    h.sim.removeBoard,
    h.sim.addBoard,
    h.sim.updateBoard,
    h.sim.recalculateAllWirePositions,
  ]) {
    fn.mockClear();
  }
  h.editor.fileGroups = {
    g1: [{ id: 'f1', name: 'sketch.ino', content: 'old' }],
  };
});

describe('hashText', () => {
  it('changes with the content and is stable for the same text', () => {
    expect(hashText('abc')).toBe(hashText('abc'));
    expect(hashText('abc')).not.toBe(hashText('abd'));
  });
});

describe('diffTurnState', () => {
  it('records file add, update, and remove', () => {
    const before = state();
    before.files.f1 = { id: 'f1', name: 'sketch.ino', content: 'old', order: 0 };
    before.files.f2 = { id: 'f2', name: 'gone.ino', content: 'bye', order: 1 };
    const after = state();
    after.files.f1 = { id: 'f1', name: 'sketch.ino', content: 'new', order: 0 };
    after.files.f3 = { id: 'f3', name: 'new.ino', content: 'hi', order: 1 };

    const journal = diffTurnState(before, after, 'g1');
    expect(journal.files).toHaveLength(3);
    expect(journal.files.find((f) => f.id === 'f1')).toMatchObject({
      action: 'update',
      before: 'old',
      afterHash: hashText('new'),
    });
    expect(journal.files.find((f) => f.id === 'f2')).toMatchObject({
      action: 'remove',
      before: 'bye',
      afterHash: null,
    });
    expect(journal.files.find((f) => f.id === 'f3')).toMatchObject({
      action: 'add',
      before: null,
      afterHash: hashText('hi'),
    });
  });

  it('records component additions, updates, and removals', () => {
    const before = state();
    before.components.c1 = {
      id: 'c1',
      metadataId: 'led',
      x: 0,
      y: 0,
      properties: { color: 'red' },
    };
    before.components.c2 = {
      id: 'c2',
      metadataId: 'resistor',
      x: 10,
      y: 10,
      properties: {},
    };
    const after = state();
    after.components.c1 = {
      id: 'c1',
      metadataId: 'led',
      x: 5,
      y: 5,
      properties: { color: 'red' },
    };
    after.components.c3 = {
      id: 'c3',
      metadataId: 'wireless',
      x: 1,
      y: 2,
      properties: {},
    };

    const journal = diffTurnState(before, after, 'g1');
    const byId = new Map(journal.circuit.map((c) => [c.id, c]));
    expect(byId.get('c1')?.action).toBe('update');
    expect(byId.get('c2')?.action).toBe('remove');
    expect(byId.get('c3')?.action).toBe('add');
  });

  it('records a board added by add_board', () => {
    const before = state();
    const after = state();
    after.boards.uno = {
      id: 'uno',
      boardKind: 'arduino-uno',
      x: 20,
      y: 20,
    };
    const journal = diffTurnState(before, after, 'g1');
    expect(journal.circuit).toEqual([
      {
        kind: 'board',
        action: 'add',
        id: 'uno',
        before: null,
        after: { id: 'uno', boardKind: 'arduino-uno', x: 20, y: 20 },
      },
    ]);
  });
});

describe('mergeTurnJournal', () => {
  it('nets an add followed by a remove to nothing', () => {
    const journal: TurnJournal = { files: [], circuit: [] };
    mergeTurnJournal(journal, {
      files: [
        {
          action: 'add',
          id: 'f1',
          name: 'a.ino',
          groupId: 'g1',
          order: 0,
          before: null,
          afterHash: hashText('x'),
        },
      ],
      circuit: [],
    });
    mergeTurnJournal(journal, {
      files: [
        {
          action: 'remove',
          id: 'f1',
          name: 'a.ino',
          groupId: 'g1',
          order: 0,
          before: 'x',
          afterHash: null,
        },
      ],
      circuit: [],
    });
    expect(journal.files).toEqual([]);
  });

  it('turns a remove followed by an add into an update', () => {
    const journal: TurnJournal = { files: [], circuit: [] };
    mergeTurnJournal(journal, {
      files: [
        {
          action: 'remove',
          id: 'f1',
          name: 'a.ino',
          groupId: 'g1',
          order: 0,
          before: 'original',
          afterHash: null,
        },
      ],
      circuit: [],
    });
    mergeTurnJournal(journal, {
      files: [
        {
          action: 'add',
          id: 'f1',
          name: 'a.ino',
          groupId: 'g1',
          order: 0,
          before: null,
          afterHash: hashText('replacement'),
        },
      ],
      circuit: [],
    });
    expect(journal.files[0]).toMatchObject({
      action: 'update',
      before: 'original',
      afterHash: hashText('replacement'),
    });
  });

  it('extends an add with a later edit and keeps the first before', () => {
    const journal: TurnJournal = { files: [], circuit: [] };
    const add: TurnJournal = {
      files: [
        {
          action: 'add',
          id: 'f1',
          name: 'a.ino',
          groupId: 'g1',
          order: 0,
          before: null,
          afterHash: hashText('one'),
        },
      ],
      circuit: [],
    };
    mergeTurnJournal(journal, add);
    mergeTurnJournal(journal, {
      files: [
        {
          action: 'update',
          id: 'f1',
          name: 'a.ino',
          groupId: 'g1',
          order: 0,
          before: 'one',
          afterHash: hashText('two'),
        },
      ],
      circuit: [],
    });
    expect(journal.files[0]).toMatchObject({
      action: 'add',
      before: null,
      afterHash: hashText('two'),
    });
  });
});

describe('trimTurnJournal', () => {
  it('omits a large pre-turn file rather than dropping the whole journal', () => {
    const journal: TurnJournal = {
      files: [
        {
          action: 'update',
          id: 'f1',
          name: 'big.ino',
          groupId: 'g1',
          order: 0,
          before: 'x'.repeat(MAX_FILE_BEFORE_CHARS + 1),
          afterHash: hashText('y'),
        },
      ],
      circuit: [],
    };
    const trimmed = trimTurnJournal(journal);
    expect(trimmed?.files[0].before).toBeNull();
    expect(trimmed?.files[0].beforeOmitted).toBe(true);
  });
});

describe('revertTurnJournal', () => {
  function fileDoc(files: Record<string, string>): Y.Doc {
    const doc = new Y.Doc();
    doc.transact(() => {
      const meta = doc.getMap<string>(MAP_FILE_META);
      const texts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
      for (const [id, content] of Object.entries(files)) {
        meta.set(id, JSON.stringify({ name: `${id}.ino`, groupId: 'g1', order: 0 }));
        const text = new Y.Text();
        text.insert(0, content);
        texts.set(id, text);
      }
    });
    return doc;
  }

  it('restores an updated file, removes a created one, and recreates a deleted one', () => {
    const doc = fileDoc({ f1: 'new', f2: 'created' });
    const result = revertTurnJournal(doc, {
      files: [
        {
          action: 'update',
          id: 'f1',
          name: 'f1.ino',
          groupId: 'g1',
          order: 0,
          before: 'old',
          afterHash: hashText('new'),
        },
        {
          action: 'add',
          id: 'f2',
          name: 'f2.ino',
          groupId: 'g1',
          order: 1,
          before: null,
          afterHash: hashText('created'),
        },
        {
          action: 'remove',
          id: 'f3',
          name: 'f3.ino',
          groupId: 'g1',
          order: 2,
          before: 'gone',
          afterHash: null,
        },
      ],
      circuit: [],
    });

    expect(result).toEqual({ restored: 3, skipped: [] });
    expect(doc.getMap<Y.Text>(MAP_FILE_TEXTS).get('f1')?.toString()).toBe('old');
    expect(doc.getMap<Y.Text>(MAP_FILE_TEXTS).has('f2')).toBe(false);
    expect(doc.getMap<Y.Text>(MAP_FILE_TEXTS).get('f3')?.toString()).toBe('gone');
  });

  it('keeps a file that changed after the turn and reports it', () => {
    const doc = fileDoc({ f1: 'human edit' });
    const result = revertTurnJournal(doc, {
      files: [
        {
          action: 'update',
          id: 'f1',
          name: 'f1.ino',
          groupId: 'g1',
          order: 0,
          before: 'old',
          afterHash: hashText('ai version'),
        },
      ],
      circuit: [],
    });
    expect(result.restored).toBe(0);
    expect(result.skipped).toContain('file f1.ino');
    expect(doc.getMap<Y.Text>(MAP_FILE_TEXTS).get('f1')?.toString()).toBe('human edit');
  });

  it('removes an added component and restores an updated one', () => {
    h.sim.components = [
      { id: 'c1', metadataId: 'led', x: 0, y: 0, properties: { color: 'red' } },
      {
        id: 'c2',
        metadataId: 'resistor',
        x: 9,
        y: 9,
        properties: { value: '220' },
      },
    ];
    const afterC1 = {
      id: 'c1',
      metadataId: 'led',
      x: 0,
      y: 0,
      properties: { color: 'red' },
    };
    const afterC2 = {
      id: 'c2',
      metadataId: 'resistor',
      x: 9,
      y: 9,
      properties: { value: '220' },
    };
    const result = revertTurnJournal(new Y.Doc(), {
      files: [],
      circuit: [
        { kind: 'component', action: 'add', id: 'c1', before: null, after: afterC1 },
        {
          kind: 'component',
          action: 'update',
          id: 'c2',
          before: { ...afterC2, x: 0, y: 0 },
          after: afterC2,
        },
      ],
    });

    expect(result.restored).toBe(2);
    expect(h.sim.removeComponent).toHaveBeenCalledWith('c1');
    expect(h.sim.updateComponent).toHaveBeenCalledWith(
      'c2',
      expect.objectContaining({ x: 0, y: 0 }),
    );
    expect(h.sim.recalculateAllWirePositions).toHaveBeenCalled();
  });

  it('skips a component someone changed after the turn', () => {
    h.sim.components = [
      { id: 'c1', metadataId: 'led', x: 8, y: 8, properties: { color: 'red' } },
    ];
    const result = revertTurnJournal(new Y.Doc(), {
      files: [],
      circuit: [
        {
          kind: 'component',
          action: 'update',
          id: 'c1',
          before: { id: 'c1', metadataId: 'led', x: 0, y: 0, properties: {} },
          after: { id: 'c1', metadataId: 'led', x: 4, y: 4, properties: {} },
        },
      ],
    });
    expect(result.skipped).toContain('component c1');
    expect(h.sim.updateComponent).not.toHaveBeenCalled();
  });
});
