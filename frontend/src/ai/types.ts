/** Shared types for the per-person AI panel. */

export type ChatRole = 'user' | 'assistant';

export type ChatStatus = 'streaming' | 'done' | 'error' | 'stopped';

export interface ToolTrace {
  name: string;
  summary: string;
  ok: boolean;
  /** The tool's returned text, capped so a long result cannot fill storage. */
  detail?: string;
}

/** Token counts for one request or one whole turn. */
export interface Usage {
  prompt: number;
  completion: number;
  cached: number;
  total: number;
  /** True when the provider reported nothing and the counts are estimated. */
  estimated: boolean;
}

/** One model from the active provider's catalog. */
export interface AiModel {
  id: string;
  name: string;
  context: number | null;
  maxOutput: number | null;
  tools: boolean | null;
  reasoning: boolean | null;
  /** USD per 1M tokens, when the provider reports it. */
  inputPrice: number | null;
  outputPrice: number | null;
}

export interface ModelList {
  source: 'server' | 'custom';
  baseUrl: string;
  restricted: boolean;
  fetchedAt: number;
  models: AiModel[];
}

export interface StoredChatMessage {
  id: string;
  role: ChatRole;
  author: string;
  text: string;
  ts: number;
  status: ChatStatus;
  tools: ToolTrace[];
  /** The model that answered, when the provider told us. */
  model?: string;
  /** Tokens spent on this turn. */
  usage?: Usage;
  /** True when the turn changed the shared circuit or files. */
  mutated?: boolean;
}

export interface ProviderSettings {
  mode: 'server' | 'custom';
  baseUrl: string;
  model: string;
  apiKey: string;
  /** From the model catalog; null/undefined means the provider did not say. */
  supportsTools?: boolean | null;
}

export interface AiStatus {
  enabled: boolean;
  model: string | null;
  defaultModel?: string | null;
  customAllowed: boolean;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: unknown;
  tool_call_id?: string;
}

export interface ChatRequest {
  messages: ProviderMessage[];
  tools?: ToolSchema[];
  /** Stable per-conversation id; forwarded to OpenCode Go as
   *  `x-opencode-session` for routing and prompt-cache affinity. */
  session_id?: string;
  /** Server mode only; custom mode carries the model in `provider`. */
  model?: string;
  temperature?: number;
  provider?: {
    base_url: string;
    model: string;
    api_key: string;
  };
}

/** One `delta.tool_calls` fragment; fragments are merged by `index`. */
export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface ProviderDelta {
  content?: string;
  toolCalls?: ToolCallDelta[];
  finishReason?: string | null;
  done?: boolean;
  usage?: Usage;
  /** The model the provider actually served, when it names one. */
  model?: string;
}
