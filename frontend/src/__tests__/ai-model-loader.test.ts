import { describe, expect, it } from 'vitest';
import { createModelLoader } from '../ai/modelLoader';
import type { ModelList } from '../ai/types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function list(baseUrl: string): ModelList {
  return { source: 'custom', baseUrl, restricted: false, fetchedAt: 0, models: [] };
}

function recorder(events: string[]) {
  return {
    onStart: () => events.push('start'),
    onSuccess: (value: ModelList) => events.push(`success:${value.baseUrl}`),
    onError: (message: string) => events.push(`error:${message}`),
    onSettled: () => events.push('settled'),
  };
}

describe('createModelLoader', () => {
  it('applies only the newest load and ignores a stale result', async () => {
    const first = deferred<ModelList>();
    const second = deferred<ModelList>();
    const pending = [first.promise, second.promise];
    const loader = createModelLoader(() => pending.shift()!);
    const firstEvents: string[] = [];
    const secondEvents: string[] = [];

    const firstRun = loader(false, recorder(firstEvents));
    const secondRun = loader(false, recorder(secondEvents));
    second.resolve(list('new'));
    await secondRun;
    first.resolve(list('old'));
    await firstRun;

    expect(secondEvents).toEqual(['start', 'success:new', 'settled']);
    expect(firstEvents).toEqual(['start']);
  });

  it('ignores a stale failure when a newer load succeeds', async () => {
    const first = deferred<ModelList>();
    const second = deferred<ModelList>();
    const pending = [first.promise, second.promise];
    const loader = createModelLoader(() => pending.shift()!);
    const firstEvents: string[] = [];
    const secondEvents: string[] = [];

    const firstRun = loader(false, recorder(firstEvents));
    const secondRun = loader(false, recorder(secondEvents));
    first.reject(new Error('old failure'));
    await firstRun;
    second.resolve(list('new'));
    await secondRun;

    expect(firstEvents).toEqual(['start']);
    expect(secondEvents).toEqual(['start', 'success:new', 'settled']);
  });
});
