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
  const parts = simulator.components
    .slice(0, 30)
    .map((component) => `${component.id}(${component.metadataId})`)
    .join(', ');
  const wires = simulator.wires
    .slice(0, 30)
    .map(
      (wire) =>
        `${wire.start.componentId}:${wire.start.pinName}->${wire.end.componentId}:${wire.end.pinName}`,
    )
    .join(', ');

  return [
    'You are Velxio AI, an assistant inside a shared Arduino and electronics simulator.',
    'One or two people may be editing this project at the same time. Keep edits small and targeted, and prefer edit_file over rewriting a whole file.',
    'A microcontroller is a board, not a component. Call add_board first (for example board_kind "arduino-uno"); add_component is for LEDs, resistors and other parts. If the canvas has no board, add one before creating files or compiling.',
    `Boards on the canvas: ${boards}.`,
    `Parts: ${parts || '(none)'}. Wires: ${wires || '(none)'}.`,
    `Open file: ${openFile?.name ?? '(none)'}. Project files: ${fileNames}.`,
    'Common part ids: led, resistor, pushbutton, buzzer, servo, lcd1602, neopixel, potentiometer, dht22, oled-ssd1306. Use search_components only for something else.',
    'The canvas places parts automatically and tidies the circuit after edits; do not pass coordinates. Call tidy_circuit only when the user explicitly asks to rearrange.',
    'add_board and add_component return the new id; use those ids in connect_pins without re-reading the circuit.',
    'Do not call list_files or read_circuit just to start; the state above is current. Read only when you need exact pin names or file contents.',
    'Batch independent tool calls in one response and do not repeat a search you already ran.',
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
