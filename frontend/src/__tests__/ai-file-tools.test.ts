import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { fileTools } from '../ai/tools/files';

function docWith(files: Record<string, string>): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    const meta = doc.getMap<string>('fileMeta');
    const texts = doc.getMap<Y.Text>('fileTexts');
    let order = 0;
    for (const [name, content] of Object.entries(files)) {
      const id = `f_${name}`;
      meta.set(id, JSON.stringify({ name, groupId: 'g1', order: order++ }));
      const text = new Y.Text();
      text.insert(0, content);
      texts.set(id, text);
    }
  });
  return doc;
}

const run = (name: string, args: unknown, doc: Y.Doc) =>
  fileTools.find((tool) => tool.name === name)!.run(args, {
    doc,
    groupId: 'g1',
    projectId: 'p1',
  });

const textOf = (doc: Y.Doc, name: string) => {
  const meta = doc.getMap<string>('fileMeta');
  const id = [...meta.entries()].find(([, raw]) => JSON.parse(raw).name === name)![0];
  return doc.getMap<Y.Text>('fileTexts').get(id)!.toString();
};

describe('file tools', () => {
  it('lists and reads files', async () => {
    const doc = docWith({ 'sketch.ino': 'void setup() {}\nvoid loop() {}\n' });
    const list = await run('list_files', {}, doc);
    expect(list.ok && list.content).toContain('sketch.ino');
    const read = await run('read_file', { path: 'sketch.ino', max_lines: 1 }, doc);
    expect(read.ok && read.content).toContain('void setup()');
    expect(read.ok && read.content).not.toContain('void loop()');
  });

  it('applies a unique edit', async () => {
    const doc = docWith({ 'sketch.ino': 'LED_BUILTIN\nint x = 1;\n' });
    const result = await run(
      'edit_file',
      { path: 'sketch.ino', old_text: 'int x = 1;', new_text: 'int x = 2;' },
      doc,
    );
    expect(result.ok).toBe(true);
    expect(textOf(doc, 'sketch.ino')).toContain('int x = 2;');
  });

  it('refuses an ambiguous edit unless replace_all is set', async () => {
    const doc = docWith({ 'sketch.ino': 'x\nx\n' });
    const refused = await run(
      'edit_file',
      { path: 'sketch.ino', old_text: 'x', new_text: 'y' },
      doc,
    );
    expect(refused.ok).toBe(false);
    expect(textOf(doc, 'sketch.ino')).toBe('x\nx\n');
    const replaced = await run(
      'edit_file',
      { path: 'sketch.ino', old_text: 'x', new_text: 'y', replace_all: true },
      doc,
    );
    expect(replaced.ok).toBe(true);
    expect(textOf(doc, 'sketch.ino')).toBe('y\ny\n');
  });

  it('creates and deletes files in the active group', async () => {
    const doc = docWith({ 'sketch.ino': '' });
    const created = await run('write_file', { path: 'notes.md', content: 'hello' }, doc);
    expect(created.ok).toBe(true);
    expect(textOf(doc, 'notes.md')).toBe('hello');
    const deleted = await run('delete_file', { path: 'notes.md' }, doc);
    expect(deleted.ok).toBe(true);
    const missing = await run('read_file', { path: 'notes.md' }, doc);
    expect(missing.ok).toBe(false);
    expect((missing as { error: string }).error).toContain('sketch.ino');
  });

  it('replaces an existing file without duplicating its content', async () => {
    const doc = docWith({ 'sketch.ino': 'old content\n' });
    const result = await run(
      'write_file',
      { path: 'sketch.ino', content: '// Blink\nvoid setup() {}\n' },
      doc,
    );
    expect(result.ok).toBe(true);
    expect(textOf(doc, 'sketch.ino')).toBe('// Blink\nvoid setup() {}\n');
  });

  it('reports the current files when a path is stale', async () => {
    const doc = docWith({ 'sketch.ino': '' });
    const result = await run('read_file', { path: 'old-name.ino' }, doc);
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('sketch.ino');
  });

  it('searches across files', async () => {
    const doc = docWith({
      'a.ino': 'digitalWrite(13, HIGH)',
      'b.ino': 'delay(500)',
    });
    const result = await run('search_files', { query: 'digitalWrite' }, doc);
    expect(result.ok && result.content).toContain('a.ino:1');
  });
});
