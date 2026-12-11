import { getApiBase } from '../lib/apiBase';
import { parseProviderStream } from './sse';
import type { AiStatus, ChatRequest, ProviderDelta } from './types';

export class AiRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AiRequestError';
    this.status = status;
  }
}

export async function getAiStatus(): Promise<AiStatus> {
  try {
    const response = await fetch(`${getApiBase()}/ai/status`);
    if (!response.ok) return { enabled: false, model: null, customAllowed: true };
    return (await response.json()) as AiStatus;
  } catch {
    return { enabled: false, model: null, customAllowed: true };
  }
}

export async function* streamCompletion(
  request: ChatRequest,
  signal?: AbortSignal,
): AsyncGenerator<ProviderDelta> {
  const response = await fetch(`${getApiBase()}/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
      const parsed = JSON.parse(text) as {
        detail?: unknown;
        error?: unknown;
      };
      if (typeof parsed.detail === 'string') {
        message = parsed.detail;
      } else if (typeof parsed.error === 'string') {
        message = parsed.error;
      } else if (
        parsed.error &&
        typeof parsed.error === 'object' &&
        typeof (parsed.error as { message?: unknown }).message === 'string'
      ) {
        message = (parsed.error as { message: string }).message;
      }
    } catch {
      // Plain-text error body; keep it.
    }
    throw new AiRequestError(
      message || `The AI provider returned ${response.status}.`,
      response.status,
    );
  }
  if (!response.body) {
    throw new AiRequestError('The AI response had no body.', 0);
  }

  yield* parseProviderStream(response.body);
}
