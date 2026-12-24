// Shared HTTP client for tools: consistent timeout, retry, browser UA and size caps.
export const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

export type FetchOptions = {
  timeoutMs?: number
  retries?: number
  headers?: Record<string, string>
  maxBytes?: number
  method?: string
  body?: string
}

const DEFAULT_TIMEOUT = 10_000
const DEFAULT_MAX_BYTES = 3 * 1024 * 1024

export async function fetchResponse(url: string, options: FetchOptions = {}): Promise<Response> {
  const { timeoutMs = DEFAULT_TIMEOUT, retries = 1, headers = {}, method, body } = options
  let lastError: unknown = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: method ?? "GET",
        body,
        redirect: "follow",
        headers: {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/json,text/plain,*/*;q=0.8",
          ...headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status >= 500 && attempt < retries) {
        lastError = new Error(`HTTP ${res.status}`)
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)))
        continue
      }
      return res
    } catch (err) {
      lastError = err
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)))
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const res = await fetchResponse(url, options)
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split("?")[0]}: ${text.slice(0, 160)}`)
  return text
}

export async function fetchJson<T = any>(url: string, options: FetchOptions = {}): Promise<T> {
  const text = await fetchText(url, options)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`Invalid JSON from ${url.split("?")[0]}`)
  }
}

export async function fetchBuffer(
  url: string,
  options: FetchOptions = {},
): Promise<{ buffer: Uint8Array; contentType: string; finalUrl: string }> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const res = await fetchResponse(url, { ...options, headers: { Accept: "*/*", ...(options.headers ?? {}) } })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split("?")[0]}`)
  const declared = Number(res.headers.get("content-length") ?? "0")
  if (declared && declared > maxBytes) throw new Error(`Response too large (${declared} bytes)`)
  const arrayBuffer = await res.arrayBuffer()
  if (arrayBuffer.byteLength > maxBytes) throw new Error(`Response too large (${arrayBuffer.byteLength} bytes)`)
  return {
    buffer: new Uint8Array(arrayBuffer),
    contentType: res.headers.get("content-type") ?? "application/octet-stream",
    finalUrl: res.url || url,
  }
}
