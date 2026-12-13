import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { getKnowledge } from '../ai/tools/knowledge';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };
const load = async (topic: string) => {
  const result = await getKnowledge.run({ topic }, ctx);
  if (!result.ok) throw new Error(result.error);
  return result.content;
};

describe('traffic knowledge', () => {
  it('carries the phases, the matrix and the German strings', async () => {
    const text = await load('traffic');
    expect(text).toContain('Sicherheitszone');
    expect(text).toContain('Scope');
    expect(text).toContain('simple intersection');
    expect(text).toContain('red-yellow');
    expect(text).toContain('Table 3');
    expect(text).toContain('Gruen in');
    expect(text).toContain('conflict matrix');
    expect(text).toContain('tone()');
  });

  it('ships the three playbooks', async () => {
    expect(await load('design-circuit')).toContain('plan');
    expect(await load('write-firmware')).toContain('millis()');
    expect(await load('verify-build')).toContain('expect_serial');
  });
});
