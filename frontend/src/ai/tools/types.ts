import type * as Y from 'yjs';

export interface ToolContext {
  doc: Y.Doc;
  /** File group new files belong to (the active board's group). */
  groupId: string;
  /** The project whose plan and chats the tools read. */
  projectId: string;
}

export type ToolResult =
  | { ok: true; content: string; summary: string }
  | { ok: false; error: string };

export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  run(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export function argString(args: unknown, key: string): string | null {
  const value = (args as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' ? value : null;
}

export function argNumber(args: unknown, key: string): number | null {
  const value = (args as Record<string, unknown> | null)?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function argBoolean(args: unknown, key: string): boolean {
  return (args as Record<string, unknown> | null)?.[key] === true;
}

export function ok(content: string, summary: string): ToolResult {
  return { ok: true, content, summary };
}

export function fail(error: string): ToolResult {
  return { ok: false, error };
}
