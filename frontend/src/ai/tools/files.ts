/**
 * File tools for the AI panel.
 *
 * The Yjs document is the source of truth, exactly as it is for Monaco's
 * collab binding: an edit made here is a normal remote edit for every other
 * collaborator, and a human typing at the same time is merged rather than
 * overwritten.
 */

import * as Y from 'yjs';
import { MAP_FILE_META, MAP_FILE_TEXTS, type CollabFileMeta } from '../../collab/docSchema';
import {
  argBoolean,
  argNumber,
  argString,
  fail,
  ok,
  type AgentTool,
  type ToolResult,
} from './types';

const MAX_READ_LINES = 400;
const MAX_WRITE_CHARS = 128_000;
const MAX_SEARCH_MATCHES = 40;
const MAX_SEARCH_LINE = 300;

interface ResolvedFile {
  id: string;
  meta: CollabFileMeta;
  text: Y.Text;
}

function allFiles(doc: Y.Doc): ResolvedFile[] {
  const meta = doc.getMap<string>(MAP_FILE_META);
  const texts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
  const files: ResolvedFile[] = [];
  for (const [id, raw] of meta.entries()) {
    const text = texts.get(id);
    if (!text) continue;
    try {
      const parsed = JSON.parse(raw) as CollabFileMeta;
      if (parsed && typeof parsed.name === 'string') {
        files.push({ id, meta: parsed, text });
      }
    } catch {
      // Ignore a malformed metadata entry rather than failing the tool.
    }
  }
  return files.sort((a, b) => a.meta.name.localeCompare(b.meta.name));
}

function currentNames(doc: Y.Doc): string {
  const names = allFiles(doc).map((file) => file.meta.name);
  return names.length ? names.join(', ') : '(no files)';
}

function notFound(path: string, doc: Y.Doc): ToolResult {
  return fail(`File "${path}" not found. Current files: ${currentNames(doc)}.`);
}

function resolve(doc: Y.Doc, path: string, groupId: string): ResolvedFile | null {
  const wanted = path.trim().replace(/^\.?\//, '');
  if (!wanted) return null;
  const files = allFiles(doc);
  const exact = files.filter((file) => file.meta.name === wanted || file.id === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    return exact.find((file) => file.meta.groupId === groupId) ?? exact[0];
  }
  const insensitive = files.filter(
    (file) => file.meta.name.toLowerCase() === wanted.toLowerCase(),
  );
  if (insensitive.length === 1) return insensitive[0];
  if (insensitive.length > 1) {
    return insensitive.find((file) => file.meta.groupId === groupId) ?? insensitive[0];
  }
  return null;
}

function occurrences(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  if (!needle) return positions;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    positions.push(index);
    index = haystack.indexOf(needle, index + needle.length);
  }
  return positions;
}

function validName(path: string): boolean {
  const name = path.trim();
  return (
    name.length > 0 &&
    name.length <= 120 &&
    !name.includes('..') &&
    !name.includes('/') &&
    !name.includes('\\')
  );
}

/**
 * Replace a Y.Text's content by changing only the differing middle. A
 * whole-document delete+insert makes Monaco apply two intermediate states
 * (empty, then full) for one edit; a prefix/suffix diff keeps the delta small
 * and the editor stable.
 */
