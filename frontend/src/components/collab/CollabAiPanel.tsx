import React, { useCallback, useEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';
import {
  clearChat,
  clearProviderKey,
  clearUsage,
  loadChat,
  loadProvider,
  loadUsage,
  saveChat,
  saveProvider,
} from '../../ai/chatStore';
import { runAiTurn } from '../../ai/agent';
import { fetchModels, getAiStatus } from '../../ai/provider';
import { createModelLoader } from '../../ai/modelLoader';
import {
  modelAvailability,
  modelLabel,
  selectedCatalogModel,
} from '../../ai/models';
import type {
  AiModel,
  AiStatus,
  ModelList,
  ProviderSettings,
  StoredChatMessage,
} from '../../ai/types';
import { colorForName, getDisplayName } from '../../collab/identity';
import { runEditorCommand } from '../../lib/editorCommands';
import { useEditorStore } from '../../store/useEditorStore';
import { AiModelPicker } from './ai/AiModelPicker';
import { TokenCounter } from './ai/TokenCounter';
import { contextFill } from '../../ai/usageFormat';
import {
  lastRetryableAssistant,
  lastRevertibleAssistant,
  toolSupportHint,
} from '../../ai/chatActions';
import { revertTurnJournal } from '../../ai/turnJournal';
import { recallPrompt, userPrompts } from '../../ai/promptHistory';
import { ChatMarkdown } from './ai/ChatMarkdown';
import { ToolTraceList } from './ai/ToolTraceList';
import './CollabAiPanel.css';

/** True when a saved provider is usable for this panel. */
export function needsSetup(status: AiStatus, provider: ProviderSettings): boolean {
  if (provider.mode === 'custom') {
    // The model comes from the picker, so saving the base URL is enough.
    return !provider.baseUrl.trim();
  }
  return !status.enabled;
}

/** True when the composer should accept a send. */
export function canSend(
  prompt: string,
  busy: boolean,
  modelResolved = true,
): boolean {
  return !busy && modelResolved && prompt.trim().length > 0;
}

const INTRO_KEY = 'velxio.ai.intro.v1';

/** Open the drawer once per browser so the entry point is discoverable. */
function openOnFirstVisit(): boolean {
  try {
    return typeof localStorage !== 'undefined' && !localStorage.getItem(INTRO_KEY);
  } catch {
    return false;
  }
}

function activeGroupId(): string {
  const editor = useEditorStore.getState();
  for (const [groupId, files] of Object.entries(editor.fileGroups)) {
    if (files.some((file) => file.id === editor.activeFileId)) return groupId;
  }
  return Object.keys(editor.fileGroups)[0] ?? '';
}

interface CollabAiPanelProps {
  doc: Y.Doc;
  projectId: string;
}

export const CollabAiPanel: React.FC<CollabAiPanelProps> = ({ doc, projectId }) => {
  const [open, setOpen] = useState(openOnFirstVisit);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [provider, setProvider] = useState<ProviderSettings>(() => loadProvider());
  const [draft, setDraft] = useState<ProviderSettings>(() => loadProvider());
  const [messages, setMessages] = useState<StoredChatMessage[]>(() => loadChat(projectId));
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [models, setModels] = useState<ModelList | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [usage, setUsage] = useState(() => loadUsage(projectId));
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revertId, setRevertId] = useState<string | null>(null);
  const [revertNotice, setRevertNotice] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const startedAtRef = useRef(0);
  const messagesRef = useRef(messages);
  const queuedRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastSaveRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void getAiStatus().then((next) => {
      if (!cancelled) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const modelLoaderRef = useRef<ReturnType<typeof createModelLoader> | null>(
    null,
  );
  const loadModels = useCallback(async (refresh = false) => {
    modelLoaderRef.current ??= createModelLoader((wantRefresh) =>
      fetchModels(loadProvider(), { refresh: wantRefresh }),
    );
    await modelLoaderRef.current(refresh, {
      // Clear immediately so a provider change never shows the old catalog.
      onStart: () => {
        setModels(null);
        setModelsLoading(true);
        setModelsError(null);
      },
      onSuccess: (list) => setModels(list),
      onError: (message) => setModelsError(message),
      onSettled: () => setModelsLoading(false),
    });
  }, []);

  useEffect(() => {
    if (!open || status === null || needsSetup(status, provider)) return;
    void loadModels(false);
    // Selecting a model changes only `provider.model`; the catalog does not
    // need refetching for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, status, provider.mode, provider.baseUrl, provider.apiKey, loadModels]);

  const defaultModel = status?.defaultModel ?? status?.model ?? null;
  const selectedModel = selectedCatalogModel(
    models?.models ?? null,
    provider.mode,
    provider.model,
    defaultModel,
  );
  const needsCustomModel = provider.mode === 'custom' && !provider.model;
  const modelResolved =
    !needsCustomModel &&
    modelAvailability(models?.models ?? null, provider.model, defaultModel) !== 'missing';
  const currentModelName = selectedModel
    ? modelLabel(selectedModel)
    : provider.model ||
      (provider.mode === 'server' ? defaultModel ?? 'Server AI' : 'No model');
  const contextUsage = contextFill(usage.lastPrompt, selectedModel?.context ?? null);
  const lastMessage = messages[messages.length - 1];
  const lastRevertible = lastRevertibleAssistant(messages);
  const toolHint =
    toolSupportHint(error) ??
    (lastMessage?.role === 'assistant' && lastMessage.status === 'error'
      ? toolSupportHint(lastMessage.text)
      : null);
  const currentStep =
    lastMessage?.role === 'assistant'
      ? lastMessage.tools[lastMessage.tools.length - 1]?.summary
      : undefined;

  useEffect(() => {
    if (!open) return;
    try {
      localStorage.setItem(INTRO_KEY, '1');
    } catch {
      // private mode: the drawer still works, it just opens next time too
    }
  }, [open]);

  useEffect(() => {
    // Opening uses the space left of the drawer; closing widens the canvas
    // again. Re-fit either way so the circuit stays centered and visible.
    const timer = window.setTimeout(() => runEditorCommand('view.fit'), 250);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const loaded = loadChat(projectId);
    messagesRef.current = loaded;
    setMessages(loaded);
    setUsage(loadUsage(projectId));
  }, [projectId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    const list = listRef.current;
    if (list && atBottom) list.scrollTop = list.scrollHeight;
  }, [messages, atBottom]);

  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      return;
    }
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (pickerOpen) {
        setPickerOpen(false);
        return;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (busy) abortRef.current?.abort();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, pickerOpen, settingsOpen, busy]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const sendPrompt = async (
    text: string,
    history: StoredChatMessage[],
    retry = false,
  ) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRevertId(null);
    setRevertNotice(null);
    startedAtRef.current = Date.now();
    setElapsed(0);
    setBusy(true);
    setError(null);
    let failed = false;
    try {
      const result = await runAiTurn({
        doc,
        projectId,
        groupId: activeGroupId(),
        author: getDisplayName() ?? 'You',
        prompt: text,
        messages: history,
        provider,
        signal: controller.signal,
        retry,
        onChange: (next) => {
          messagesRef.current = next;
          setMessages(next);
          // Persisting every token would stringify the whole history ~12x a
          // second; save four times a second and once more at the end.
          const now = Date.now();
          if (now - lastSaveRef.current > 250) {
            lastSaveRef.current = now;
            saveChat(projectId, next);
          }
        },
      });
      saveChat(projectId, result);
      messagesRef.current = result;
      setMessages(result);
    } catch (err) {
      failed = true;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setUsage(loadUsage(projectId));
      setBusy(false);
      const next = queuedRef.current;
      if (next && !controller.signal.aborted && !failed) {
        queuedRef.current = null;
        setQueued(null);
        void sendPrompt(next, messagesRef.current);
      }
    }
  };

  const handleSend = () => {
    const text = prompt.trim();
    if (!canSend(prompt, busy, modelResolved)) return;
    setPrompt('');
    setHistoryIndex(null);
    void sendPrompt(text, messagesRef.current);
  };

  const queuePrompt = () => {
    const text = prompt.trim();
    if (!text) return;
    queuedRef.current = text;
    setQueued(text);
    setPrompt('');
    setHistoryIndex(null);
  };

  const cancelQueued = () => {
    queuedRef.current = null;
    setQueued(null);
  };

  const handleRetry = (message: StoredChatMessage) => {
    if (busy) return;
    const history = messagesRef.current.filter((entry) => entry.id !== message.id);
    void sendPrompt('', history, true);
  };

  const handleRevert = (message: StoredChatMessage) => {
    if (busy || !message.journal) return;
    const result = revertTurnJournal(doc, message.journal);
    const next = messages.map((entry) =>
      entry.id === message.id
        ? { ...entry, journal: undefined, reverted: true }
        : entry,
    );
    saveChat(projectId, next);
    setMessages(next);
    setRevertId(null);
    const count = result.restored === 1 ? '1 change' : `${result.restored} changes`;
    setRevertNotice(
      result.skipped.length > 0
        ? `Reverted ${count}; kept ${result.skipped.length} edited since: ${result.skipped
            .slice(0, 3)
            .join(', ')}${result.skipped.length > 3 ? '…' : ''}.`
        : `Reverted ${count}.`,
    );
  };

  const copyMessage = (message: StoredChatMessage) => {
    void navigator.clipboard
      ?.writeText(message.text)
      .then(() => {
        setCopiedId(message.id);
        window.setTimeout(
          () => setCopiedId((id) => (id === message.id ? null : id)),
          1500,
        );
      })
      .catch(() => {
        // Clipboard permission denied: the text is still selectable.
      });
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleNewChat = () => {
    if (busy) return;
    clearChat(projectId);
    clearUsage(projectId);
    setMessages([]);
    setUsage(loadUsage(projectId));
    setRevertId(null);
    setRevertNotice(null);
    setError(null);
  };

  const resetUsage = () => {
    clearUsage(projectId);
    setUsage(loadUsage(projectId));
  };

  const handleTidy = async () => {
    if (busy) return;
    try {
      const { executeTool } = await import('../../ai/tools');
      const result = await executeTool('tidy_circuit', '{}', {
        doc,
        groupId: activeGroupId(),
      });
      if (!result.ok) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const openSettings = () => {
    setDraft(provider);
    setPickerOpen(false);
    setSettingsOpen(true);
  };

  const saveModel = (model: string, supportsTools: boolean | null) => {
    const next = { ...provider, model, supportsTools };
    saveProvider(next);
    setProvider(next);
    setPickerOpen(false);
  };

  const chooseModel = (model: AiModel) => saveModel(model.id, model.tools);
  const chooseDefault = () => saveModel('', null);
  const useManualModel = (model: string) => saveModel(model, null);

  const saveSettings = () => {
    saveProvider(draft);
    setProvider(draft);
    setSettingsOpen(false);
    if (draft.mode === 'custom' && !draft.model.trim()) setPickerOpen(true);
  };

  const forgetKey = () => {
    clearProviderKey();
    const next = loadProvider();
    setProvider(next);
    setDraft(next);
  };

  const draftValid =
    draft.mode === 'custom'
      ? draft.baseUrl.trim().length > 0
      : Boolean(status?.enabled);

  if (!open) {
    return (
      <button
        type="button"
        className="collab-ai-tab"
        onClick={() => setOpen(true)}
        aria-label="Open your AI assistant"
      >
        AI
      </button>
    );
  }

  const showSettings = settingsOpen || (status !== null && needsSetup(status, provider));

  return (
    <aside className="collab-ai-drawer" aria-label="Your AI assistant">
      <header className="collab-ai-header">
        <div className="collab-ai-title">
          <strong>Your AI</strong>
          <button
            type="button"
            className="collab-ai-model-btn"
            onClick={() => {
              setSettingsOpen(false);
              setPickerOpen((value) => !value);
            }}
            disabled={busy}
            title="Choose a model"
          >
            <span>{currentModelName}</span>
            <span aria-hidden="true">▾</span>
          </button>
        </div>
        <div className="collab-ai-header-actions">
          <button type="button" onClick={() => void handleTidy()} disabled={busy} title="Tidy circuit">
            Tidy
          </button>
          <button type="button" onClick={handleNewChat} disabled={busy} title="New chat">
            New
          </button>
          <button type="button" onClick={openSettings} disabled={busy} title="AI settings">
            ⚙
          </button>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close AI panel">
            ✕
          </button>
        </div>
      </header>

      {pickerOpen && !showSettings && (
        <AiModelPicker
          list={models}
          loading={modelsLoading}
          error={modelsError}
          selectedId={provider.model}
          defaultId={provider.mode === 'server' ? defaultModel : null}
          mode={provider.mode}
          onSelect={chooseModel}
          onSelectDefault={chooseDefault}
          onManualId={useManualModel}
          onRefresh={() => void loadModels(true)}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {status === null ? (
        <div className="collab-ai-body">
          <p className="collab-ai-hint">Checking AI configuration…</p>
        </div>
      ) : showSettings ? (
        <div className="collab-ai-body">
          <p className="collab-ai-hint">
            Choose which AI answers you. This conversation is private to this browser;
            the project edits are shared with the other person.
          </p>

          <label className="collab-ai-radio">
            <input
              type="radio"
              name="ai-mode"
              checked={draft.mode === 'server'}
              disabled={!status.enabled}
              onChange={() => setDraft({ ...draft, mode: 'server' })}
            />
            <span>
              Use this server&apos;s AI
              {status.enabled ? ` (${status.model})` : ' (not configured)'}
            </span>
          </label>

          <label className="collab-ai-radio">
            <input
              type="radio"
              name="ai-mode"
              checked={draft.mode === 'custom'}
              onChange={() => setDraft({ ...draft, mode: 'custom' })}
            />
            <span>Use my own AI</span>
          </label>

          {draft.mode === 'custom' && (
            <div className="collab-ai-fields">
              <label>
                Base URL
                <input
                  type="url"
                  value={draft.baseUrl}
                  onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
                  placeholder="https://openrouter.ai/api/v1"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label>
                API key
                <input
                  type="password"
                  value={draft.apiKey}
                  onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
                  placeholder="sk-… (leave empty for local Ollama)"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <p className="collab-ai-hint">
                The key is stored in this browser only and sent over HTTPS to this
                server, which forwards it once and does not store it.
              </p>
            </div>
          )}

          {!status.enabled && draft.mode === 'server' && (
            <p className="collab-ai-hint">
              No server provider is configured. Set VELXIO_AI_BASE_URL, VELXIO_AI_MODEL
              and (optionally) VELXIO_AI_API_KEY, or use your own AI above.
            </p>
          )}

          <div className="collab-ai-actions">
            <button type="button" className="is-primary" onClick={saveSettings} disabled={!draftValid}>
              Save
            </button>
            {draft.mode === 'custom' && draft.apiKey && (
              <button type="button" onClick={forgetKey}>
                Forget key
              </button>
            )}
            {settingsOpen && (
              <button type="button" onClick={() => setSettingsOpen(false)}>
                Cancel
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div
            className="collab-ai-body collab-ai-messages"
            ref={listRef}
            onScroll={() => {
              const list = listRef.current;
              if (!list) return;
              setAtBottom(
                list.scrollHeight - list.scrollTop - list.clientHeight < 40,
              );
            }}
          >
            {!modelResolved && (
              <p className="collab-ai-warn">
                {needsCustomModel
                  ? 'Choose a model for your provider.'
                  : 'The saved model is no longer available for this provider.'}
                <button type="button" onClick={() => setPickerOpen(true)}>
                  Choose a model
                </button>
              </p>
            )}
            {messages.length === 0 && (
              <>
                <p className="collab-ai-hint">
                  Ask about the code or the circuit, or ask it to build something. Only you
                  see this conversation.
                </p>
                <div className="collab-ai-starters">
                  {[
                    'Blink an LED',
                    'Read a button',
                    'Build a traffic light',
                    'Explain this circuit',
                  ].map((starter) => (
                    <button
                      type="button"
                      key={starter}
                      onClick={() => setPrompt(starter)}
                    >
                      {starter}
                    </button>
                  ))}
                </div>
              </>
            )}
            {messages.map((message) => (
              <div
                key={message.id}
                className={`collab-ai-msg collab-ai-msg--${message.role}`}
              >
                <div className="collab-ai-msg-head">
                  <span
                    className="collab-ai-dot"
                    style={{
                      background:
                        message.role === 'assistant'
                          ? 'var(--color-action-primary)'
                          : colorForName(message.author || 'You'),
                    }}
                  />
                  <span>{message.role === 'assistant' ? 'Velxio AI' : message.author || 'You'}</span>
                  {message.status === 'error' && (
                    <span className="collab-ai-status is-error">error</span>
                  )}
                  {message.status === 'stopped' && (
                    <span className="collab-ai-status">stopped</span>
                  )}
                  {message.reverted && (
                    <span className="collab-ai-status">reverted</span>
                  )}
                </div>
                {message.role === 'assistant' && message.model && (
                  <span className="collab-ai-msg-model">{message.model}</span>
                )}
                {message.text &&
                  (message.role === 'assistant' ? (
                    <ChatMarkdown
                      text={message.text}
                      streaming={message.status === 'streaming'}
                    />
                  ) : (
                    <div className="collab-ai-text">{message.text}</div>
                  ))}
                {message.tools.length > 0 && <ToolTraceList traces={message.tools} />}
                {(message.text || message.role === 'assistant') && (
                  <div className="collab-ai-msg-actions">
                    {message.text && (
                      <button type="button" onClick={() => copyMessage(message)}>
                        {copiedId === message.id ? 'Copied' : 'Copy'}
                      </button>
                    )}
                    {lastRetryableAssistant(messages)?.id === message.id && (
                      <button
                        type="button"
                        onClick={() => handleRetry(message)}
                        disabled={busy}
                      >
                        Retry
                      </button>
                    )}
                    {lastRevertible?.id === message.id && (
                      <button
                        type="button"
                        onClick={() => setRevertId(message.id)}
                        disabled={busy}
                      >
                        Revert turn
                      </button>
                    )}
                  </div>
                )}
                {revertId === message.id && (
                  <div className="collab-ai-revert-confirm">
                    <span>Revert this turn? Changes made since are kept.</span>
                    <button type="button" onClick={() => handleRevert(message)}>
                      Revert
                    </button>
                    <button type="button" onClick={() => setRevertId(null)}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            ))}
            {revertNotice && <p className="collab-ai-hint">{revertNotice}</p>}
            {error && <p className="collab-ai-error">{error}</p>}
            {toolHint && <p className="collab-ai-hint">{toolHint}</p>}
            {!atBottom && (
              <button
                type="button"
                className="collab-ai-jump"
                onClick={() => {
                  const list = listRef.current;
                  if (list) list.scrollTop = list.scrollHeight;
                  setAtBottom(true);
                }}
              >
                Jump to latest
              </button>
            )}
          </div>

          <div className="collab-ai-composer">
            {queued && (
              <div className="collab-ai-queued">
                <span>Queued: {queued}</span>
                <button type="button" onClick={cancelQueued}>
                  Cancel
                </button>
              </div>
            )}
            {busy && (
              <div className="collab-ai-working">
                <span>Working… {elapsed}s</span>
                {currentStep && (
                  <span className="collab-ai-working-step">{currentStep}</span>
                )}
                <button type="button" onClick={handleStop}>
                  Esc to stop
                </button>
              </div>
            )}
            <div className="collab-ai-usage-row">
              <TokenCounter
                record={usage}
                model={selectedModel ?? null}
                onReset={resetUsage}
              />
              {contextUsage !== null && contextUsage >= 0.8 && (
                <span className="collab-ai-context-warn">
                  {Math.round(contextUsage * 100)}% of context used · start a new chat
                </span>
              )}
            </div>
            {provider.supportsTools === false && (
              <p className="collab-ai-hint">
                This model can chat but cannot edit the project.
              </p>
            )}
            <textarea
              value={prompt}
              onChange={(event) => {
                setPrompt(event.target.value);
                setHistoryIndex(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (busy) queuePrompt();
                  else handleSend();
                  return;
                }
                if (
                  event.key === 'ArrowUp' &&
                  (prompt === '' || historyIndex !== null)
                ) {
                  event.preventDefault();
                  const next = recallPrompt(
                    userPrompts(messages),
                    historyIndex,
                    'up',
                  );
                  setHistoryIndex(next.index);
                  setPrompt(next.text);
                  return;
                }
                if (event.key === 'ArrowDown' && historyIndex !== null) {
                  event.preventDefault();
                  const next = recallPrompt(
                    userPrompts(messages),
                    historyIndex,
                    'down',
                  );
                  setHistoryIndex(next.index);
                  setPrompt(next.text);
                }
              }}
              placeholder={busy ? 'The AI is answering…' : 'Ask about the project…'}
              rows={2}
            />
            <div className="collab-ai-composer-actions">
              <span className="collab-ai-hint">Enter to send · Shift+Enter for a new line</span>
              {busy ? (
                <button type="button" onClick={handleStop}>
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="is-primary"
                  onClick={() => void handleSend()}
                  disabled={!canSend(prompt, busy, modelResolved)}
                >
                  Send
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  );
};
