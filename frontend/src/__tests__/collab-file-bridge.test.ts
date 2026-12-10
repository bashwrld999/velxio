import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { useEditorStore } from '../store/useEditorStore';
import {
  applyDocEditorSnapshot,
  readEditorSnapshot,
  syncEditorSnapshotToDoc,
} from '../collab/fileBridge';

const file = (id: string, name: string, content = '') => ({ id, name, content, modified: false });

beforeEach(() => {
  useEditorStore.setState({
    fileGroups: { g: [file('f1', 'sketch.ino', 'old')] },
    folderGroups: { g: [] },
    files: [file('f1', 'sketch.ino', 'old')],
    activeFileId: 'f1',
    openFileIds: ['f1'],
    activeGroupId: 'g',
    activeGroupFileId: { g: 'f1' },
    openGroupFileIds: { g: ['f1'] },
  });
});

describe('file bridge', () => {
  it('writes local add/rename/delete and folders to the doc', () => {
    const doc = new Y.Doc();
    const before = readEditorSnapshot();
    useEditorStore.setState({
      fileGroups: { g: [file('f1', 'renamed.ino', 'old'), file('f2', 'new.h', '// h')] },
      folderGroups: { g: ['lib'] },
    });
    syncEditorSnapshotToDoc(doc, before, readEditorSnapshot());
    expect(doc.getMap('fileMeta').has('f2')).toBe(true);
    expect(doc.getMap<Y.Text>('fileTexts').get('f2')!.toString()).toBe('// h');
    expect(JSON.parse(doc.getMap<string>('fileMeta').get('f1')!)).toMatchObject({
      name: 'renamed.ino',
    });
    expect(JSON.parse(doc.getMap<string>('folders').get('g')!)).toEqual(['lib']);
  });

  it('applies remote add/rename/delete to the store', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      doc
        .getMap('fileMeta')
        .set('f2', JSON.stringify({ name: 'new.h', groupId: 'g', order: 1 }));
      doc.getMap<Y.Text>('fileTexts').set('f2', new Y.Text('// h'));
    });
    applyDocEditorSnapshot(doc, readEditorSnapshot());
    expect(useEditorStore.getState().fileGroups.g.some((f) => f.id === 'f2')).toBe(true);
    expect(
      useEditorStore.getState().fileGroups.g.find((f) => f.id === 'f2')!.content,
    ).toBe('// h');
  });

  it('mirrors remote content for a non-open file', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      doc
        .getMap('fileMeta')
        .set('f1', JSON.stringify({ name: 'sketch.ino', groupId: 'g', order: 0 }));
      doc.getMap<Y.Text>('fileTexts').set('f1', new Y.Text('remote'));
    });
    applyDocEditorSnapshot(doc, { groups: {}, folders: {} });
    expect(useEditorStore.getState().fileGroups.g[0].content).toBe('remote');
  });
});
