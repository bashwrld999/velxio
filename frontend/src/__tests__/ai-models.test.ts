import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  findModel,
  selectedCatalogModel,
  matchesModelQuery,
  modelAvailability,
  modelLabel,
  normalizeModels,
} from '../ai/models';
import { AiRequestError, fetchModels } from '../ai/provider';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeModels', () => {
  it('maps snake_case fields and keeps unknown values null', () => {
    const models = normalizeModels({
      models: [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          context: 1000000,
          max_output: 32000,
          tools: true,
          reasoning: false,
          input_price: 0.15,
          output_price: 0.6,
        },
        { id: 'plain' },
      ],
    });

    expect(models[0]).toEqual({
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      context: 1000000,
      maxOutput: 32000,
      tools: true,
      reasoning: false,
      inputPrice: 0.15,
      outputPrice: 0.6,
    });
    expect(models[1]).toEqual({
      id: 'plain',
      name: 'plain',
      context: null,
      maxOutput: null,
      tools: null,
      reasoning: null,
      inputPrice: null,
      outputPrice: null,
    });
  });

  it('accepts a bare array, skips non-chat rows, and dedupes ids', () => {
    const models = normalizeModels([
      { id: 'a', type: 'chat' },
      { id: 'a', name: 'again' },
      { id: 'embed', type: 'embedding' },
      { id: '' },
      { id: 42 },
    ]);
    expect(models.map((model) => model.id)).toEqual(['a']);
    // First occurrence wins; a duplicate id never replaces the earlier row.
    expect(models[0].name).toBe('a');
  });

  it('ignores non-numeric values instead of rendering NaN', () => {
    const [model] = normalizeModels([
      { id: 'm', context: 'large', max_output: Number.NaN, input_price: 'x' },
    ]);
    expect(model.context).toBeNull();
    expect(model.maxOutput).toBeNull();
    expect(model.inputPrice).toBeNull();
  });

  it('returns an empty list for garbage', () => {
    expect(normalizeModels(null)).toEqual([]);
    expect(normalizeModels('nope')).toEqual([]);
    expect(normalizeModels({ data: [] })).toEqual([]);
  });
});

describe('model helpers', () => {
  const models = normalizeModels([
    { id: 'a', name: 'Alpha', context: 128000 },
    { id: 'b', name: 'Beta' },
  ]);

  it('finds a model by id and falls back to the id for its label', () => {
    expect(findModel(models, 'b')?.name).toBe('Beta');
    expect(findModel(models, 'z')).toBeUndefined();
    expect(modelLabel(models[1])).toBe('Beta');
    expect(modelLabel({ ...models[1], name: '' })).toBe('b');
  });

  it('matches a query against the name or the id, case-insensitively', () => {
    expect(matchesModelQuery(models[0], '')).toBe(true);
    expect(matchesModelQuery(models[0], 'ALP')).toBe(true);
    expect(matchesModelQuery(models[0], '128')).toBe(false);
    expect(matchesModelQuery(models[1], 'b')).toBe(true);
  });

  it('treats an empty or default selection as available', () => {
    expect(modelAvailability(null, 'a', null)).toBe('unknown');
    expect(modelAvailability(models, '', null)).toBe('ok');
    expect(modelAvailability(models, 'server-default', 'server-default')).toBe('ok');
    expect(modelAvailability(models, 'a', null)).toBe('ok');
    expect(modelAvailability(models, 'z', null)).toBe('missing');
  });
});

describe('fetchModels', () => {
  it('posts the custom provider and maps the response', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          source: 'custom',
          base_url: 'https://x.test/v1',
          restricted: false,
          fetched_at: 1797,
          models: [{ id: 'm', name: 'M', context: 1000, max_output: 200 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const list = await fetchModels({
      mode: 'custom',
      baseUrl: 'https://x.test/v1',
      model: 'm',
      apiKey: 'secret',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain('/ai/models');
    expect(JSON.parse(String(init.body))).toEqual({
      refresh: false,
      provider: {
        base_url: 'https://x.test/v1',
        model: 'm',
        api_key: 'secret',
      },
    });
    expect(list.source).toBe('custom');
    expect(list.restricted).toBe(false);
    expect(list.models[0].maxOutput).toBe(200);
  });

  it('surfaces the proxy detail as an AiRequestError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ detail: 'The provider returned 401' }), {
          status: 502,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    await expect(
      fetchModels({ mode: 'server', baseUrl: '', model: '', apiKey: '' }),
    ).rejects.toBeInstanceOf(AiRequestError);
  });
});

describe('selectedCatalogModel', () => {
  it('resolves the server default when no model is selected', () => {
    const models = normalizeModels([{ id: 'default', name: 'Default' }]);
    expect(selectedCatalogModel(models, 'server', '', 'default')?.id).toBe('default');
    expect(selectedCatalogModel(models, 'custom', '', 'default')).toBeUndefined();
    expect(selectedCatalogModel(models, 'server', 'default', 'default')?.id).toBe(
      'default',
    );
    expect(selectedCatalogModel(null, 'server', '', 'default')).toBeUndefined();
  });
});
