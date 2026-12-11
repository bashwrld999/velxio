/** Pure helpers for the provider model catalog. */

import type { AiModel } from './types';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function integerOrNull(value: unknown): number | null {
  const parsed = numberOrNull(value);
  return parsed === null ? null : Math.trunc(parsed);
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** Reduce the proxy's model payload (or a raw provider list) to the picker's shape. */
export function normalizeModels(raw: unknown): AiModel[] {
  const source = Array.isArray(raw) ? raw : asRecord(raw)?.models;
  if (!Array.isArray(source)) return [];

  const models: AiModel[] = [];
  const seen = new Set<string>();
  for (const entry of source) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = text(row.id);
    if (!id || id.length > 200 || seen.has(id)) continue;
    if (typeof row.type === 'string' && row.type && row.type !== 'chat') continue;
    seen.add(id);

    models.push({
      id,
      name: text(row.name) ?? id,
      context: integerOrNull(row.context),
      maxOutput: integerOrNull(row.maxOutput ?? row.max_output),
      tools: boolOrNull(row.tools),
      reasoning: boolOrNull(row.reasoning),
      inputPrice: numberOrNull(row.inputPrice ?? row.input_price),
      outputPrice: numberOrNull(row.outputPrice ?? row.output_price),
    });
  }
  return models;
}

export function findModel(models: AiModel[], id: string): AiModel | undefined {
  return models.find((model) => model.id === id);
}

export function modelLabel(model: AiModel): string {
  return model.name.trim() || model.id;
}

export function matchesModelQuery(model: AiModel, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    model.name.toLowerCase().includes(needle) ||
    model.id.toLowerCase().includes(needle)
  );
}

/**
 * Whether the remembered model can be sent.
 *
 * `unknown` means no list has loaded, so Send must not be blocked; `missing`
 * is only returned from a loaded list, which is what the banner keys on.
 */
export function modelAvailability(
  models: AiModel[] | null,
  selectedId: string,
  defaultId: string | null,
): 'ok' | 'missing' | 'unknown' {
  if (models === null) return 'unknown';
  if (!selectedId || selectedId === defaultId) return 'ok';
  return findModel(models, selectedId) ? 'ok' : 'missing';
}

/** The model the drawer is using, including the server default when none is picked. */
export function selectedCatalogModel(
  models: AiModel[] | null,
  mode: 'server' | 'custom',
  selectedId: string,
  defaultId: string | null,
): AiModel | undefined {
  if (!models) return undefined;
  const chosen = selectedId ? findModel(models, selectedId) : undefined;
  if (chosen) return chosen;
  if (!selectedId && mode === 'server' && defaultId) {
    return findModel(models, defaultId);
  }
  return undefined;
}
