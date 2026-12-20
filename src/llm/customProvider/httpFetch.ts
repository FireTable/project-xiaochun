/**
 * customProvider/httpFetch.ts — 跨端 OpenAI-compatible HTTP 请求适配器。
 *
 * - Tauri 桌面端 (Windows WebView2 / macOS WKWebView / Linux WebKitGTK)：
 *   走 `@tauri-apps/plugin-http`（原生 Rust reqwest），彻底绕过 WebView 的 CORS
 *   与 Private/Local Network Access 限制（例如 LM Studio 默认关闭 CORS 时
 *   `GET /v1/models` 仍会被服务器收到并返回 200，但 WebView 会拦截响应体并抛 TypeError）。
 * - Web 浏览器环境：直接走全局 `fetch`。
 * - `localhost` 回环容错：当目标为 `http(s)://localhost:...` 且首次连接抛网络异常
 *   （且未被主动 abort）时，自动回退尝试 `127.0.0.1`，避免 Windows 双栈下仅监听
 *   IPv4 的本地服务因 `::1` 连接失败导致探测异常。
 */

import { isTauri } from '@/lib/platform';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function toIpv4LoopbackFallback(url: string): string | null {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname === 'localhost') {
      parsed.hostname = '127.0.0.1';
      return parsed.toString();
    }
  } catch {
    // invalid URL — skip fallback
  }
  return null;
}

let tauriFetchPromise: Promise<FetchLike | null> | null = null;

function withTauriStrippedOrigin(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  // tauri-plugin-http (with `unsafe-headers`) removes the auto-injected WebView Origin header
  // when `Origin: ""` is passed, preventing 403 rejections on strict local servers like Ollama
  // (whose default OLLAMA_ORIGINS does not include Windows Tauri's `http://tauri.localhost`).
  if (!headers.has('origin')) {
    headers.set('Origin', '');
  }
  return { ...init, headers };
}

function loadTauriFetch(): Promise<FetchLike | null> {
  if (!tauriFetchPromise) {
    tauriFetchPromise = import('@tauri-apps/plugin-http')
      .then((mod) =>
        typeof mod?.fetch === 'function'
          ? ((input: string, init?: RequestInit) => mod.fetch(input, withTauriStrippedOrigin(init)))
          : null,
      )
      .catch((err) => {
        console.warn('[customProvider] @tauri-apps/plugin-http unavailable, falling back to browser fetch:', err);
        return null;
      });
  }
  return tauriFetchPromise;
}

async function resolveFetch(): Promise<FetchLike> {
  if (isTauri()) {
    const tauriFetch = await loadTauriFetch();
    if (tauriFetch) return tauriFetch;
  }
  return (input, init) => globalThis.fetch(input, init);
}

export async function providerFetch(url: string, init?: RequestInit): Promise<Response> {
  if (init?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const doFetch = await resolveFetch();
  if (init?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  try {
    return await doFetch(url, init);
  } catch (err) {
    if (init?.signal?.aborted) throw err;
    const fallbackUrl = toIpv4LoopbackFallback(url);
    if (!fallbackUrl) throw err;
    try {
      return await doFetch(fallbackUrl, init);
    } catch {
      throw err;
    }
  }
}
