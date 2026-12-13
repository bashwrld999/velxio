/**
 * One AI turn, run in the panel's browser tab.
 *
 * The conversation is private to this browser; only the tool edits reach the
 * shared document. The loop is deliberately simple: stream, run the requested
 * tools in order, repeat until the model answers without tool calls or the
 * step cap is reached.
 */

import type * as Y from 'yjs';
import { addTurnUsage, getSessionId, trimMessages } from './chatStore';
import {
  CIRCUIT_MUTATION_TOOLS,
  FILE_MUTATION_TOOLS,
  PROJECT_MUTATION_TOOLS,
} from './mutationTools';
import {
  captureTurnState,
  diffTurnState,
  hasJournalChanges,
  mergeTurnJournal,
  trimTurnJournal,
} from './turnJournal';
import {
  currentStage,
  loadBuildPlan,
  recordStageAttempt,
  saveBuildPlan,
  stageExhausted,
} from './buildPlan';
import { compactConversation } from './contextBudget';
import { stepsForTurn } from './staged';
import { buildProviderMessages, buildSystemPrompt } from './prompt';
import { streamCompletion } from './provider';
import { executeTool, toolDefinitions } from './tools';
import type { BuildPlan } from './buildPlan';
import type {
  ProviderMessage,
  ProviderSettings,
  StoredChatMessage,
  ToolTrace,
  TurnJournal,
  Usage,
} from './types';

export interface RunTurnOptions {
  doc: Y.Doc;
  projectId: string;
  groupId: string;
  author: string;
  prompt: string;
  messages: StoredChatMessage[];
  provider: ProviderSettings;
  /** Re-run the last user prompt without appending another user message. */
  retry?: boolean;
  signal: AbortSignal;
  onChange: (messages: StoredChatMessage[]) => void;
  stream?: typeof streamCompletion;
  execute?: typeof executeTool;
  /** The project's build plan; a plan-driven turn gets more tool steps. */
  plan?: BuildPlan | null;
  /** Override the step budget (tests, debugging). */
  maxSteps?: number;
}

const FLUSH_MS = 80;
const MAX_GATE_NUDGES = 4;

/** Tools whose failure is a stage gate failure. */
const GATE_TOOLS = new Set(['compile', 'verify_circuit', 'check_wiring']);

/** Inspection tools whose repetition without a state change is a loop. */
const REPEAT_SENSITIVE = new Set([
  'check_wiring',
  'verify_circuit',
  'compile',
  'run_simulation',
  'get_simulation_output',
  'expect_serial',
]);

