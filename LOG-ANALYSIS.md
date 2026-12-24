# F.R.I.D.A.Y — Log Analysis (accuracy & efficiency audit)

*Source: `log/` — logger.log (10.6MB, 793k lines), background.log, backend.log, friday-ui.log, agenticFunction.log. Date of audit: 2026-12-19.*

## The pipeline (as observed in the logs)
Every user turn runs: **keyword extraction (LLM call) → embedding similarity vs threshold 0.75 → tool decision (toolCheck) → LLM reply**, then the whole conversation history is re-logged.

---

## Accuracy

### 1. Tool routing — ~62 tool calls, 16 distinct tools
**Roughly 7 in 10 calls were routed to a sensible tool; ~3 in 10 had broken arguments or went to the wrong tool.**

Broken args (the model hallucinated or leaked template text):
- `translate(Translate text from one language to another.)` — the arg is the tool's *description*, not text to translate
- `search(Search the web for)` — a UI prefix leaked into the query
- `stock(stock)` — arg is the tool's own name; no ticker/exchange
- `getMessages(<newSessionId>|recent|10)` — **a template placeholder leaked straight into the arg**
- `summarizeDocuments(can u summarize all my get notes for me)` ×5 — full user sentence (typos and all) passed instead of extracted references
- `Directions(i need to vicroria islang)` / `Directions(can u provide to london)` — whole sentence incl. filler words as destination

Wrong-tool routing:
- `"alright were am i rn"` → **no tool call at all**, answered "Yes, you are!" (location intent missed completely)
- `"who scored last in the world cup"` → `getMessages` (should be `search`)
- `"getMessages(hey)"`, `getMessages(heyy)`, `getMessages(you here)`, `getMessages(alright then)` — greetings/noise routed into message search (7+ wasted calls)

Correct and clean (proof the good path works):
- `math(convert 300mm to m)` ✅, `weather(near me)` ✅, `search(who is elon musk)` ✅, `search(jollof recipe)` ✅, `sendText(centric|yo)` ✅, `setSetting(ALLOW_WEB_SEARCH|false)` ✅, `getMessages(09132692772 exists)` ✅

### 2. Empty model responses — 11.6% of turns
Of 1,093 logged conversation entries, **127 have an empty `Bot:` response**. Roughly 1 in 9 turns the model returned nothing.

### 3. Similarity gate is effectively dead
- 395,304 similarity scores logged against threshold **0.75** → only **495 (0.13%)** pass.
- Score distribution: 0.2–0.4 → 55%, 0.4–0.6 → 34%, 0.6–0.75 → 7%. The gate almost never opens, so memory-recall/similarity-triggered behavior is dead weight in practice.
- **19 scores exceed 1.0** (`1.0000000000000002`) — cosine similarity can't; that's a normalization/float-epsilon bug.

### 4. Keyword classifier drift
164 keyword calls: labels include `Confused` **and** `Confusion`, `Lost`, `Mystery`, `Request`, `Question` — the taxonomy isn't stable, so downstream keyword-based logic can't rely on it.

### 5. WhatsApp connection (background.log)
- **479 × "QR unavailable (400)"** polls — fixed-interval polling with no backoff.
- **24 failed session starts** for one session id (`d0bb4aa6…`), 3+ for others, 1 socket-closed sync failure — hammering before `b93ba86b…` finally went `ready` on Jun 26 11:10.

### 6. TTS crashes (backend.log)
- **6 × BrokenPipeError** — the TTS subprocess dies because `print()` during model load hits a closed/full stdout pipe. Two crashes cascade (`download_file` → `json_line` → dead).
- **PortAudio not found** ×3 → audio playback silently disabled.
- Paths still point at `~/Documents/projects/StudyBuddy/tts/…` (pre-move paths — see `.archive/SESSIONS.md`).

### 7. UI (friday-ui.log)
9 × `GetVSyncParametersIfAvailable() failed` — Electron GPU/vsync noise, cosmetic.

---

## Efficiency

| Metric | Value | Verdict |
|---|---|---|
| Similarity scores computed | 395,304 | **98.1% redundant** — only 7,650 unique values; e.g. `0.5052…` computed 1,104×. No embedding cache |
| Conversation history logging | 102 real turns → **1,093 replay entries (~10.7×)** | Quadratic: each turn re-logs the entire history and it grows every turn |
| Keyword extraction calls | 164 calls / 123 unique queries | **25% duplicate LLM calls** — no per-query cache |
| `logger.log` timestamps | **0** in 793k lines | Zero latency instrumentation; only TTS logs ms (`warmup 18.7s; generation 0.8–4.4s`) |
| WhatsApp QR polling | 479 requests | No exponential backoff |
| Log noise | `heyy` replayed 200×, `hey` 94× | Small-talk turns generate the bulk of I/O |

---

## Recommended fixes (highest impact first)

> **Status 2026-12-19: fixes 1–8 applied** — embedding cache + cosine clamp (`util/embedding.ts`, `util/vectorSearch.ts`), timestamped/rotating logs (`util/logger.ts`), log filename normalized, keyword cache + fixed label taxonomy (`util/keywordGeneration.ts`), tool-arg sanitation (`components/agenticFunction.ts`), location-typo intent fix, WhatsApp adaptive backoff + one-shot QR logging (`util/backgroundApps.ts`), empty-reply retry (`model/LLm.ts`), `grow()` norm-precompute + Cauchy–Schwarz early-skip (`model/Database.ts`). Dead `getSeconds` code removed from `server.ts`. The TTS BrokenPipe class is already fixed by the kokoro rewrite (stderr logging). Validated: `tsc --noEmit` clean, 9/9 tests pass.

1. **Cache embeddings + gate the logging** — ✅ done (LRU cache in `embed()`; old vector-line spam lived in the pre-Beatrice code and is gone)
2. **Stop quadratic history logging** — write the transcript once per turn (delta), not cumulative replay.
3. **Harden tool-arg extraction** — strip filler ("can u", "please"), never pass tool descriptions/`<newSessionId>` placeholders as args; validate args against a schema before invoking.
4. **Add missing intents** — "where am i rn" → `whereAmI()`; sports/score questions → `search`, not `getMessages`.
5. **Instrument latency** — timestamp every log line + per-turn `pipeline_ms` (LLM, embedding, tool, TTS).
6. **TTS subprocess** — redirect child `print()` to stderr/file and always consume stdout; install `libportaudio2` so playback isn't silently disabled.
7. **WhatsApp polling** — exponential backoff (1s → 2s → 4s… cap 30s) and cap session-start retries.
8. **Normalize keyword labels** — fixed enum (`Greeting, Question, Request, Location, Media, …`) instead of free-form.
9. **Repoint TTS paths** to this project (they still target StudyBuddy).
