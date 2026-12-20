import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const tauriFetchMock = vi.fn();

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: (...args: any[]) => tauriFetchMock(...args),
}));

import { providerFetch, toIpv4LoopbackFallback } from '../httpFetch';
import { probeProvider, completeOnce, streamCompletion } from '../client';
import { probeAllKnownTemplates } from '../index';
import { KNOWN_LLM_TEMPLATES, type ProviderProfile } from '../types';

const LM_STUDIO_ISSUE_1_PAYLOAD = {
  data: [
    { id: 'ornith-1.5-9b-mtp', object: 'model', owned_by: 'organization_owner' },
    { id: 'olmoe-1b-7b-0924', object: 'model', owned_by: 'organization_owner' },
    { id: 'ternary-bonsai-2-27b', object: 'model', owned_by: 'organization_owner' },
    { id: 'nvidia-nemotron-3.5-bolt-e4b', object: 'model', owned_by: 'organization_owner' },
    { id: 'lfm2.5-vl-3b', object: 'model', owned_by: 'organization_owner' },
    { id: 'nvidia-nemotron-labs-dory1.0-4b', object: 'model', owned_by: 'organization_owner' },
    { id: 'qwen3.8-9b-distill', object: 'model', owned_by: 'organization_owner' },
    { id: 'entitydeletr/eagle3-gpt-oss-20b-gguf/eagle3-gpt-oss-20b.gguf', object: 'model', owned_by: 'organization_owner' },
    { id: 'entitydeletr/eagle3-gpt-oss-20b-gguf/model.gguf', object: 'model', owned_by: 'organization_owner' },
    { id: 'gpt-oss-20b-dflash', object: 'model', owned_by: 'organization_owner' },
    { id: 'gemma-4-e2b-uncensored-hauhaucs-aggressive', object: 'model', owned_by: 'organization_owner' },
    { id: 'gemma-4-e2b-uncensored-hauhaucs-aggressive-q6_k_p', object: 'model', owned_by: 'organization_owner' },
    { id: 'text-embedding-nomic-embed-text-v1.5', object: 'model', owned_by: 'organization_owner' },
    { id: 'openai/gpt-oss-20b', object: 'model', owned_by: 'organization_owner' },
  ],
  object: 'list',
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('customProvider httpFetch & client', () => {
  const origWindow = globalThis.window;

  beforeEach(() => {
    vi.restoreAllMocks();
    tauriFetchMock.mockReset();
    if (typeof globalThis.window !== 'undefined') {
      delete (globalThis.window as any).__TAURI_INTERNALS__;
    }
  });

  afterEach(() => {
    if (typeof origWindow === 'undefined') {
      delete (globalThis as any).window;
    } else {
      delete (globalThis.window as any).__TAURI_INTERNALS__;
    }
  });

  describe('toIpv4LoopbackFallback', () => {
    it('rewrites http/https localhost URLs to 127.0.0.1 preserving port and path', () => {
      expect(toIpv4LoopbackFallback('http://localhost:1234/v1/models')).toBe(
        'http://127.0.0.1:1234/v1/models',
      );
      expect(toIpv4LoopbackFallback('https://localhost:8443/v1/models?x=1')).toBe(
        'https://127.0.0.1:8443/v1/models?x=1',
      );
      expect(toIpv4LoopbackFallback('http://localhost/v1/models')).toBe(
        'http://127.0.0.1/v1/models',
      );
    });

    it('returns null for non-localhost or invalid URLs', () => {
      expect(toIpv4LoopbackFallback('http://127.0.0.1:1234/v1/models')).toBeNull();
      expect(toIpv4LoopbackFallback('https://api.openai.com/v1/models')).toBeNull();
      expect(toIpv4LoopbackFallback('not a url')).toBeNull();
    });
  });

  describe('providerFetch transport selection & loopback fallback', () => {
    it('uses @tauri-apps/plugin-http fetch in Tauri desktop environment (bypassing WebView CORS)', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      const browserFetchSpy = vi.spyOn(globalThis, 'fetch');
      tauriFetchMock.mockResolvedValueOnce(makeJsonResponse(LM_STUDIO_ISSUE_1_PAYLOAD));

      const res = await probeProvider('http://localhost:1234/v1', '');

      expect(browserFetchSpy).not.toHaveBeenCalled();
      expect(tauriFetchMock).toHaveBeenCalledWith(
        'http://localhost:1234/v1/models',
        expect.objectContaining({ method: 'GET' }),
      );
      const passedHeaders = new Headers(tauriFetchMock.mock.calls[0][1]?.headers);
      expect(passedHeaders.has('origin')).toBe(true);
      expect(passedHeaders.get('origin')).toBe('');
      expect(res.ok).toBe(true);
      expect(res.models).toHaveLength(14);
      expect(res.models[0]).toBe('ornith-1.5-9b-mtp');
      expect(res.models[13]).toBe('openai/gpt-oss-20b');
    });

    it('uses globalThis.fetch in Web browser environment without injecting Origin header', async () => {
      (globalThis as any).window = {};
      const browserFetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(makeJsonResponse(LM_STUDIO_ISSUE_1_PAYLOAD));

      const res = await probeProvider('http://localhost:1234/v1/', '');

      expect(tauriFetchMock).not.toHaveBeenCalled();
      expect(browserFetchSpy).toHaveBeenCalledWith(
        'http://localhost:1234/v1/models',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(browserFetchSpy.mock.calls[0][1]?.headers).toBeUndefined();
      expect(res.ok).toBe(true);
      expect(res.models).toHaveLength(14);
    });

    it('falls back from localhost to 127.0.0.1 on network error', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock
        .mockRejectedValueOnce(new Error('tcp connect error: connection refused ([::1]:1234)'))
        .mockResolvedValueOnce(makeJsonResponse(LM_STUDIO_ISSUE_1_PAYLOAD));

      const res = await probeProvider('http://localhost:1234/v1', '');

      expect(tauriFetchMock).toHaveBeenCalledTimes(2);
      expect(tauriFetchMock.mock.calls[0][0]).toBe('http://localhost:1234/v1/models');
      expect(tauriFetchMock.mock.calls[1][0]).toBe('http://127.0.0.1:1234/v1/models');
      expect(res.ok).toBe(true);
      expect(res.models).toHaveLength(14);
    });

    it('does not fall back when request was aborted', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      const controller = new AbortController();
      tauriFetchMock.mockImplementationOnce(() => {
        controller.abort();
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      });

      await expect(
        providerFetch('http://localhost:1234/v1/models', { signal: controller.signal }),
      ).rejects.toThrow();
      expect(tauriFetchMock).toHaveBeenCalledTimes(1);
    });

    it('rethrows original error when both localhost and 127.0.0.1 fail', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock
        .mockRejectedValueOnce(new Error('primary refused'))
        .mockRejectedValueOnce(new Error('fallback refused'));

      await expect(providerFetch('http://localhost:1234/v1/models')).rejects.toThrow('primary refused');
      expect(tauriFetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not retry non-localhost hosts on network error', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock.mockRejectedValueOnce(new Error('dns failed'));

      await expect(providerFetch('https://api.openai.com/v1/models')).rejects.toThrow('dns failed');
      expect(tauriFetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('probeProvider & probeAllKnownTemplates', () => {
    it('detects LM Studio template via Tauri HTTP plugin when other local ports are down', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock.mockImplementation(async (url: string) => {
        if (url === 'http://localhost:1234/v1/models') {
          return makeJsonResponse(LM_STUDIO_ISSUE_1_PAYLOAD);
        }
        throw new Error('connection refused');
      });

      const results = await probeAllKnownTemplates('', KNOWN_LLM_TEMPLATES, 1000);
      const lm = results.find((r) => r.template.id === 'lm-studio');
      expect(lm?.ok).toBe(true);
      if (lm?.ok) {
        expect(lm.models).toHaveLength(14);
        expect(lm.models).toContain('openai/gpt-oss-20b');
      }
      const ollama = results.find((r) => r.template.id === 'ollama');
      expect(ollama?.ok).toBe(false);
    });

    it('aborts and returns timeout when endpoint hangs past timeoutMs', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      let observedSignal: AbortSignal | undefined;
      tauriFetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
        observedSignal = init?.signal ?? undefined;
        return new Promise(() => {});
      });

      const [res] = await probeAllKnownTemplates(
        '',
        [KNOWN_LLM_TEMPLATES.find((t) => t.id === 'lm-studio')!],
        40,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe('timeout');
      expect(observedSignal?.aborted).toBe(true);
    });

    it('returns HTTP error cleanly on non-2xx status', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

      const res = await probeProvider('https://api.openai.com/v1', '');
      expect(res).toEqual({ ok: false, models: [], error: 'HTTP 401' });
    });

    it('filters out malformed model entries lacking an id', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock.mockResolvedValueOnce(
        makeJsonResponse({
          data: [{ id: 'valid-model' }, {}, { id: null }, { id: '  ' }, { id: 'second-model' }],
        }),
      );

      const res = await probeProvider('http://localhost:1234/v1', '');
      expect(res).toEqual({ ok: true, models: ['valid-model', 'second-model'] });
    });

    it('propagates external AbortSignal to abort all in-flight template probes immediately', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      const signals: AbortSignal[] = [];
      let started = 0;
      let markAllStarted!: () => void;
      const allStarted = new Promise<void>((r) => {
        markAllStarted = r;
      });
      tauriFetchMock.mockImplementation((_url: string, init?: RequestInit) => {
        const sig = init?.signal;
        if (sig) signals.push(sig);
        started += 1;
        if (started === 2) markAllStarted();
        return new Promise((_resolve, reject) => {
          if (sig?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          sig?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      });

      const external = new AbortController();
      const pending = probeAllKnownTemplates('', KNOWN_LLM_TEMPLATES.slice(0, 2), 5000, {
        signal: external.signal,
      });
      await allStarted;
      external.abort();

      const results = await pending;
      expect(results).toHaveLength(2);
      expect(results.every((r) => !r.ok)).toBe(true);
      expect(signals).toHaveLength(2);
      expect(signals.every((s) => s.aborted)).toBe(true);
    });
  });

  describe('completeOnce & streamCompletion via Tauri HTTP plugin', () => {
    const profile: ProviderProfile = {
      id: 'lm-1',
      name: 'LM Studio',
      protocol: 'openai-compatible',
      baseURL: 'http://localhost:1234/v1',
      apiKey: '',
      model: 'openai/gpt-oss-20b',
      createdAt: 1,
    };

    it('sends POST /chat/completions via Tauri plugin in desktop mode', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      tauriFetchMock.mockResolvedValueOnce(
        makeJsonResponse({
          choices: [{ message: { content: 'Hello from LM Studio!' } }],
        }),
      );

      const reply = await completeOnce(profile, {
        model: profile.model,
        messages: [{ role: 'user', content: 'hi' }],
      });

      expect(reply).toBe('Hello from LM Studio!');
      expect(tauriFetchMock).toHaveBeenCalledWith(
        'http://localhost:1234/v1/chat/completions',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('streams SSE chunks via Tauri plugin in desktop mode', async () => {
      (globalThis as any).window = { __TAURI_INTERNALS__: {} };
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n'),
          );
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"there"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
          );
          controller.close();
        },
      });
      tauriFetchMock.mockResolvedValueOnce(new Response(stream, { status: 200 }));

      const chunks: string[] = [];
      for await (const c of streamCompletion(profile, {
        model: profile.model,
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        if (c.content) chunks.push(c.content);
      }
      expect(chunks.join('')).toBe('Hi there');
    });
  });
});
