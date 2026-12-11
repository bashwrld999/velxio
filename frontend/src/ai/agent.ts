/**
 * One AI turn, run in the panel's browser tab.
 *
 * The conversation is private to this browser; only the tool edits reach the
 * shared document. The loop is deliberately simple: stream, run the requested
 * tools in order, repeat until the model answers without tool calls or the
 * step cap is reached.
 */

import type * as Y from 'yjs';
import { getSessionId, trimMessages } from './chatStore';
import { buildProviderMessages, buildSystemPrompt } from './prompt';
import { streamCompletion } from './provider';
import { executeTool, toolDefinitions } from './tools';
import type {
  ProviderMessage,
  ProviderSettings,
  StoredChatMessage,
  ToolTrace,
} from './types';

export interface RunTurnOptions {
  doc: Y.Doc;
  projectId: string;
  groupId: string;
  author: string;
  prompt: string;
  messages: StoredChatMessage[];
  provider: ProviderSettings;
  signal: AbortSignal;
  onChange: (messages: StoredChatMessage[]) => void;
  stream?: typeof streamCompletion;
  execute?: typeof executeTool;
}

const MAX_STEPS = 30;
const FLUSH_MS = 80;
const MAX_GATE_NUDGES = 2;

/** Tools that change the circuit. A turn that used one must end with a
 *  passing wiring audit and a compile before it can stop. */
const CIRCUIT_MUTATIONS = new Set([
  'add_board',
  'add_component',
  'build_circuit',
  'remove_component',
  'set_component_property',
  'connect_pins',
  'remove_wire',
]);

/** Tools that change source files; a turn that used one should compile when
 *  a board exists. */
const FILE_MUTATIONS = new Set(['write_file', 'edit_file', 'delete_file']);

function newId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

interface PendingCall {
  id: string;
  name: string;
  arguments: string;
}

