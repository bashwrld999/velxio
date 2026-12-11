/** Prompt construction for the per-person AI panel. */

import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import type { ProviderMessage, StoredChatMessage } from './types';

const MAX_CONTEXT_MESSAGES = 20;

export function buildSystemPrompt(): string {
  const editor = useEditorStore.getState();
  const simulator = useSimulatorStore.getState();
  const openFile = editor.files.find((file) => file.id === editor.activeFileId);
  const fileNames = editor.files.map((file) => file.name).join(', ') || '(none)';
  const boards =
    simulator.boards.map((board) => board.boardKind).join(', ') || '(none)';

  return [
    'You are Velxio AI, an assistant inside a shared Arduino and electronics simulator.',
    'One or two people may be editing this project at the same time. Keep edits small and targeted, and prefer edit_file over rewriting a whole file.',
    `Boards on the canvas: ${boards}.`,
    `Open file: ${openFile?.name ?? '(none)'}. Project files: ${fileNames}.`,
    'read_file prefixes each line with "N: " for reference; never include that prefix in old_text.',
    'Read a file before editing it. Use read_circuit to learn component ids and pin names; use search_components before add_component.',
    'After changing code, call compile and fix what the toolchain reports.',
    'Do not invent file names, component ids, or pin names. The tools return the current ones.',
  ].join('\n');
}

export function buildProviderMessages(
  messages: StoredChatMessage[],
): ProviderMessage[] {
  return messages
    .filter((message) => message.status !== 'streaming' && message.text.trim())
    .slice(-MAX_CONTEXT_MESSAGES)
    .map((message) => ({ role: message.role, content: message.text }));
}
