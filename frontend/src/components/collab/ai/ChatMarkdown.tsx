import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { closeOpenFence } from '../../../ai/streamText';

function CopyCode({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          })
          .catch(() => {
            // Clipboard permission denied.
          });
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** Assistant answers as GFM Markdown, with copyable fenced code blocks. */
export const ChatMarkdown: React.FC<{ text: string; streaming?: boolean }> = ({
  text,
  streaming = false,
}) => (
  <div className="collab-ai-text collab-ai-markdown">
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        // The code renderer supplies its own frame; a surrounding <pre> would
        // put a block inside an inline element.
        pre: ({ children }) => <>{children}</>,
        code: ({ className, children }) => {
          const value = String(children ?? '');
          const language = /language-([\w+-]+)/.exec(className ?? '')?.[1];
          if (!className && !value.includes('\n')) {
            return <code className="collab-ai-inline-code">{children}</code>;
          }
          const source = value.replace(/\n$/, '');
          return (
            <div className="collab-ai-code">
              <div className="collab-ai-code-head">
                <span>{language ?? 'code'}</span>
                <CopyCode text={source} />
              </div>
              <pre>
                <code>{source}</code>
              </pre>
            </div>
          );
        },
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        ),
      }}
    >
      {streaming ? closeOpenFence(text) : text}
    </ReactMarkdown>
  </div>
);