/** Tools whose result describes the state, for the repeat guard. */
const INSPECTION_TOOLS = new Set([
  ...REPEAT_SENSITIVE,
  'read_circuit',
  'read_file',
  'list_files',
  'search_files',
  'read_pins',
]);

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
  if (options.retry) {
    messages.push(assistant);
  } else {
    messages.push(userMessage, assistant);
  }

  const emit = () => options.onChange(trimMessages([...messages]));
  emit();

  const conversation: ProviderMessage[] = [
    { role: 'system', content: buildSystemPrompt(options.plan) },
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
  let mutated = false;
  const turnUsage: Usage = {
    prompt: 0,
    completion: 0,
    cached: 0,
    total: 0,
    estimated: false,
  };
  let lastRequestUsage: Usage | null = null;
  const journal: TurnJournal = { files: [], circuit: [] };
  const journaledTools = new Set([...PROJECT_MUTATION_TOOLS, 'tidy_circuit']);
  let compiledSinceChange = false;
  let verifiedSinceChange = false;
  let ranSinceChange = false;
  let assertedSinceChange = false;
  let serialLength = 0;
  let lastCompileError: string | null = null;
  let gateNudges = 0;
  let stateVersion = 0;
  const callCounts = new Map<string, number>();
  let plan = options.plan ?? null;
  let stageExhaustedFlag = false;
  let speedChanged = false;
  const maxSteps = options.maxSteps ?? stepsForTurn(plan);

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
    const ctx = {
      doc: options.doc,
      groupId: options.groupId,
      projectId: options.projectId,
    };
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
      if (circuitChanged && !ranSinceChange) {
        return 'The firmware compiled and verified. Call run_simulation with observe_ms and compare the serial output with what the user asked for before reporting completion.';
      }
      if (circuitChanged && ranSinceChange && serialLength === 0 && !assertedSinceChange) {
        return 'The simulation ran but produced no serial output, so the behaviour cannot be checked. Add Serial.begin and a Serial.print that reports the measured state, compile again, run, and read the output.';
      }
      if (circuitChanged && ranSinceChange && !assertedSinceChange) {
        return 'The simulation ran but the output has not been checked. Call expect_serial with the text the user expects, or read_pins for the pin that should change, before reporting completion.';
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
    const tools =
      options.provider.supportsTools === false ? undefined : toolDefinitions();

    for (let step = 0; step < maxSteps; step++) {
      const pending = new Map<number, PendingCall>();
      let content = '';
      let requestUsage: Usage | null = null;

      for await (const delta of stream(
        {
          messages: compactConversation(conversation),
          tools,
          session_id: getSessionId(options.projectId),
          // Lower temperature keeps tool-call arguments predictable, which
          // means fewer failed tools and fewer round trips.
          temperature: 0.2,
          model: options.provider.model || undefined,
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
        if (delta.usage) requestUsage = delta.usage;
        if (delta.model && !assistant.model) assistant.model = delta.model;
        if (delta.done) break;
      }

      if (requestUsage) {
        turnUsage.prompt += requestUsage.prompt;
        turnUsage.completion += requestUsage.completion;
        turnUsage.cached += requestUsage.cached;
        turnUsage.total += requestUsage.total;
        lastRequestUsage = requestUsage;
      }

      if (options.signal.aborted) {
        assistant.status = 'stopped';
        break;
      }

      const calls = [...pending.values()].filter((call) => call.name);
      if (calls.length === 0) {
        if (options.provider.supportsTools !== false && gateNudges < MAX_GATE_NUDGES) {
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

      // Three identical inspections with no circuit/code change in between
      // means the model is looping; stop instead of burning the step budget.
      let repeatedTool: string | null = null;
      for (const call of calls) {
        if (!INSPECTION_TOOLS.has(call.name)) continue;
        const key = REPEAT_SENSITIVE.has(call.name)
          ? `${call.name}@${stateVersion}`
          : `${call.name}:${call.arguments}@${stateVersion}`;
        const count = (callCounts.get(key) ?? 0) + 1;
        callCounts.set(key, count);
        if (count >= 3) repeatedTool = call.name;
      }
      if (repeatedTool) {
        assistant.text += `\n\n(Stopped: ${repeatedTool} was called three times without any circuit or code change.)`;
        assistant.status = 'done';
        break;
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
        const journaled = journaledTools.has(call.name);
        const before = journaled ? captureTurnState(options.groupId) : null;
        const result = await execute(call.name, call.arguments, {
          doc: options.doc,
          groupId: options.groupId,
          projectId: options.projectId,
        });
        if (before) {
          mergeTurnJournal(
            journal,
            diffTurnState(before, captureTurnState(options.groupId), options.groupId),
          );
        }
        const trace: ToolTrace = {
          name: call.name,
          summary: result.ok ? result.summary : result.error,
          ok: result.ok,
          detail: (result.ok ? result.content : result.error).slice(0, 800),
        };
        assistant.tools.push(trace);
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: result.ok ? result.content : result.error,
        });
        if (result.ok) {
          if (call.name === 'set_simulation_speed') {
            const speed = parse(result.content)?.speed;
            if (typeof speed === 'number' && speed !== 1) speedChanged = true;
          }
          if (
            CIRCUIT_MUTATION_TOOLS.has(call.name) ||
            FILE_MUTATION_TOOLS.has(call.name)
          ) {
            mutated = true;
            assistant.mutated = true;
          }
          if (CIRCUIT_MUTATION_TOOLS.has(call.name)) {
            circuitChanged = true;
            compiledSinceChange = false;
            verifiedSinceChange = false;
            ranSinceChange = false;
            assertedSinceChange = false;
            serialLength = 0;
            lastCompileError = null;
            stateVersion += 1;
          }
          if (FILE_MUTATION_TOOLS.has(call.name)) {
            filesChanged = true;
            compiledSinceChange = false;
            ranSinceChange = false;
            assertedSinceChange = false;
            serialLength = 0;
            lastCompileError = null;
            stateVersion += 1;
          }
          if (call.name === 'compile') {
            const compiled = parse(result.content);
            if (compiled?.success === true) {
              compiledSinceChange = true;
              ranSinceChange = false;
              assertedSinceChange = false;
              serialLength = 0;
              lastCompileError = null;
            } else if (compiled?.success === false) {
              lastCompileError =
                String(compiled.stderr ?? compiled.stdout ?? '').trim() ||
                'the compiler reported an error';
            }
          }
          if (call.name === 'verify_circuit') {
            verifiedSinceChange = true;
          }
          if (call.name === 'run_simulation' || call.name === 'get_simulation_output') {
            const run = parse(result.content);
            if (run) {
              ranSinceChange = true;
              serialLength = Number(run.serial_length ?? 0) || 0;
            }
          }
          if (call.name === 'expect_serial' || call.name === 'read_pins') {
            assertedSinceChange = true;
          }
        }
        if (plan && GATE_TOOLS.has(call.name)) {
          const compileFailed =
            call.name === 'compile' &&
            result.ok &&
            parse(result.content)?.success === false;
          if (!result.ok || compileFailed) {
            // update_plan may have advanced the plan during this turn; merge
            // onto the stored copy instead of resurrecting the snapshot.
            plan = loadBuildPlan(options.projectId) ?? plan;
            const stage = currentStage(plan);
            if (stage) {
              plan = recordStageAttempt(plan, stage.id);
              saveBuildPlan(plan);
              if (stageExhausted(plan, stage.id)) {
                assistant.text += `\n\n(Stopped: stage "${stage.title}" failed three times.)`;
                stageExhaustedFlag = true;
              }
            }
          }
        }
        flush(true);
      }

      if (stageExhaustedFlag) {
        assistant.status = 'done';
        break;
      }

      if (step === maxSteps - 1) {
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
    if (speedChanged) {
      try {
        await execute('set_simulation_speed', '{"speed":1}', {
          doc: options.doc,
          groupId: options.groupId,
          projectId: options.projectId,
        });
      } catch {
        // A reset failure must not hide the turn's result.
      }
    }
    if (assistant.status === 'streaming') {
      assistant.status = options.signal.aborted ? 'stopped' : 'done';
    }
    if (turnUsage.total === 0 && assistant.status !== 'error') {
      turnUsage.prompt = Math.ceil(JSON.stringify(conversation).length / 4);
      turnUsage.completion = Math.ceil(assistant.text.length / 4);
      turnUsage.total = turnUsage.prompt + turnUsage.completion;
      turnUsage.estimated = true;
    }
    assistant.mutated = mutated;
    if (hasJournalChanges(journal)) {
      assistant.journal = trimTurnJournal(journal) ?? undefined;
    }
    if (turnUsage.total > 0) {
      assistant.usage = { ...turnUsage };
      addTurnUsage(options.projectId, {
        model: assistant.model || options.provider.model || 'server-default',
        usage: turnUsage,
        promptTokens: lastRequestUsage
          ? lastRequestUsage.prompt + lastRequestUsage.completion
          : turnUsage.prompt + turnUsage.completion,
      });
    }
    emit();
  }

  return messages;
}
