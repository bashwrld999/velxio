/** Shared types for the per-person AI panel. */

export type ChatRole = 'user' | 'assistant';

export type ChatStatus = 'streaming' | 'done' | 'error' | 'stopped';

export interface ToolTrace {
  name: string;
  summary: string;
  ok: boolean;
}

export interface StoredChatMessage {
  id: string;
  role: ChatRole;
  author: string;
  text: string;
  ts: number;
  status: ChatStatus;
  tools: ToolTrace[];
}

export interface ProviderSettings {
  mode: 'server' | 'custom';
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface AiStatus {
  enabled: boolean;
  model: string | null;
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
}
