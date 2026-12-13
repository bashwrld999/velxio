import { beforeEach, describe, expect, it, vi } from 'vitest';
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
import { clearUsage, loadUsage } from '../ai/chatStore';
import {
  createBuildPlan,
  loadBuildPlan,
  saveBuildPlan,
} from '../ai/buildPlan';
import { useEditorStore } from '../store/useEditorStore';

const provider = { mode: 'server' as const, baseUrl: '', model: '', apiKey: '' };

beforeEach(() => {
  clearUsage('p1');
});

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
      {
        name: 'read_file',
        summary: 'read sketch.ino',
        ok: true,
        detail: 'void setup(){}',
      },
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

  it('records provider-reported usage on the answer and the project', async () => {
    const doc = new Y.Doc();
    const usage = { prompt: 10, completion: 5, cached: 2, total: 15, estimated: false };
    const stream = async function* () {
      yield { content: 'hi', usage, model: 'deepseek-v4.1-flash' };
      yield { done: true };
    };

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'hi',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
    });

    expect(messages[1].usage).toEqual(usage);
    expect(messages[1].model).toBe('deepseek-v4.1-flash');
    expect(loadUsage('p1').turns).toBe(1);
    expect(loadUsage('p1').lastModel).toBe('deepseek-v4.1-flash');
  });

  it('sums usage across the requests of one turn', async () => {
    const doc = new Y.Doc();
    let request = 0;
    const stream = async function* () {
      request++;
      if (request === 1) {
        yield {
          usage: { prompt: 10, completion: 5, cached: 0, total: 15, estimated: false },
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
        yield {
          content: 'done',
          usage: { prompt: 20, completion: 5, cached: 0, total: 25, estimated: false },
        };
        yield { done: true };
      }
    };
    const execute = vi.fn(async () => ({
      ok: true as const,
      content: 'x',
      summary: 'read',
    }));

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
      execute: execute as never,
    });

    expect(messages[1].usage).toMatchObject({ prompt: 30, completion: 10, total: 40 });
  });

  it('estimates tokens when the provider reports none', async () => {
    const doc = new Y.Doc();
    const stream = async function* () {
      yield { content: 'a short answer' };
      yield { done: true };
    };

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'hello',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
    });

    expect(messages[1].usage?.estimated).toBe(true);
    expect(messages[1].usage?.total).toBeGreaterThan(0);
  });

  it('marks a turn that edited a file as mutated', async () => {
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
              name: 'write_file',
              arguments: '{"path":"sketch.ino","content":"x"}',
            },
          ],
        };
      } else {
        yield { content: 'written' };
        yield { done: true };
      }
    };
    const execute = vi.fn(async () => ({
      ok: true as const,
      content: '{}',
      summary: 'wrote sketch.ino',
    }));

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'write it',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
    });

    expect(messages[1].mutated).toBe(true);
  });

  it('stamps mutated as soon as a mutating tool succeeds', async () => {
    const doc = new Y.Doc();
    let request = 0;
    const snapshots: Array<
      Array<{ role: string; mutated?: boolean; tools: string[] }>
    > = [];
    const stream = async function* () {
      request++;
      if (request === 1) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: 'c1',
              name: 'write_file',
              arguments: '{"path":"sketch.ino","content":"x"}',
            },
          ],
        };
        yield { content: 'written' };
      } else {
        yield { content: 'done' };
        yield { done: true };
      }
    };
    const execute = vi.fn(async () => ({
      ok: true as const,
      content: '{}',
      summary: 'wrote sketch.ino',
    }));

    await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'write it',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: (next) =>
        snapshots.push(
          next.map((message) => ({
            role: message.role,
            mutated: message.mutated,
            tools: message.tools.map((tool) => tool.name),
          })),
        ),
      stream: stream as never,
      execute: execute as never,
    });

    const duringTool = snapshots.find((snapshot) =>
      snapshot.some((message) => message.tools.includes('write_file')),
    );
    expect(duringTool?.find((message) => message.role === 'assistant')?.mutated).toBe(
      true,
    );
  });

  it('journals the file a tool changed so the turn can be reverted', async () => {
    const doc = new Y.Doc();
    useEditorStore.setState({
      activeGroupId: 'g1',
      fileGroups: {
        g1: [{ id: 'f1', name: 'sketch.ino', content: 'old', modified: false }],
      },
      files: [{ id: 'f1', name: 'sketch.ino', content: 'old', modified: false }],
    });
    let request = 0;
    const stream = async function* () {
      request++;
      if (request === 1) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: 'c1',
              name: 'write_file',
              arguments: '{"path":"sketch.ino","content":"new"}',
            },
          ],
        };
      } else {
        yield { content: 'written' };
        yield { done: true };
      }
    };
    const execute = vi.fn(async () => {
      useEditorStore.setState((state) => ({
        files: [{ id: 'f1', name: 'sketch.ino', content: 'new', modified: false }],
        fileGroups: {
          ...state.fileGroups,
          g1: [{ id: 'f1', name: 'sketch.ino', content: 'new', modified: false }],
        },
      }));
      return { ok: true as const, content: '{}', summary: 'wrote sketch.ino' };
    });

    try {
      const messages = await runAiTurn({
        doc,
        projectId: 'p1',
        groupId: 'g1',
        author: 'A',
        prompt: 'write it',
        messages: [],
        provider,
        signal: new AbortController().signal,
        onChange: () => {},
        stream: stream as never,
        execute: execute as never,
      });

      expect(messages[1].journal?.files[0]).toMatchObject({
        action: 'update',
        id: 'f1',
        before: 'old',
      });
    } finally {
      useEditorStore.setState({ fileGroups: {}, files: [] });
    }
  });

  it('does not mark a text-only answer as mutated', async () => {
    const doc = new Y.Doc();
    const stream = async function* () {
      yield { content: 'just talking' };
      yield { done: true };
    };

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'hi',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
    });

    expect(messages[1].mutated).toBeFalsy();
  });

  it('retries without appending another user message', async () => {
    const doc = new Y.Doc();
    const stream = async function* () {
      yield { content: 'again' };
      yield { done: true };
    };
    const history = [
      {
        id: 'u1',
        role: 'user' as const,
        author: 'A',
        text: 'hi',
        ts: 1,
        status: 'done' as const,
        tools: [],
      },
    ];

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: '',
      messages: history,
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      retry: true,
    });

    expect(messages.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(messages).toHaveLength(2);
    expect(messages[1].text).toBe('again');
  });

  it('sends no tools to a model that cannot use them', async () => {
    const doc = new Y.Doc();
    let sent: { tools?: unknown } = {};
    const stream = async function* (request: { tools?: unknown }) {
      sent = request;
      yield { content: 'chat only' };
      yield { done: true };
    };

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'hi',
      messages: [],
      provider: { ...provider, supportsTools: false },
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
    });

    expect(sent.tools).toBeUndefined();
    expect(messages[1].status).toBe('done');
  });

  it('asks for a behaviour assertion after a run', async () => {
    const doc = new Y.Doc();
    let request = 0;
    const sequence = [
      'add_component',
      'compile',
      'verify_circuit',
      'run_simulation',
      null,
      'expect_serial',
      null,
    ];
    const stream = async function* () {
      const name = sequence[request];
      request += 1;
      if (!name) {
        yield { content: 'done' };
        yield { done: true };
        return;
      }
      const args =
        name === 'expect_serial'
          ? '{"pattern":"LED 1","timeout_ms":0}'
          : '{}';
      yield {
        toolCalls: [{ index: 0, id: `c${request}`, name, arguments: args }],
      };
    };
    const execute = vi.fn(async (name: string) => {
      if (name === 'check_wiring') {
        return { ok: true as const, content: '{"complete":true}', summary: 'wiring' };
      }
      if (name === 'compile') {
        return { ok: true as const, content: '{"success":true}', summary: 'compiled' };
      }
      if (name === 'verify_circuit') {
        return { ok: true as const, content: '{"available":true,"errors":[]}', summary: 'verified' };
      }
      if (name === 'run_simulation') {
        return {
          ok: true as const,
          content: '{"running":true,"serial_length":12,"serial_output":"LED 1 ON"}',
          summary: 'running',
        };
      }
      if (name === 'expect_serial') {
        return {
          ok: true as const,
          content: '{"matched":true,"serial_length":12}',
          summary: 'matched',
        };
      }
      return { ok: true as const, content: '{}', summary: name };
    });

    const messages = await runAiTurn({
      doc,
      projectId: 'p1',
      groupId: 'g1',
      author: 'A',
      prompt: 'blink it',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
    });

    expect(execute).toHaveBeenCalledWith(
      'expect_serial',
      expect.stringContaining('LED 1'),
      expect.anything(),
    );
    expect(messages[1].text).toContain('done');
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

describe('runAiTurn context budget', () => {
  it('trims old tool results during a long turn', async () => {
    const requests: Array<Array<{ role: string; content: unknown }>> = [];
    let call = 0;
    const stream = async function* (options: {
      messages: Array<{ role: string; content: unknown }>;
    }) {
      requests.push(options.messages);
      call += 1;
      if (call <= 26) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: `c${call}`,
              name: 'read_file',
              arguments: JSON.stringify({ path: `f${call}.ino` }),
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
      content: 'x'.repeat(2000),
      summary: 'read',
    }));

    await runAiTurn({
      doc: new Y.Doc(),
      projectId: 'p1',
      groupId: 'g1',
      author: 'Alice',
      prompt: 'read many files',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
    });

    const last = requests.at(-1)!;
    const tools = last.filter((message) => message.role === 'tool');
    expect(tools).toHaveLength(26);
    expect(String(tools[0]!.content).length).toBeLessThan(500);
    expect(String(tools.at(-1)!.content).length).toBe(2000);
  });
});

