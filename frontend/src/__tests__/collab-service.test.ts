import { describe, expect, it } from 'vitest';
import { collabWsBase, collabWsUrl } from '../services/collabService';

describe('collab WebSocket URLs', () => {
  it('resolves a relative API base against the page origin', () => {
    expect(collabWsBase('/api', 'http://localhost:5173/projects/abc')).toBe(
      'ws://localhost:5173/api/collab/ws',
    );
    expect(collabWsUrl('/api', 'abc', 'http://localhost:5173/projects/abc')).toBe(
      'ws://localhost:5173/api/collab/ws/abc',
    );
  });
  it('keeps an absolute backend host and switches to wss on https', () => {
    expect(collabWsUrl('http://127.0.0.1:8001/api', 'abc', 'http://localhost:5173/')).toBe(
      'ws://127.0.0.1:8001/api/collab/ws/abc',
    );
    expect(collabWsUrl('/api/', 'abc', 'https://velxio.test/projects')).toBe(
      'wss://velxio.test/api/collab/ws/abc',
    );
  });
});
