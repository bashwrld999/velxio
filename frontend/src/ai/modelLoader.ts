import type { ModelList } from './types';

export interface ModelLoadHandlers {
  onStart: () => void;
  onSuccess: (list: ModelList) => void;
  onError: (message: string) => void;
  onSettled: () => void;
}

/**
 * Sequence overlapping catalog loads: a provider change can start a new load
 * while the previous one is still in flight, and only the newest result may
 * reach the picker. Stale successes, failures, and settlements are dropped.
 */
export function createModelLoader(
  load: (refresh: boolean) => Promise<ModelList>,
): (refresh: boolean, handlers: ModelLoadHandlers) => Promise<void> {
  let active = 0;
  return async (refresh, handlers) => {
    const id = ++active;
    handlers.onStart();
    try {
      const list = await load(refresh);
      if (id === active) handlers.onSuccess(list);
    } catch (error) {
      if (id === active) {
        handlers.onError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (id === active) handlers.onSettled();
    }
  };
}
