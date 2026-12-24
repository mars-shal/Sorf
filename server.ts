import { Memory } from "./components/memory";
import { toolCheck, registerMcpTools } from "./components/agenticFunction";
import { backgroundServices } from "./util/backgroundApps";
import { Settings } from "./model/Database";
import { spawn, type Subprocess } from "bun";
import { readFileSync, existsSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { sanitizeReplyText } from "./util/text";
import { registerVoiceBridge } from "./util/voiceBridge";
import { processWhatsAppAutomation } from "./util/whatsappAutomation";
import { warmPromptCompress } from "./util/promptCompress";
import { processFlightWatches } from "./util/flightFares";
import { ensureBeatriceMemoryFolder } from "./util/beatriceMemory";
import { loadProfile, publicProfile } from "./util/assistantProfile";
import { pollInstagramInbox } from "./agentic_functions/instagramTools";

const ttsCache = new Map<string, { data: ArrayBuffer; ts: number }>();
const TTS_CACHE_MAX = 50;
const TTS_MAX_CHARS = Number(process.env.TTS_MAX_CHARS ?? 260);
const TTS_CHUNK_MAX_CHARS = Number(process.env.TTS_CHUNK_MAX_CHARS ?? 220);
const TTS_LOCAL_ENABLED = process.env.TTS_LOCAL_ENABLED !== "0";
const TTS_ENGINE = "kokoro";
const TTS_ALLOW_API_FALLBACK = process.env.TTS_ALLOW_API_FALLBACK !== "0";
const TTS_WARMUP_TIMEOUT_MS = Number(process.env.TTS_WARMUP_TIMEOUT_MS ?? 90000);
const STT_LOCAL_ENABLED = process.env.STT_LOCAL_ENABLED !== "0";
const STT_MODEL = process.env.WHISPER_MODEL ?? process.env.STT_MODEL ?? "base.en";
const STT_MAX_AUDIO_BYTES = Number(process.env.STT_MAX_AUDIO_BYTES ?? 20 * 1024 * 1024);

function hashStr(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return String(h);
}

function rememberTTS(key: string, data: ArrayBuffer) {
  ttsCache.set(key, { data, ts: Date.now() });
  if (ttsCache.size <= TTS_CACHE_MAX) return;

  let oldest = "";
  let oldestTs = Infinity;
  for (const [k, v] of ttsCache) {
    if (v.ts < oldestTs) {
      oldest = k;
      oldestTs = v.ts;
    }
  }
  ttsCache.delete(oldest);
}

function sendAudio(ws: any, id: string, audio: ArrayBuffer) {
  ws.send(JSON.stringify({ type: "tts-data", id, length: audio.byteLength }));
  ws.send(new Uint8Array(audio));
}

function sendStreamChunk(
  ws: any,
  id: string,
  chunk: Uint8Array,
  sampleRate = 22050,
  meta: { words?: Array<{ w: string; s: number; e: number }>; gapMs?: number } = {},
) {
  ws.send(JSON.stringify({
    type: "tts-stream-chunk",
    id,
    length: chunk.byteLength,
    sampleRate,
    channels: 1,
    format: "pcm_s16le",
    words: meta.words ?? [],
    gapMs: meta.gapMs ?? 0,
  }));
  ws.send(chunk);
}

function splitTTSChunks(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, " ")
    .match(/[^.!?]+[.!?]+|[^.!?]+$/g)
    ?.map((s) => s.trim())
    .filter(Boolean) ?? [];
  const chunks: string[] = [];

  for (const sentence of sentences.length ? sentences : [text.trim()]) {
    if (sentence.length > TTS_CHUNK_MAX_CHARS) {
      const words = sentence.split(/\s+/);
      let current = "";
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (next.length > TTS_CHUNK_MAX_CHARS && current) {
          chunks.push(current);
          current = word;
        } else {
          current = next;
        }
      }
      if (current) chunks.push(current);
      continue;
    }

    const last = chunks[chunks.length - 1];
    if (last && `${last} ${sentence}`.length <= TTS_CHUNK_MAX_CHARS) {
      chunks[chunks.length - 1] = `${last} ${sentence}`;
    } else {
      chunks.push(sentence);
    }
  }

  return chunks.map((chunk) => chunk.slice(0, TTS_MAX_CHARS)).filter(Boolean);
}

