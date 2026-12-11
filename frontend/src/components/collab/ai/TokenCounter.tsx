import React, { useState } from 'react';
import {
  contextFill,
  estimateCost,
  formatPercent,
  formatTokens,
  formatUsd,
} from '../../../ai/usageFormat';
import type { UsageRecord } from '../../../ai/chatStore';
import type { AiModel } from '../../../ai/types';

export interface TokenCounterProps {
  record: UsageRecord;
  model: AiModel | null;
  onReset: () => void;
}

export const TokenCounter: React.FC<TokenCounterProps> = ({
  record,
  model,
  onReset,
}) => {
  const [open, setOpen] = useState(false);
  const fill = contextFill(record.lastPrompt, model?.context ?? null);
  const cost = estimateCost(
    { prompt: record.prompt, completion: record.completion },
    model?.inputPrice ?? null,
    model?.outputPrice ?? null,
  );

  return (
    <div className="collab-ai-usage">
      <button
        type="button"
        className="collab-ai-usage-btn"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        title="Token usage for this conversation"
      >
        {record.estimated ? '~' : ''}
        {formatTokens(record.total)} tokens
      </button>
      {open && (
        <div className="collab-ai-usage-pop" role="dialog" aria-label="Token usage">
          <dl>
            <dt>Input</dt>
            <dd>{formatTokens(record.prompt)}</dd>
            <dt>Output</dt>
            <dd>{formatTokens(record.completion)}</dd>
            <dt>Cached</dt>
            <dd>{formatTokens(record.cached)}</dd>
            <dt>Turns</dt>
            <dd>{record.turns}</dd>
            {fill !== null && (
              <>
                <dt>Context</dt>
                <dd>
                  {formatPercent(fill)} of {formatTokens(model?.context ?? 0)}
                </dd>
              </>
            )}
            {cost !== null && (
              <>
                <dt>Est. cost</dt>
                <dd>~{formatUsd(cost)}</dd>
              </>
            )}
          </dl>
          {record.estimated && (
            <p className="collab-ai-hint">
              The provider did not report usage; this is a character estimate.
            </p>
          )}
          <button
            type="button"
            onClick={onReset}
            disabled={record.turns === 0 && record.total === 0}
          >
            Reset counter
          </button>
        </div>
      )}
    </div>
  );
};