describe('runAiTurn with a build plan', () => {
  const runWith = (stream: unknown, execute: unknown, plan = createBuildPlan('p1', 'Intersection')) =>
    runAiTurn({
      doc: new Y.Doc(),
      projectId: 'p1',
      groupId: 'g1',
      author: 'Alice',
      prompt: 'continue',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
      plan,
    });

  it('stops a stage after three gate failures', async () => {
    saveBuildPlan(createBuildPlan('p1', 'Intersection'));
    const names = ['verify_circuit', 'check_wiring', 'compile'];
    let request = 0;
    const stream = async function* () {
      request += 1;
      if (request <= names.length) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: `c${request}`,
              name: names[request - 1],
              arguments: '{}',
            },
          ],
        };
      } else {
        yield { content: 'Done.' };
      }
    };
    const execute = vi.fn(async () => ({
      ok: false as const,
      error: 'electrical error',
    }));

    const messages = await runWith(stream, execute);
    expect(messages.at(-1)!.text).toContain('failed three times');
  });

  it('resets the simulation speed before finishing', async () => {
    const calls: string[] = [];
    let request = 0;
    const stream = async function* () {
      request += 1;
      if (request === 1) {
        yield {
          toolCalls: [
            {
              index: 0,
              id: 'c1',
              name: 'set_simulation_speed',
              arguments: '{"speed":10}',
            },
          ],
        };
      } else {
        yield { content: 'Done.' };
      }
    };
    const execute = vi.fn(async (name: string, args: string) => {
      calls.push(`${name} ${args}`);
      if (name === 'set_simulation_speed' && args.includes('10')) {
        return { ok: true as const, content: '{"speed":10}', summary: 'speed 10x' };
      }
      return { ok: true as const, content: '{"speed":1}', summary: 'speed 1x' };
    });

    await runWith(stream, execute);
    expect(calls.at(-1)).toBe('set_simulation_speed {"speed":1}');
  });
});