export async function runAiTurn(options: RunTurnOptions): Promise<StoredChatMessage[]> {
  const stream = options.stream ?? streamCompletion;
  const execute = options.execute ?? executeTool;
  const messages: StoredChatMessage[] = [...options.messages];

  const userMessage: StoredChatMessage = {
    id: newId('user'),
    role: 'user',
    author: options.author || 'You',
    text: options.prompt.trim(),
    ts: Date.now(),
    status: 'done',
    tools: [],
  };
  const assistant: StoredChatMessage = {
    id: newId('assistant'),
    role: 'assistant',
    author: 'Velxio AI',
    text: '',
    ts: Date.now(),
    status: 'streaming',
    tools: [],
  };
  messages.push(userMessage, assistant);

  const emit = () => options.onChange(trimMessages([...messages]));
  emit();

  const conversation: ProviderMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    ...buildProviderMessages(messages.filter((message) => message.id !== assistant.id)),
  ];

  const providerOverride =
    options.provider.mode === 'custom'
      ? {
          base_url: options.provider.baseUrl,
          model: options.provider.model,
          api_key: options.provider.apiKey,
        }
      : undefined;

  let circuitChanged = false;
  let filesChanged = false;
  let compiledSinceChange = false;
  let verifiedSinceChange = false;
  let lastCompileError: string | null = null;
  let gateNudges = 0;

  const parse = (value: string): Record<string, unknown> | null => {
    try {
      const data = JSON.parse(value);
      return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  /** The live canvas is the source of truth: refuse to let the model stop
   *  after a partial build, whatever its prose claims. Mirrors the stage gate
   *  in CircuitMuse's chat service. */
  const completionNudge = async (): Promise<string | null> => {
    const ctx = { doc: options.doc, groupId: options.groupId };
    if (circuitChanged) {
      const wiring = await execute('check_wiring', '{}', ctx);
      if (wiring.ok) {
        const report = parse(wiring.content);
        if (report?.complete === false) {
          const actions = Array.isArray(report.next_actions)
            ? report.next_actions.join(' ')
            : 'Call check_wiring for the full list.';
          return `The circuit is not finished. ${actions} Wire every listed pin, then compile.`;
        }
      }
    }

    if (!circuitChanged && !filesChanged) return null;
    if (compiledSinceChange) {
      if (circuitChanged && !verifiedSinceChange) {
        return 'The firmware compiled. Call verify_circuit and fix any electrical errors before reporting completion.';
      }
      return null;
    }

    const snapshot = await execute('read_circuit', '{}', ctx);
    if (!snapshot.ok) return null;
    const data = parse(snapshot.content);
    const boards = Array.isArray(data?.boards) ? data.boards : [];
    if (boards.length === 0) return null;
    if (lastCompileError) {
      return `The last compile failed: ${lastCompileError.slice(
        0,
        400,
      )}. Fix the reported error with edit_file and call compile again.`;
    }
    return 'The circuit or code changed but the firmware has not been compiled. Call compile now and fix any errors before reporting completion.';
  };

  let lastFlush = 0;
  const flush = (force = false) => {
    const now = Date.now();
    if (!force && now - lastFlush < FLUSH_MS) return;
    lastFlush = now;
    emit();
  };

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const pending = new Map<number, PendingCall>();
      let content = '';

      for await (const delta of stream(
        {
          messages: conversation,
          tools: toolDefinitions(),
          session_id: getSessionId(options.projectId),
          // Lower temperature keeps tool-call arguments predictable, which
          // means fewer failed tools and fewer round trips.
          temperature: 0.2,
          provider: providerOverride,
        },
        options.signal,
      )) {
        if (options.signal.aborted) break;
        if (delta.content) {
          content += delta.content;
          assistant.text += delta.content;
          flush();
        }
        for (const fragment of delta.toolCalls ?? []) {
          const current =
            pending.get(fragment.index) ?? { id: '', name: '', arguments: '' };
          if (fragment.id) current.id = fragment.id;
          if (fragment.name) current.name = fragment.name;
          if (fragment.arguments) current.arguments += fragment.arguments;
          pending.set(fragment.index, current);
        }
        if (delta.done) break;
      }

      if (options.signal.aborted) {
        assistant.status = 'stopped';
        break;
      }

      const calls = [...pending.values()].filter((call) => call.name);
      if (calls.length === 0) {
        if (gateNudges < MAX_GATE_NUDGES) {
          const nudge = await completionNudge();
          if (options.signal.aborted) {
            assistant.status = 'stopped';
            break;
          }
          if (nudge) {
            gateNudges += 1;
            conversation.push({ role: 'user', content: nudge });
            flush(true);
            continue;
          }
        }
        assistant.status = 'done';
        break;
      }

      for (const call of calls) {
        if (!call.id) call.id = newId('call');
      }
      conversation.push({
        role: 'assistant',
        content: content || null,
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      });

      for (const call of calls) {
        const result = await execute(call.name, call.arguments, {
          doc: options.doc,
          groupId: options.groupId,
        });
        const trace: ToolTrace = {
          name: call.name,
          summary: result.ok ? result.summary : result.error,
          ok: result.ok,
        };
        assistant.tools.push(trace);
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: result.ok ? result.content : result.error,
        });
        if (result.ok) {
          if (CIRCUIT_MUTATIONS.has(call.name)) {
            circuitChanged = true;
            compiledSinceChange = false;
            verifiedSinceChange = false;
            lastCompileError = null;
          }
          if (FILE_MUTATIONS.has(call.name)) {
            filesChanged = true;
            compiledSinceChange = false;
            lastCompileError = null;
          }
          if (call.name === 'compile') {
            const compiled = parse(result.content);
            if (compiled?.success === true) {
              compiledSinceChange = true;
              lastCompileError = null;
            } else if (compiled?.success === false) {
              lastCompileError =
                String(compiled.stderr ?? compiled.stdout ?? '').trim() ||
                'the compiler reported an error';
            }
          }
          if (call.name === 'verify_circuit') {
            if (parse(result.content)?.available === true) verifiedSinceChange = true;
          }
        }
        flush(true);
      }

      if (step === MAX_STEPS - 1) {
        assistant.text += '\n\n(Stopped after the maximum number of tool steps.)';
        assistant.status = 'done';
      }
    }

    // The canvas places parts as they are added, so the circuit keeps the
    // layout the model built. No automatic tidy: re-packing the whole canvas
    // after every turn moved parts the user (or the model) had already put
    // where they wanted them.
  } catch (error) {
    if (options.signal.aborted) {
      assistant.status = 'stopped';
    } else {
      assistant.status = 'error';
      assistant.text += `\n\n[AI error: ${
        error instanceof Error ? error.message : String(error)
      }]`;
    }
  } finally {
    if (assistant.status === 'streaming') {
      assistant.status = options.signal.aborted ? 'stopped' : 'done';
    }
    emit();
  }

  return messages;
}
