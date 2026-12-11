/** Tools that change the shared project. Shared by the agent and the retry gate. */
export const CIRCUIT_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'add_board',
  'add_component',
  'build_circuit',
  'remove_component',
  'set_component_property',
  'connect_pins',
  'remove_wire',
]);

export const FILE_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'delete_file',
]);

export const PROJECT_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  ...CIRCUIT_MUTATION_TOOLS,
  ...FILE_MUTATION_TOOLS,
]);
