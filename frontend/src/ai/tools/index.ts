import type { ToolSchema } from '../types';
import { circuitTools } from './circuit';
import { fileTools } from './files';
import { getBoardPinout, getComponentDocs, getKnowledge } from './knowledge';
import { installLibraryTool } from './libraries';
import { planPins, updatePlan } from './plan';
import type { AgentTool, ToolContext, ToolResult } from './types';

export const allTools: AgentTool[] = [
  ...fileTools,
  ...circuitTools,
  getBoardPinout,
  getComponentDocs,
  getKnowledge,
  installLibraryTool,
  planPins,
  updatePlan,
];

const MAX_RESULT_CHARS = 16_000;

export function toolDefinitions(): ToolSchema[] {
  return allTools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export async function executeTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const tool = allTools.find((entry) => entry.name === name);
  if (!tool) return { ok: false, error: `Unknown tool "${name}".` };

  let args: unknown = {};
  if (rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return { ok: false, error: `Invalid JSON arguments for ${name}.` };
    }
  }

  try {
    const result = await tool.run(args, ctx);
    if (result.ok && result.content.length > MAX_RESULT_CHARS) {
      return {
        ...result,
        content: `${result.content.slice(0, MAX_RESULT_CHARS)}\n… (truncated)`,
      };
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