describe('runAiTurn plan freshness', () => {
  it('does not resurrect a stale plan snapshot when a gate fails', async () => {
    const advanced = createBuildPlan('p1', 'Intersection');
    advanced.stages[0]!.status = 'done';
    advanced.stages[1]!.status = 'active';
    saveBuildPlan(advanced);
    const stale = createBuildPlan('p1', 'Intersection');

    let request = 0;
    const stream = async function* () {
      request += 1;
      if (request === 1) {
        yield {
          toolCalls: [
            { index: 0, id: 'c1', name: 'verify_circuit', arguments: '{}' },
          ],
        };
      } else {
        yield { content: 'Done.' };
      }
    };
    const execute = vi.fn(async () => ({
      ok: false as const,
      error: 'electrical error',
    }));

    await runAiTurn({
      doc: new Y.Doc(),
      projectId: 'p1',
      groupId: 'g1',
      author: 'Alice',
      prompt: 'continue',
      messages: [],
      provider,
      signal: new AbortController().signal,
      onChange: () => {},
      stream: stream as never,
      execute: execute as never,
      plan: stale,
    });

    const stored = loadBuildPlan('p1')!;
    expect(stored.stages[0]!.status).toBe('done');
    expect(stored.stages[1]!.attempts).toBe(1);
  });
});
