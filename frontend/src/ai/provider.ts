import { getApiBase } from '../lib/apiBase';
import { normalizeModels } from './models';
import { parseProviderStream } from './sse';
import type {
  AiStatus,
  ChatRequest,
  ModelList,
  ProviderDelta,
  ProviderSettings,
} from './types';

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

async function errorFor(response: Response): Promise<AiRequestError> {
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
  return new AiRequestError(
    message || `The AI provider returned ${response.status}.`,
    response.status,
  );
}

export async function fetchModels(
  provider: ProviderSettings,
  options: { refresh?: boolean; signal?: AbortSignal } = {},
): Promise<ModelList> {
  const response = await fetch(`${getApiBase()}/ai/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      refresh: options.refresh === true,
      ...(provider.mode === 'custom'
        ? {
            provider: {
              base_url: provider.baseUrl,
              model: provider.model,
              api_key: provider.apiKey,
            },
          }
        : {}),
    }),
    signal: options.signal,
  });

  if (!response.ok) throw await errorFor(response);

  const raw = (await response.json()) as Record<string, unknown>;
  return {
    source: raw.source === 'custom' ? 'custom' : 'server',
    baseUrl: typeof raw.base_url === 'string' ? raw.base_url : '',
    restricted: raw.restricted === true,
    fetchedAt: typeof raw.fetched_at === 'number' ? raw.fetched_at : 0,
    models: normalizeModels(raw.models),
  };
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

  if (!response.ok) throw await errorFor(response);
  if (!response.body) {
    throw new AiRequestError('The AI response had no body.', 0);
  }

  yield* parseProviderStream(response.body);
}