function replaceText(text: Y.Text, content: string, doc: Y.Doc): void {
  const current = text.toString();
  if (current === content) return;

  let start = 0;
  const shared = Math.min(current.length, content.length);
  while (start < shared && current[start] === content[start]) start += 1;

  let oldEnd = current.length;
  let newEnd = content.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    current[oldEnd - 1] === content[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  doc.transact(() => {
    if (oldEnd > start) text.delete(start, oldEnd - start);
    if (newEnd > start) text.insert(start, content.slice(start, newEnd));
  });
}

export const fileTools: AgentTool[] = [
  {
    name: 'list_files',
    description: 'List every source file in the shared project with its size in characters.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, ctx) {
      const files = allFiles(ctx.doc).map((file) => ({
        name: file.meta.name,
        size: file.text.length,
      }));
      return ok(JSON.stringify({ files }), `listed ${files.length} files`);
    },
  },
  {
    name: 'read_file',
    description:
      'Read a source file with 1-based line numbers. Use start_line/max_lines for a window.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File name, e.g. sketch.ino' },
        start_line: { type: 'number', description: 'First line to return (1-based, default 1)' },
        max_lines: {
          type: 'number',
          description: `How many lines to return (default ${MAX_READ_LINES}, max ${MAX_READ_LINES})`,
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const path = argString(args, 'path');
      if (!path) return fail('path is required.');
      const file = resolve(ctx.doc, path, ctx.groupId);
      if (!file) return notFound(path, ctx.doc);

      const start = Math.max(1, Math.floor(argNumber(args, 'start_line') ?? 1));
      const requested = Math.floor(argNumber(args, 'max_lines') ?? MAX_READ_LINES);
      const count = Math.max(1, Math.min(MAX_READ_LINES, requested));
      const lines = file.text.toString().split('\n');
      const slice = lines.slice(start - 1, start - 1 + count);
      const body = slice
        .map((line, index) => `${start + index}: ${line}`)
        .join('\n');
      const suffix =
        start - 1 + slice.length < lines.length
          ? `\n… ${lines.length - (start - 1 + slice.length)} more lines (use start_line to continue)`
          : '';
      return ok(
        `File: ${file.meta.name}\n${body}${suffix}`,
        `read ${file.meta.name}`,
      );
    },
  },
  {
    name: 'write_file',
    description:
      'Create a file or replace its whole content. Prefer edit_file when changing part of an existing file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File name, e.g. sketch.ino' },
        content: { type: 'string', description: 'The complete new file content' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const path = argString(args, 'path');
      const content = argString(args, 'content');
      if (!path || content === null) return fail('path and content are required.');
      if (!validName(path)) return fail('Use a plain file name without slashes.');
      if (content.length > MAX_WRITE_CHARS) {
        return fail(`Refusing to write more than ${MAX_WRITE_CHARS} characters.`);
      }

      const existing = resolve(ctx.doc, path, ctx.groupId);
      if (existing) {
        replaceText(existing.text, content, ctx.doc);
        return ok(
          JSON.stringify({ path: existing.meta.name, size: content.length }),
          `wrote ${existing.meta.name}`,
        );
      }

      const id = `file_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      const order =
        Math.max(-1, ...allFiles(ctx.doc).map((file) => file.meta.order ?? 0)) + 1;
      ctx.doc.transact(() => {
        ctx.doc
          .getMap<string>(MAP_FILE_META)
          .set(id, JSON.stringify({ name: path.trim(), groupId: ctx.groupId, order }));
        const text = new Y.Text();
        if (content) text.insert(0, content);
        ctx.doc.getMap<Y.Text>(MAP_FILE_TEXTS).set(id, text);
      });
      return ok(
        JSON.stringify({ path: path.trim(), size: content.length, created: true }),
        `created ${path.trim()}`,
      );
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace an exact piece of text in one file. old_text must match exactly; if it is ambiguous pass replace_all.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_text: { type: 'string', description: 'Exact text to replace' },
        new_text: { type: 'string', description: 'Replacement text' },
        replace_all: {
          type: 'boolean',
          description: 'Replace every occurrence instead of requiring a unique match',
        },
      },
      required: ['path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const path = argString(args, 'path');
      const oldText = argString(args, 'old_text');
      const newText = argString(args, 'new_text');
      if (!path || !oldText || newText === null) {
        return fail('path, old_text and new_text are required.');
      }
      if (oldText.length > MAX_WRITE_CHARS || newText.length > MAX_WRITE_CHARS) {
        return fail('The edit is too large.');
      }
      const file = resolve(ctx.doc, path, ctx.groupId);
      if (!file) return notFound(path, ctx.doc);

      const content = file.text.toString();
      const positions = occurrences(content, oldText);
      if (positions.length === 0) {
        return fail(
          `old_text was not found in ${file.meta.name}. Read the file again; a human may have edited it.`,
        );
      }
      if (positions.length > 1 && !argBoolean(args, 'replace_all')) {
        return fail(
          `old_text appears ${positions.length} times in ${file.meta.name}. Include more surrounding text or pass replace_all:true.`,
        );
      }

      ctx.doc.transact(() => {
        for (const index of [...positions].reverse()) {
          file.text.delete(index, oldText.length);
          file.text.insert(index, newText);
        }
      });
      return ok(
        JSON.stringify({ path: file.meta.name, replacements: positions.length }),
        `edited ${file.meta.name}`,
      );
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a source file from the shared project.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const path = argString(args, 'path');
      if (!path) return fail('path is required.');
      const file = resolve(ctx.doc, path, ctx.groupId);
      if (!file) return notFound(path, ctx.doc);
      ctx.doc.transact(() => {
        ctx.doc.getMap<Y.Text>(MAP_FILE_TEXTS).delete(file.id);
        ctx.doc.getMap<string>(MAP_FILE_META).delete(file.id);
      });
      return ok(JSON.stringify({ deleted: file.meta.name }), `deleted ${file.meta.name}`);
    },
  },
  {
    name: 'search_files',
    description:
      'Search every source file. Returns up to 40 matching lines as name:line: text. Use regex:true for a regular expression.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        regex: { type: 'boolean' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const query = argString(args, 'query');
      if (!query) return fail('query is required.');
      let matcher: (line: string) => boolean;
      if (argBoolean(args, 'regex')) {
        let expression: RegExp;
        try {
          expression = new RegExp(query, 'i');
        } catch (error) {
          return fail(`Invalid regular expression: ${(error as Error).message}`);
        }
        matcher = (line) => expression.test(line);
      } else {
        const needle = query.toLowerCase();
        matcher = (line) => line.toLowerCase().includes(needle);
      }

      const hits: string[] = [];
      for (const file of allFiles(ctx.doc)) {
        const lines = file.text.toString().split('\n');
        for (let index = 0; index < lines.length; index++) {
          if (!matcher(lines[index])) continue;
          hits.push(`${file.meta.name}:${index + 1}: ${lines[index].slice(0, MAX_SEARCH_LINE)}`);
          if (hits.length >= MAX_SEARCH_MATCHES) {
            return ok(hits.join('\n'), `found ${hits.length}+ matches`);
          }
        }
      }
      return ok(
        hits.length ? hits.join('\n') : 'No matches.',
        `found ${hits.length} matches`,
      );
    },
  },
];
