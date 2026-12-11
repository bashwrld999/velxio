import React from 'react';
import type { ToolTrace } from '../../../ai/types';

/** Tool calls as expandable cards; a failed call opens so its error is visible. */
export const ToolTraceList: React.FC<{ traces: ToolTrace[] }> = ({ traces }) => (
  <div className="collab-ai-tools">
    {traces.map((trace, index) => (
      <details
        key={`${trace.name}-${index}`}
        className={`collab-ai-tool${trace.ok ? '' : ' is-error'}`}
        open={!trace.ok}
      >
        <summary>
          <span aria-hidden="true">{trace.ok ? '✓' : '✕'}</span> {trace.summary}
        </summary>
        {trace.detail && <pre>{trace.detail}</pre>}
      </details>
    ))}
  </div>
);
