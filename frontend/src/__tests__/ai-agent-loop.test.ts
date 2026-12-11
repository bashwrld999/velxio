import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

vi.mock('../ai/prompt', () => ({
  buildSystemPrompt: () => 'system',
  buildProviderMessages: (messages: Array<{ role: string; text: string }>) =>
    messages.map((message) => ({ role: message.role, content: message.text })),
}));

vi.mock('../ai/tools', () => ({
  toolDefinitions: () => [],
  executeTool: vi.fn(),
}));

import { runAiTurn } from '../ai/agent';

const provider = { mode: 'server' as const, baseUrl: '', model: '', apiKey: '' };

describe('runAiTurn', () => {
  it('runs a tool and records the trace on the private message', async () => {
    const doc = new Y.Doc();
    const changes: unknown[] = [];
    let request = 0;
    const stream = async function* () {
      request++;
      if (request === 1) {
        yield { content: 'Reading… ' };
        yield {
          toolCalls: [
            {
              index: 0,
              id: 'c1',
              name: 'read_file',
              arguments: '{"path":"sketch.ino"}',
            },
          ],
        };
      } else {
        yield { content: 'Done.' };
        yield { done: true };
      }
    };
    const execute = vi.fn(async () => ({
      ok: true as const,
      content: 'void setup(){}',
      summary: 'read sketch.ino',
    }));

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'Alice',
      prompt: 'read it',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: (next) => changes.push(next),
      stream: stream as never,
      execute: execute as never,
    });

    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(messages[1].text).toContain('Done.');
    expect(messages[1].tools).toEqual([
      { name: 'read_file', summary: 'read sketch.ino', ok: true },
    ]);
    expect(messages[1].status).toBe('done');
    expect(changes.length).toBeGreaterThan(1);
  });

  it('leaves the layout alone after a turn that changed the circuit', async () => {
    const doc = new Y.Doc();
    let request = 0;
    const stream = async function* () {
      request++;
      if (request === 1) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: 'c1',
              name: 'add_component',
              arguments: '{"metadata_id":"led"}',
            },
          ],
        };
      } else {
        yield { done: true };
      }
    };
    const execute = vi.fn(async (name: string) => ({
      ok: true as const,
      content: '{}',
      summary: name === 'tidy_circuit' ? 'tidied 1 parts' : 'added LED',
    }));

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'add a led',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
    });

    expect(execute).toHaveBeenCalledWith('add_component', expect.any(String), expect.anything());
    expect(execute).not.toHaveBeenCalledWith(
      'tidy_circuit',
      expect.anything(),
      expect.anything(),
    );
    expect(messages[1].tools.map((tool) => tool.name)).toEqual(['add_component']);
  });

  it('sends the model back when wiring is still incomplete', async () => {
    const doc = new Y.Doc();
    let request = 0;
    const stream = async function* () {
      request++;
      if (request === 1) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: 'c1',
              name: 'add_component',
              arguments: '{"metadata_id":"led"}',
            },
          ],
        };
      } else if (request === 2) {
        yield { content: 'Done.' };
      } else {
        yield { content: 'Wired it.' };
        yield { done: true };
      }
    };
    const execute = vi.fn(async (name: string) => {
      if (name === 'check_wiring') {
        return {
          ok: true as const,
          content: JSON.stringify({
            complete: false,
            next_actions: ['Wire every unconnected part: led_1 (led).'],
          }),
          summary: 'wiring incomplete',
        };
      }
      return { ok: true as const, content: '{}', summary: name };
    });

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'add a led',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
    });

    // Four nudges at most, then the turn is accepted (no infinite loop).
    expect(request).toBe(6);
    expect(execute).toHaveBeenCalledWith('check_wiring', '{}', expect.anything());
    expect(messages[1].text).toContain('Wired it.');
  });

  it('stops a repeated inspection that never changes the state', async () => {
    const doc = new Y.Doc();
    let request = 0;
    const stream = async function* () {
      request++;
      yield {
        toolCalls: [
          {
            index: 0,
            id: `c${request}`,
            name: 'check_wiring',
            arguments: '{}',
          },
        ],
      };
    };
    const execute = vi.fn(async () => ({
      ok: true as const,
      content: '{}',
      summary: 'wiring complete',
    }));

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'check',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
    });

    // The third identical call is refused before it runs.
    expect(request).toBe(3);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(messages[1].text).toContain('three times');
  });

  it('keeps partial text and marks the turn stopped on abort', async () => {
    const doc = new Y.Doc();
    const controller = new AbortController();
    const stream = async function* () {
      yield { content: 'partial' };
      controller.abort();
      yield { content: ' ignored' };
    };

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'go',
      messages: [],
      provider,
      signal: controller.signal,
      onChange: () => {},
      stream: stream as never,
    });

    expect(messages[1].status).toBe('stopped');
    expect(messages[1].text).toBe('partial');
  });

  it('turns a provider error into an error bubble', async () => {
    const doc = new Y.Doc();
    const stream = async function* () {
      yield { content: '' };
      throw new Error('401 bad key');
    };

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'go',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
    });

    expect(messages[1].status).toBe('error');
    expect(messages[1].text).toContain('401 bad key');
  });
});
