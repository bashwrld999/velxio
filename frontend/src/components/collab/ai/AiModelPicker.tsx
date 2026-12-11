import React, { useMemo, useState } from 'react';
import { matchesModelQuery, modelLabel } from '../../../ai/models';
import type { AiModel, ModelList } from '../../../ai/types';

export interface AiModelPickerProps {
  list: ModelList | null;
  loading: boolean;
  error: string | null;
  selectedId: string;
  defaultId: string | null;
  mode: 'server' | 'custom';
  onSelect: (model: AiModel) => void;
  onSelectDefault: () => void;
  onManualId: (id: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

/** `1000000` -> `1M`, `128000` -> `128k`. */
export function formatContext(context: number | null): string | null {
  if (!context || context <= 0) return null;
  if (context >= 1_000_000) {
    const value = context / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M`;
  }
  if (context >= 1_000) return `${Math.round(context / 1_000)}k`;
  return String(context);
}

/** `$0.15 / $0.6 per 1M`, or null when the provider gave no prices. */
export function formatPrice(
  inputPrice: number | null,
  outputPrice: number | null,
): string | null {
  if (inputPrice === null && outputPrice === null) return null;
  const price = (value: number | null) => (value === null ? '?' : `$${value}`);
  return `${price(inputPrice)} / ${price(outputPrice)} per 1M`;
}

export const AiModelPicker: React.FC<AiModelPickerProps> = ({
  list,
  loading,
  error,
  selectedId,
  defaultId,
  mode,
  onSelect,
  onSelectDefault,
  onManualId,
  onRefresh,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [manualId, setManualId] = useState(selectedId);

  const models = useMemo(
    () => (list?.models ?? []).filter((model) => matchesModelQuery(model, query)),
    [list, query],
  );

  return (
    <div className="collab-ai-picker" role="dialog" aria-label="Choose a model">
      <div className="collab-ai-picker-head">
        <strong>Choose a model</strong>
        <div>
          <button type="button" onClick={onRefresh} disabled={loading}>
            Refresh
          </button>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      <input
        className="collab-ai-search"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search models"
        autoComplete="off"
        spellCheck={false}
      />

      {error && (
        <p className="collab-ai-error">
          {error}{' '}
          <button type="button" onClick={onRefresh} disabled={loading}>
            Retry
          </button>
        </p>
      )}
      {loading && <p className="collab-ai-hint">Loading models…</p>}
      {!loading && !error && !list && (
        <p className="collab-ai-hint">Press Refresh to ask the provider for its models.</p>
      )}
      {list?.restricted && (
        <p className="collab-ai-hint">This server allows only the models listed here.</p>
      )}

      <div className="collab-ai-picker-list">
        {mode === 'server' && (
          <button
            type="button"
            className={`collab-ai-model-row${selectedId === '' ? ' is-selected' : ''}`}
            onClick={onSelectDefault}
          >
            <span className="collab-ai-model-name">Server default</span>
            <span className="collab-ai-model-meta">
              {defaultId ?? 'set by the host'}
            </span>
          </button>
        )}

        {models.map((model) => {
          const context = formatContext(model.context);
          const price = formatPrice(model.inputPrice, model.outputPrice);
          return (
            <button
              type="button"
              key={model.id}
              className={`collab-ai-model-row${model.id === selectedId ? ' is-selected' : ''}`}
              onClick={() => onSelect(model)}
            >
              <span className="collab-ai-model-name">
                {modelLabel(model)}
                {model.id === selectedId && <span className="collab-ai-check">✓</span>}
              </span>
              <span className="collab-ai-model-meta">{model.id}</span>
              <span className="collab-ai-badges">
                {context && <span className="collab-ai-badge">{context}</span>}
                {price && <span className="collab-ai-badge">{price}</span>}
                {model.tools === false && (
                  <span className="collab-ai-badge is-warn">chat only</span>
                )}
              </span>
            </button>
          );
        })}

        {!loading && list && models.length === 0 && (
          <p className="collab-ai-hint">No model matches “{query}”.</p>
        )}
      </div>

      {mode === 'custom' && (
        <div className="collab-ai-picker-manual">
          <label>
            Model id
            <input
              type="text"
              value={manualId}
              onChange={(event) => setManualId(event.target.value)}
              placeholder="type a model id"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            onClick={() => onManualId(manualId.trim())}
            disabled={!manualId.trim()}
          >
            Use id
          </button>
        </div>
      )}

      {list && (
        <p className="collab-ai-hint collab-ai-picker-source">
          {list.models.length} models from {list.baseUrl}
        </p>
      )}
    </div>
  );
};