// Local TTS subprocess
const cancelledTtsIds = new Set<string>();
function ttsBaseId(id: string): string {
  return String(id ?? "").replace(/:\d+\/\d+$/, "");
}
let ttsProc: Subprocess | null = null;
let ttsMutex: Promise<void> = Promise.resolve();
let ttsBuffer = "";
let ttsWarmupStarted = false;
let ttsWarmupReady = false;
let ttsWarmupError: string | null = null;
let ttsWarmupStartedAt = 0;
let ttsWarmupFinishedAt = 0;
type TTSReadResult =
  | { done: false; value: Uint8Array }
  | { done: true; value?: Uint8Array };
type TTSReader = {
  read(): Promise<TTSReadResult>;
};
let ttsReader: TTSReader | null = null;

async function acquireTTS(): Promise<() => void> {
  let release: () => void;
  const prev = ttsMutex;
  ttsMutex = new Promise((r) => (release = r));
  await prev;
  return release!;
}

async function readTTSLine(): Promise<string | null> {
  const decoder = new TextDecoder();
  if (!ttsReader) throw new Error("TTS subprocess not running");
  try {
    while (true) {
      const newline = ttsBuffer.indexOf("\n");
      if (newline >= 0) {
        const line = ttsBuffer.slice(0, newline);
        ttsBuffer = ttsBuffer.slice(newline + 1);
        return line.trim() || null;
      }

      const { done, value } = await ttsReader.read();
      if (done) {
        const rest = ttsBuffer.trim();
        ttsBuffer = "";
        return rest || null;
      }

      ttsBuffer += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    console.error(`[server] Error reading TTS data: ${error}`);
    return null;
  }
}


// Local speech-to-text (Whisper) subprocess
let sttProc: Subprocess | null = null;
let sttMutex: Promise<void> = Promise.resolve();
let sttBuffer = "";
let sttReader: TTSReader | null = null;
let sttStartedAt = 0;
let sttReady = false;
let sttDevice: string | null = null;
let sttError: string | null = null;
let sttWarmupFinishedAt = 0;

async function acquireSTT(): Promise<() => void> {
  let release: () => void;
  const prev = sttMutex;
  sttMutex = new Promise((r) => (release = r));
  await prev;
  return release!;
}

async function readSTTLine(): Promise<string | null> {
  const decoder = new TextDecoder();
  if (!sttReader) throw new Error("STT subprocess not running");
  try {
    while (true) {
      const newline = sttBuffer.indexOf("\n");
      if (newline >= 0) {
        const line = sttBuffer.slice(0, newline);
        sttBuffer = sttBuffer.slice(newline + 1);
        return line.trim() || null;
      }

      const { done, value } = await sttReader.read();
      if (done) {
        const rest = sttBuffer.trim();
        sttBuffer = "";
        return rest || null;
      }

      sttBuffer += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    console.error(`[server] Error reading STT data: ${error}`);
    return null;
  }
}

async function writeSTTLine(payload:object) {
  if (!sttProc?.stdin) throw new Error("STT stdin not available");
  const encoded = new TextEncoder().encode(JSON.stringify(payload) + "\n");
  const stdin = sttProc.stdin as any;
  if (typeof stdin.getWriter === "function") {
    const writer = stdin.getWriter();
    await writer.write(encoded);
    writer.releaseLock();
  } else if (typeof stdin.write === "function") {
    stdin.write(encoded);
    if (typeof stdin.flush === "function") stdin.flush();
  } else {
    throw new Error("STT stdin is not writable");
  }
}

function spawnLocalSTT() {
  if (!STT_LOCAL_ENABLED) {
    console.log("[server] Local STT disabled");
    return;
  }

  const rootDir = dirname(import.meta.path);
  const script = join(rootDir, "stt", "whisper_server.py");
  if (!existsSync(script)) {
    sttError = `STT worker not found at ${script}`;
    console.log(`[server] ${sttError}`);
    return;
  }
  const winVenvPython = join(rootDir, "tts", ".venv", "Scripts", "python.exe");
  const venvPython = join(rootDir, "tts", ".venv", "bin", "python");
  const python = process.platform === "win32"
    ? (existsSync(winVenvPython) ? winVenvPython : "python")
    : (existsSync(venvPython) ? venvPython : "python3");
  try {
    sttProc = spawn([python, script], {
      cwd: rootDir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        WHISPER_MODEL: STT_MODEL,
      },
    });
    sttReader = (sttProc.stdout as ReadableStream<Uint8Array>).getReader() as TTSReader;
    sttStartedAt = Date.now();
    console.log(`[server] Local STT subprocess started (${STT_MODEL}, ${python} ${script})`);
    void waitForSTTReady();
  } catch (err) {
    sttError = `Failed to start local STT: ${err}`;
    console.log(`[server] ${sttError}`);
    sttProc = null;
  }
}

async function waitForSTTReady() {
  if (!sttProc) return;
  const release = await acquireSTT();
  try {
    while (true) {
      const line = await readSTTLine();
      if (!line) {
        sttError = "STT subprocess ended before it was ready";
        sttWarmupFinishedAt = Date.now();
        console.log(`[server] Local STT error — ${sttError}`);
        return;
      }
      let resp: any;
      try {
        resp = JSON.parse(line);
      } catch {
        continue;
      }
      if (resp.type === "ready") {
        sttReady = true;
        sttError = null;
        sttDevice = resp.device ? String(resp.device) : null;
        sttWarmupFinishedAt = Date.now();
        console.log(
          `[server] Local STT ready — model=${resp.model ?? STT_MODEL} device=${resp.device ?? "?"} load=${resp.load_ms ?? "?"}ms`,
        );
        return;
      }
      if (resp.type === "fatal") {
        sttError = String(resp.error ?? "STT failed to start");
        sttWarmupFinishedAt = Date.now();
        console.log(`[server] Local STT error — ${sttError}`);
        return;
      }
    }
  } catch (err) {
    sttError = String(err);
    sttWarmupFinishedAt = Date.now();
    console.log(`[server] Local STT error — ${sttError}`);
  } finally {
    release();
  }
}

function sttHealth() {
  return {
    enabled: STT_LOCAL_ENABLED,
    model: STT_MODEL,
    started: Boolean(sttProc),
    warming: Boolean(sttProc) && !sttReady && !sttError,
    ready: sttReady,
    error: sttError,
    device: sttDevice,
    warmupMs: sttStartedAt ? (sttWarmupFinishedAt || Date.now()) - sttStartedAt : 0,
  };
}

async function localTranscribe(
  audioBase64: string,
  id: string,
  mime: string,
): Promise<{ text: string; ms?: number } | { error: string }> {
  if (!sttProc) {
    return { error: sttError ?? (STT_LOCAL_ENABLED ? "Speech recognition is not running" : "Speech recognition is disabled") };
  }

  const release = await acquireSTT();
  try {
    await writeSTTLine({ type: "transcribe", id, audio: audioBase64, mime });

    while (true) {
      const line = await readSTTLine();
      if (!line) return { error: "Speech recognition subprocess closed unexpectedly" };

      let resp: any;
      try {
        resp = JSON.parse(line);
      } catch {
        continue;
      }
      if (resp.type === "ready") {
        sttReady = true;
        sttError = null;
        sttDevice = resp.device ? String(resp.device) : sttDevice;
        sttWarmupFinishedAt = Date.now();
        continue;
      }
      if (resp.type === "fatal") {
        sttError = String(resp.error ?? "Speech recognition failed to start");
        sttWarmupFinishedAt = Date.now();
        return { error: sttError };
      }
      if (resp.type === "transcription" && resp.id === id) {
        return { text: String(resp.text ?? "").trim(), ms: Number(resp.ms) || undefined };
      }
      if (resp.type === "error" && resp.id === id) {
        return { error: String(resp.error ?? "Transcription failed") };
      }
    }
  } catch (err) {
    return { error: String(err) };
  } finally {
    release();
  }
}

async function localTTS(text: string, id: string): Promise<ArrayBuffer | null> {
  if (!ttsProc) return null;

  const release = await acquireTTS();
  try {
    if (!ttsProc?.stdin) throw new Error("stdin not available");
    const payload = new TextEncoder().encode(JSON.stringify({ text, id }) + "\n");
    const stdin = ttsProc.stdin as any;
    if (typeof stdin.getWriter === "function") {
      const writer = stdin.getWriter();
      await writer.write(payload);
      writer.releaseLock();
    } else if (typeof stdin.write === "function") {
      stdin.write(payload);
      if (typeof stdin.flush === "function") stdin.flush();
    } else {
      throw new Error("stdin is not writable");
    }

    let resp: any = null;
    while (!resp) {
      const line = await readTTSLine();
      if (!line) return null;
      try {
        resp = JSON.parse(line);
      } catch {
        console.log(`[server] Local TTS ignored stdout — ${line.slice(0, 120)}`);
      }
    }
    if (resp.type === "error") {
      console.log(`[server] Local TTS error — ${resp.error} (id=${id})`);
      return null;
    }
    if (resp.path && existsSync(resp.path)) {
      const bytes = readFileSync(resp.path);
      const data = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      try {
        unlinkSync(resp.path);
      } catch {}
      console.log(
        `[server] Local TTS done — ${data.byteLength} bytes, ${resp.total_ms ?? "?"}ms total, ${resp.generation_ms ?? "?"}ms generation (id=${id})`,
      );
      return data;
    }
    return null;
  } catch (err) {
    console.log(`[server] Local TTS failed — ${err} (id=${id})`);
    return null;
  } finally {
    release();
  }
}

async function localTTSStream(ws: any, text: string, id: string): Promise<boolean> {
  if (!ttsProc) return false;
  const cancelKey = ttsBaseId(id);
  const isCancelled = () => cancelledTtsIds.has(cancelKey);

  const release = await acquireTTS();
  try {
    if (!ttsProc?.stdin) throw new Error("stdin not available");
    const payload = new TextEncoder().encode(JSON.stringify({ text, id, stream: true }) + "\n");
    const stdin = ttsProc.stdin as any;
    if (typeof stdin.getWriter === "function") {
      const writer = stdin.getWriter();
      await writer.write(payload);
      writer.releaseLock();
    } else if (typeof stdin.write === "function") {
      stdin.write(payload);
      if (typeof stdin.flush === "function") stdin.flush();
    } else {
      throw new Error("stdin is not writable");
    }

    let sampleRate = 22050;
    let chunks = 0;
    let bytes = 0;
    const started = performance.now();

    while (true) {
      const line = await readTTSLine();
      if (!line) return false;

      let resp: any;
      try {
        resp = JSON.parse(line);
      } catch {
        console.log(`[server] Local TTS stream ignored stdout — ${line.slice(0, 120)}`);
        continue;
      }

      if (resp.type === "error") {
        console.log(`[server] Local TTS stream error — ${resp.error} (id=${id})`);
        if (!isCancelled()) ws.send(JSON.stringify({ type: "tts-error", id, error: resp.error }));
        return true;
      }

      if (resp.type === "stream-start") {
        sampleRate = resp.sample_rate ?? sampleRate;
        if (!isCancelled()) {
          ws.send(JSON.stringify({
            type: "tts-stream-start",
            id,
            sampleRate,
            channels: resp.channels ?? 1,
            format: resp.format ?? "pcm_s16le",
          }));
        }
        continue;
      }

      if (resp.type === "stream-chunk") {
        const chunk = Uint8Array.from(Buffer.from(resp.data ?? "", "base64"));
        chunks++;
        bytes += chunk.byteLength;
        const words = Array.isArray(resp.words)
          ? resp.words
              .map((w: any) => ({
                w: String(w?.w ?? ""),
                s: Number(w?.s ?? 0),
                e: Number(w?.e ?? 0),
              }))
              .filter((w: { w: string; s: number; e: number }) => w.w && Number.isFinite(w.s) && Number.isFinite(w.e))
          : [];
        if (!isCancelled()) {
          sendStreamChunk(ws, id, chunk, sampleRate, {
            words,
            gapMs: Number(resp.gap_ms ?? 0) || 0,
          });
        }
        continue;
      }

      if (resp.type === "stream-end") {
        const elapsed = (performance.now() - started).toFixed(0);
        const cancelled = isCancelled();
        cancelledTtsIds.delete(cancelKey);
        if (!cancelled) {
          ws.send(JSON.stringify({
            type: "tts-stream-end",
            id,
            chunks,
            length: bytes,
            elapsedMs: Number(elapsed),
          }));
        }
        console.log(`[server] Local TTS stream done${cancelled ? " (cancelled)" : ""} — ${bytes} bytes in ${elapsed}ms over ${chunks} chunks (id=${id})`);
        return true;
      }
    }
  } catch (err) {
    console.log(`[server] Local TTS stream failed — ${err} (id=${id})`);
    return false;
  } finally {
    release();
  }
}

function warmLocalTTS() {
  if (ttsWarmupStarted || !ttsProc) return;
  ttsWarmupStarted = true;
  ttsWarmupStartedAt = Date.now();

  setTimeout(() => {
    if (ttsWarmupReady || ttsWarmupError) return;
    ttsWarmupError = `Timed out after ${TTS_WARMUP_TIMEOUT_MS}ms`;
    console.log(`[server] Local TTS warmup timed out after ${TTS_WARMUP_TIMEOUT_MS}ms`);
  }, TTS_WARMUP_TIMEOUT_MS);

  localTTS("Hi.", "__warmup")
    .then((audio) => {
      if (audio) {
        ttsWarmupReady = true;
        ttsWarmupError = null;
        ttsWarmupFinishedAt = Date.now();
        console.log(`[server] Local TTS warmup done — ${audio.byteLength} bytes`);
        return;
      }
      ttsWarmupReady = false;
      ttsWarmupError = "Warmup did not return audio";
      ttsWarmupFinishedAt = Date.now();
      console.log("[server] Local TTS warmup failed — no audio returned");
    })
    .catch((err) => {
      ttsWarmupReady = false;
      ttsWarmupError = String(err);
      ttsWarmupFinishedAt = Date.now();
      console.log(`[server] Local TTS warmup failed — ${err}`);
    });
}

async function checkOpenWA(): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch("http://127.0.0.1:2785/api/docs", {
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function healthResponse(): Promise<Response> {
  const settings = await Settings.create();
  const openwaService = await checkOpenWA();
  const openwa = openwaService && await settings.getBoolean("OPENWA_CONNECTED");
  const openwaQrPath = await settings.getString("OPENWA_QR_PATH", "");
  const openwaQrCode = await settings.getString("OPENWA_QR_CODE", "");
  const apiReady = Boolean(process.env.TTS_KEY);
  const localReady = TTS_LOCAL_ENABLED && ttsWarmupReady;
  const localUnavailable = TTS_LOCAL_ENABLED && Boolean(ttsWarmupError);
  const payload = {
    backend: true,
    openwaService,
    openwa,
    openwaSessionStatus: await settings.get("OPENWA_SESSION_STATUS"),
    openwaQrPath: openwaQrPath && existsSync(openwaQrPath) ? openwaQrPath : "",
    openwaQrCode: openwaQrCode || "",
    tts: {
      mode: TTS_LOCAL_ENABLED ? "local" : "api",
      engine: TTS_LOCAL_ENABLED ? TTS_ENGINE : "api",
      started: Boolean(ttsProc),
      warming: ttsWarmupStarted && !ttsWarmupReady && !ttsWarmupError,
      ready: localReady || (!TTS_LOCAL_ENABLED && apiReady),
      error: ttsWarmupError,
      warmupMs: ttsWarmupStartedAt
        ? (ttsWarmupFinishedAt || Date.now()) - ttsWarmupStartedAt
        : 0,
    },
    stt: sttHealth(),
    ready: openwa && (apiReady || localReady || localUnavailable),
  };

  return new Response(JSON.stringify(payload), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function spawnLocalTTS() {
  if (!TTS_LOCAL_ENABLED) {
    console.log("[server] Local TTS disabled; using YarngPT API");
    return;
  }

  const ttsDir = join(dirname(import.meta.path), "tts");
  const script = "kokoro_server.py";
  if (!existsSync(join(ttsDir, script))) {
    console.log(`[server] TTS ${script} not found, skipping local TTS`);
    return;
  }
  const winVenvPython = join(ttsDir, ".venv", "Scripts", "python.exe");
  const venvPython = join(ttsDir, ".venv", "bin", "python");
  const python = process.platform === "win32"
    ? (existsSync(winVenvPython) ? ".\\.venv\\Scripts\\python.exe" : "python")
    : (existsSync(venvPython) ? "./.venv/bin/python" : "python3");
  try {
    ttsProc = spawn([python, script], {
      cwd: ttsDir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
      },
    });
    ttsReader = (ttsProc.stdout as ReadableStream<Uint8Array>).getReader() as TTSReader;
    console.log(`[server] Local TTS subprocess started (${TTS_ENGINE}, ${python} ${script})`);
    warmLocalTTS();
  } catch (err) {
    console.log(`[server] Failed to start local TTS: ${err}`);
    ttsProc = null;
  }
}

async function fetchTTS(ws: any, text: string, id: string) {
  // Test/automation toggle: skip automatic reply TTS (local voice-note tool still works).
  if (process.env.TTS_DISABLE === "1") {
    try { ws.send(JSON.stringify({ type: "tts-error", id, error: "TTS disabled" })); } catch {}
    return;
  }
  if (cancelledTtsIds.has(ttsBaseId(id))) return;
  const chunks = splitTTSChunks(text);
  if (chunks.length > 1) {
    console.log(`[server] TTS chunking — ${chunks.length} chunks (id=${id})`);
    for (let i = 0; i < chunks.length; i++) {
      if (cancelledTtsIds.has(ttsBaseId(id))) break;
      await fetchTTS(ws, chunks[i]!, `${id}:${i + 1}/${chunks.length}`);
    }
    return;
  }

  const truncated = chunks[0] ?? text.slice(0, TTS_MAX_CHARS);
  const key = hashStr(truncated);

  const cached = ttsCache.get(key);
  if (cached) {
    console.log(`[server] TTS cache hit (id=${id})`);
    sendAudio(ws, id, cached.data);
    return;
  }

  // Try local TTS first
  if (ttsProc) {
    const streamed = await localTTSStream(ws, truncated, id);
    if (streamed) return;
    console.log(`[server] Local TTS stream unavailable, trying local file TTS (id=${id})`);

    const localAudio = await localTTS(truncated, id);
    if (localAudio) {
      rememberTTS(key, localAudio);
      sendAudio(ws, id, localAudio);
      return;
    }
    console.log(
      `[server] Local TTS unavailable, falling back to API (id=${id})`,
    );
    if (!TTS_ALLOW_API_FALLBACK) {
      ws.send(JSON.stringify({ type: "tts-error", id, error: "Local TTS unavailable" }));
      return;
    }
  }

  
  // Fall back to Yarngpt API
  const ttsKey = process.env.TTS_KEY
  if (!ttsKey) {
    console.log(`[server] TTS skipped — TTS_KEY not configured (id=${id})`)
    ws.send(JSON.stringify({ type: "tts-error", id, error: "TTS_KEY not configured" }))
    return
  }

  console.log(`[server] TTS start — fetching YarngPT API (id=${id}, origLen=${text.length}, truncatedTo=${truncated.length})`)
  const t0 = performance.now()
  try {
    const res = await fetch("https://yarngpt.ai/api/v1/tts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ttsKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: truncated, voice: "Idera", response_format: "mp3" }),
    })
    if (!res.ok) {
      console.log(`[server] TTS API returned ${res.status} (id=${id})`)
      ws.send(JSON.stringify({ type: "tts-error", id, error: `TTS API ${res.status}` }))
      return
    }
    const audioBuffer = await res.arrayBuffer()
    const elapsed = (performance.now() - t0).toFixed(0)
    console.log(`[server] TTS done — ${audioBuffer.byteLength} bytes in ${elapsed}ms (id=${id})`)

    rememberTTS(key, audioBuffer)
    sendAudio(ws, id, audioBuffer)
  } catch (err) {
    console.log(`[server] TTS error — ${err} (id=${id})`)
    ws.send(JSON.stringify({ type: "tts-error", id, error: String(err) }))
  }
  
}

const PORT = 9876;
let memory: Memory;
try {
  memory = await Memory.create();
  await backgroundServices();
} catch (err) {
  console.error("[server] initialization failed:", err);
  process.exit(1);
}

spawnLocalTTS();
spawnLocalSTT();

const healthClients = new Set<any>();

setInterval(async () => {
  if (healthClients.size === 0) return;
  const payload = await (async () => {
    const settings = await Settings.create();
    const openwaService = await checkOpenWA();
    const openwa = openwaService && await settings.getBoolean("OPENWA_CONNECTED");
    const openwaQrPath = await settings.getString("OPENWA_QR_PATH", "");
    const openwaQrCode = await settings.getString("OPENWA_QR_CODE", "");
    const apiReady = Boolean(process.env.TTS_KEY);
    const localReady = TTS_LOCAL_ENABLED && ttsWarmupReady;
    const localUnavailable = TTS_LOCAL_ENABLED && Boolean(ttsWarmupError);
    return {
      type: "health",
      backend: true,
      openwaService,
      openwa,
      openwaSessionStatus: await settings.get("OPENWA_SESSION_STATUS"),
      openwaQrPath: openwaQrPath && existsSync(openwaQrPath) ? openwaQrPath : "",
      openwaQrCode: openwaQrCode || "",
      tts: {
        mode: TTS_LOCAL_ENABLED ? "local" : "api",
        engine: TTS_LOCAL_ENABLED ? TTS_ENGINE : "api",
        started: Boolean(ttsProc),
        warming: ttsWarmupStarted && !ttsWarmupReady && !ttsWarmupError,
        ready: localReady || (!TTS_LOCAL_ENABLED && apiReady),
        error: ttsWarmupError,
        warmupMs: ttsWarmupStartedAt
          ? (ttsWarmupFinishedAt || Date.now()) - ttsWarmupStartedAt
          : 0,
      },
      stt: sttHealth(),
      ready: openwa && (apiReady || localReady || localUnavailable),
    };
  })();
  const msg = JSON.stringify(payload);
  for (const ws of healthClients) {
    try { ws.send(msg); } catch {}
  }
}, 1200);

registerVoiceBridge({ transcribe: localTranscribe, tts: localTTS })
ensureBeatriceMemoryFolder()
setTimeout(() => warmPromptCompress(), 4000)
try {
  await registerMcpTools()
} catch (err) {
  console.warn("[server] MCP init failed:", err);
}

// Announce reminders / VIP alerts / scheduled-message confirmations through
// the normal reply + TTS pipeline so they appear and speak in Beatrice.
const announceToClients = (text: string, id: string) => {
  const clean = sanitizeReplyText(text);
  for (const client of healthClients) {
    try {
      client.send(JSON.stringify({ type: "reply", id, text: clean, followUps: [] }));
      void fetchTTS(client, clean, id);
    } catch {}
  }
};

setTimeout(() => { void processWhatsAppAutomation(announceToClients); }, 15000);
setInterval(() => { void processWhatsAppAutomation(announceToClients); }, 30000);

// Flight fare watches: first check shortly after boot, then every 3 hours.
setTimeout(() => { void processFlightWatches(announceToClients); }, 90000);
setInterval(() => { void processFlightWatches(announceToClients); }, 3 * 60 * 60 * 1000);

// Instagram DMs (read-only, conservative 5-minute poll; no-op without credentials).
setTimeout(() => { void pollInstagramInbox(announceToClients); }, 45000);
setInterval(() => { void pollInstagramInbox(announceToClients); }, 300000);

Bun.serve({
  port: PORT,
  fetch(req, server) {
    try {
      const url = new URL(req.url);
      if ((req.method === "GET" || req.method === "OPTIONS") && url.pathname === "/profile") {
        if (req.method === "OPTIONS") {
          return new Response(null, {
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET, OPTIONS",
            },
          });
        }
        return new Response(JSON.stringify(publicProfile(loadProfile())), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    } catch {}
    if (server.upgrade(req)) return;
    return new Response(null, { status: 426 });
  },
  websocket: {
    open(ws) {
      healthClients.add(ws);
    },
    close(ws) {
      healthClients.delete(ws);
    },
    async message(ws, data) {
      try {
        const msg = JSON.parse(data.toString());
        const { type, text, id } = msg;

        if (type === "cancel") {
          const ids: string[] = Array.isArray(msg.ids) ? msg.ids.map(String) : [String(id ?? msg.baseId ?? "")];
          for (const value of ids) {
            if (value) cancelledTtsIds.add(ttsBaseId(value));
          }
          while (cancelledTtsIds.size > 60) {
            const first = cancelledTtsIds.values().next().value;
            if (!first) break;
            cancelledTtsIds.delete(first);
          }
          console.log(`[server] ← cancel TTS (${ids.filter(Boolean).join(", ")})`);
          return;
        } else if (type === "message") {
          console.log(`[server] ← message (id=${id})`);
          const t0 = performance.now();
          const response = await memory.processMessage(text, (event) => {
            ws.send(JSON.stringify({ type: "tool-status", ...event }));
          }, { origin: typeof msg.origin === "string" ? msg.origin : "text" });
          const reply = sanitizeReplyText(response.reply);
          const followUps = (response.followUps ?? []).map((item) => sanitizeReplyText(item)).filter(Boolean);
          const elapsed = (performance.now() - t0).toFixed(0);
          console.log(
            `[server] → reply (id=${id}, ${reply.length} chars, ${elapsed}ms)`,
          );
          ws.send(JSON.stringify({ type: "reply", id, text: reply, followUps }));

          console.log(`[server] → auto-triggering TTS (id=${id})`);
          fetchTTS(ws, reply, id);
        } else if (type === "tool") {
          const { toolName, args } = msg;
          console.log(`[server] ← tool call (id=${id}, tool=${toolName})`);
          const result = await toolCheck(toolName ?? text, args ?? "");
          ws.send(JSON.stringify({ type: "tool-result", id, result }));
        } else if (type === "tts") {
          console.log(`[server] ← manual TTS request (id=${id})`);
          fetchTTS(ws, msg.text, id);
        } else if (type === "transcribe") {
          const audio = typeof msg.audio === "string" ? msg.audio : "";
          const mime = typeof msg.mime === "string" ? msg.mime : "audio/webm";
          const reqId = String(id ?? "");
          console.log(`[server] ← transcribe (id=${reqId}, ~${Math.round(audio.length * 0.75)} bytes, ${mime})`);
          if (!audio) {
            ws.send(JSON.stringify({ type: "transcription", id: reqId, text: "", error: "Audio is required" }));
            return;
          }
          if (audio.length * 0.75 > STT_MAX_AUDIO_BYTES) {
            ws.send(JSON.stringify({ type: "transcription", id: reqId, text: "", error: "Audio clip is too large" }));
            return;
          }
          const t0 = performance.now();
          const result = await localTranscribe(audio, reqId, mime);
          if ("error" in result) {
            console.log(`[server] transcribe error — ${result.error} (id=${reqId})`);
            ws.send(JSON.stringify({ type: "transcription", id: reqId, text: "", error: result.error }));
          } else {
            const elapsed = (performance.now() - t0).toFixed(0);
            console.log(`[server] → transcription (id=${reqId}, ${result.text.length} chars, ${elapsed}ms): "${result.text.slice(0, 80)}"`);
            ws.send(JSON.stringify({ type: "transcription", id: reqId, text: result.text }));
          }
        }
      } catch (err) {
        let id: string | undefined;
        try {
          id = JSON.parse(data.toString())?.id;
        } catch {}
        const error = String(err);
        console.error(`[server] websocket error${id ? ` (id=${id})` : ""}: ${error}`);
        ws.send(JSON.stringify({ type: "error", id, error, text: error }));
      }
    },
  },
});

console.log(`${loadProfile().name} backend running on ws://localhost:${PORT}`);
