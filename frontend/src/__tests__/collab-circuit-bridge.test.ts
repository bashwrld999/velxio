// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import {
  applyCircuitSnapshot,
  readCircuitSnapshot,
  startCircuitBridge,
  syncCircuitSnapshotToDoc,
} from '../collab/circuitBridge';

const comp = (id: string, x: number, y: number) => ({
  id,
  metadataId: 'led',
  x,
  y,
  properties: { color: 'red' } as Record<string, unknown>,
});

beforeEach(() => {
  useSimulatorStore.setState({
    boards: [],
    components: [],
    wires: [],
    history: [],
    historyIndex: -1,
  });
  useEditorStore.setState({ fileGroups: {}, folderGroups: {} });
});

describe('circuit bridge', () => {
  it('writes a local component add/move and skips runtime state', () => {
    const doc = new Y.Doc();
    useSimulatorStore.setState({ components: [comp('c1', 10, 20)] });
    const before = readCircuitSnapshot();
    useSimulatorStore.setState({ components: [comp('c1', 30, 40)] });
    syncCircuitSnapshotToDoc(doc, before, readCircuitSnapshot());
    expect(JSON.parse(doc.getMap<string>('components').get('c1')!)).toMatchObject({
      x: 30,
      y: 40,
    });

    const beforeState = readCircuitSnapshot();
    useSimulatorStore.getState().updateComponentState('c1', true);
    syncCircuitSnapshotToDoc(doc, beforeState, readCircuitSnapshot());
    expect(JSON.parse(doc.getMap<string>('componentProps').get('c1')!)).toEqual({
      color: 'red',
    });
  });

  it('applies a remote component and clears local circuit undo history', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      doc
        .getMap('components')
        .set('c1', JSON.stringify({ id: 'c1', metadataId: 'led', x: 1, y: 2 }));
      doc.getMap('componentProps').set('c1', JSON.stringify({ color: 'blue' }));
    });
    useSimulatorStore.getState().recordAddComponent(comp('c2', 0, 0));
    expect(useSimulatorStore.getState().history.length).toBe(1);
    applyCircuitSnapshot(doc, readCircuitSnapshot());
    expect(useSimulatorStore.getState().components.find((c) => c.id === 'c1')!.properties.color).toBe(
      'blue',
    );
    expect(useSimulatorStore.getState().history).toHaveLength(0);
  });

  it('does not add a wire whose component is missing', () => {
    const doc = new Y.Doc();
    doc.getMap('wires').set(
      'w1',
      JSON.stringify({
        id: 'w1',
        start: { componentId: 'missing', pinName: 'A', x: 0, y: 0 },
        end: { componentId: 'missing2', pinName: 'B', x: 1, y: 1 },
        waypoints: [],
        color: '#fff',
      }),
    );
    applyCircuitSnapshot(doc, readCircuitSnapshot());
    expect(useSimulatorStore.getState().wires).toHaveLength(0);
  });

  it('keeps local undo history for a local edit and clears it for a remote one', async () => {
    const doc = new Y.Doc();
    const stop = startCircuitBridge(doc);
    useSimulatorStore.getState().recordAddComponent(comp('c1', 0, 0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(useSimulatorStore.getState().history.length).toBe(1);

    doc.getMap('components').set(
      'c2',
      JSON.stringify({ id: 'c2', metadataId: 'led', x: 5, y: 6 }),
    );
    expect(useSimulatorStore.getState().history).toHaveLength(0);
    stop();
  });

  it('adds a remote board without seeding default files', () => {
    const doc = new Y.Doc();
    doc.getMap('boards').set(
      'b1',
      JSON.stringify({
        id: 'b1',
        boardKind: 'arduino-uno',
        x: 1,
        y: 2,
        activeFileGroupId: 'group-b1',
      }),
    );
    applyCircuitSnapshot(doc, { boards: [], components: [], wires: [] });
    expect(useSimulatorStore.getState().boards.find((b) => b.id === 'b1')).toBeTruthy();
    expect(useEditorStore.getState().fileGroups['group-b1']).toEqual([]);
  });
});
