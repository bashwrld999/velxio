import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { VlxPayload } from '../utils/vlxFile';
import {
  COLLAB_SCHEMA_VERSION,
  encodeCollaborationSeed,
  ensureCollabFile,
  mergeRemoteComponentProps,
  readDocToWorkspace,
  sanitiseComponentProperties,
  seedFromVlx,
  starterVlxPayload,
} from '../collab/seed';

const payload = (): VlxPayload => ({
  format: 'velxio-project',
  version: 1,
  exportedAt: '2026-12-10T00:00:00Z',
  name: 'Demo',
  boards: [
    {
      id: 'arduino-uno',
      boardKind: 'arduino-uno',
      x: 50,
      y: 50,
      activeFileGroupId: 'group-arduino-uno',
      languageMode: 'arduino',
    },
  ],
  fileGroups: {
    'group-arduino-uno': [
      { name: 'sketch.ino', content: 'void setup(){}' },
      { name: 'lib.h', content: '#pragma once' },
    ],
  },
  folderGroups: { 'group-arduino-uno': ['lib'] },
  components: [
    {
      id: 'led1',
      metadataId: 'led',
      x: 10,
      y: 20,
      properties: { state: true, color: 'red' },
    } as never,
  ],
  wires: [],
  activeBoardId: 'arduino-uno',
});

describe('collab document', () => {
  it('round-trips a .vlx payload with stable file ids and strips runtime state', () => {
    const doc = new Y.Doc();
    seedFromVlx(doc, payload(), 'Demo');
    const ws = readDocToWorkspace(doc);
    expect(ws.name).toBe('Demo');
    expect(ws.schemaVersion).toBe(COLLAB_SCHEMA_VERSION);
    expect(ws.fileGroups['group-arduino-uno']).toHaveLength(2);
    expect(ws.fileGroups['group-arduino-uno'][0].id).toBe('group-arduino-uno-main');
    expect(ws.fileGroups['group-arduino-uno'][0].content).toBe('void setup(){}');
    expect(ws.components[0].properties).toEqual({ color: 'red' });
    expect(ws.boards[0].id).toBe('arduino-uno');
    expect(ws.folderGroups['group-arduino-uno']).toEqual(['lib']);
  });

  it('merges concurrent edits in the same Y.Text', () => {
    const d1 = new Y.Doc();
    seedFromVlx(d1, starterVlxPayload(), 'Demo');
    const d2 = new Y.Doc();
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    const id = 'group-arduino-uno-main';
    const t1 = d1.getMap<Y.Text>('fileTexts').get(id)!;
    const t2 = d2.getMap<Y.Text>('fileTexts').get(id)!;
    t1.insert(0, 'A');
    t2.insert(t2.length, 'B');
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1, Y.encodeStateVector(d2)));
    Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2, Y.encodeStateVector(d1)));
    expect(t1.toString()).toBe(t2.toString());
    expect(t1.toString()).toContain('A');
    expect(t1.toString()).toContain('B');
  });

  it('sanitises runtime properties and preserves authored ones', () => {
    expect(
      sanitiseComponentProperties({ state: true, value: true, color: 'red', rotation: 90 }),
    ).toEqual({ color: 'red', rotation: 90 });
    expect(sanitiseComponentProperties({ value: '220' })).toEqual({ value: '220' });
    expect(sanitiseComponentProperties({ value: 0.5 }, new Set(['value']))).toEqual({});
  });

  it('merges remote props without dropping live/derived values', () => {
    expect(
      mergeRemoteComponentProps(
        { state: true, value: true, color: 'red' },
        { color: 'blue', protocol: 'i2c' },
        new Set(),
      ),
    ).toEqual({ state: true, value: true, color: 'blue', protocol: 'i2c' });
  });

  it('starter payload has one board, one group and one file', () => {
    const p = starterVlxPayload();
    expect(p.boards).toHaveLength(1);
    expect(p.fileGroups['group-arduino-uno']).toHaveLength(1);
    expect(atob(encodeCollaborationSeed(p, 'Demo')).length).toBeGreaterThan(0);
  });

  it('does not reseed an intentionally empty Y.Text', () => {
    const doc = new Y.Doc();
    const file = { id: 'f1', name: 'sketch.ino', content: 'hello', modified: false };
    const text = ensureCollabFile(doc, file, 'g');
    text.delete(0, text.length);
    expect(ensureCollabFile(doc, { ...file, content: 'stale' }, 'g').toString()).toBe('');
  });

  it('preserves board options and SPIFFS uploads in the seed', () => {
    const p = starterVlxPayload();
    p.boards[0].boardOptions = { psram: true } as never;
    p.boards[0].spiffsFiles = [{ name: 'a.txt', contentB64: 'YQ==', size: 1 }];
    const doc = new Y.Doc();
    seedFromVlx(doc, p, 'Demo');
    const ws = readDocToWorkspace(doc);
    expect(ws.boards[0].boardOptions).toEqual({ psram: true });
    expect(ws.boards[0].spiffsFiles).toEqual([{ name: 'a.txt', contentB64: 'YQ==', size: 1 }]);
  });
});
