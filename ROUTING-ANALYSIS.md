# Routing & Manner Identification — How You Built It

*Analysis of `components/agenticFunction.ts`, `components/memory.ts`, `model/LLm.ts`, `util/keywordGeneration.ts` as of 2026-12-19.*

> **Update 2026-12-20 — model-driven decision layer implemented.**
> - New `components/decision.ts` (`decideTurn`): **Stage 1** exact/safety commands still run through `deterministicRoutes()` with zero model calls; **Stage 2** everything else is ONE `llm.reasoning()` call that returns a strict JSON decision `{lane, manner, confidence, tools, ask, reply, followUps}` — the model picks the lane (tool / companion / clarify), the manner label from the fixed taxonomy, the tool calls, **or writes the companion reply itself**. Results are validated in code (`parseDecisionJson` → `normalizeToolCalls` → `validateDecision` → `sanitizeToolArgs`), with one correction retry on non-JSON output and graceful companion fallback.
> - **Spawn count per turn dropped**: old router cost 2 spawns (router + strict parser subagent); companion turns cost 1 spawn total (decision writes the reply, no separate chat spawn); follow-ups come from the decision JSON (local fallback otherwise, `FRIDAY_LLM_FOLLOWUPS=1` re-enables the old LLM follow-ups); memory keyword = decision manner (no keyword LLM spawn). Semantic route embeddings removed from the routing path.
> - **Accuracy fixes applied**: duplicated send-parsers unified (`memory.ts` now imports `extractWhatsAppSendRequest`, `getRecipientCandidates`, `directRecipient`, `isPronounTarget` from `agenticFunction.ts`); pronoun targets ("send it to him") are deferred to the context-aware decision layer instead of being treated as literal names; greeting regex now handles elongated forms ("heyy" — this was the bug that routed *heyy* to `getMessages` and tripped an OpenWA 400); tool args placeholders/leak/empty-required-args become a clarifying question; low-confidence tool calls fall back to companion.
> - **Runtime fixes**: `ConnectionTools.startSession()` treats OpenWA 400 "Session is already started" as success (was making `ensureSessionReady` throw), and tool errors are formatted cleanly.

---

## 1. The two functions

### A. Tool-call identification — `llm_Check()` (a 4-stage cascade)

```
user message
   │
   ▼
[Stage 0] gate: TOOL_MODE=off → return null (no tools ever)
   │
   ▼
[Stage 1] deterministicRoutes() — pure regex, zero LLM, fires instantly
   │  (settings, send-parse, contacts/groups, message history,
   │   checkNumber, location, weather+here, directions-from-here,
   │   URLs, dictionary, math, stock, sports→search, wikipedia,
   │   session mgmt, summarize, files)
   ▼
[Stage 2] semanticRoutes() — embedding cosine rank against
   │  34 route descriptions (build once, cached in
   │  semanticRouteEmbeddings). Fires only if:
   │     best.score ≥ 0.54  AND  margin over next tool ≥ 0.035
   ▼
[Stage 3] TOOL_ROUTER_PROMPT → llm.reasoning()  ──raw output──▶
   │        llm.subAgent("strict parser") → parseToolRouterOutput()
   │        (re-validates every tool name against TOOL_DEFS)
   ▼
[Execute] toolCheck() dispatch switch
```

Key design decisions you made, stage by stage:

- **Cost-ordered cascade.** Stage 1 is free and covers the common commands, Stage 2 costs one embed, Stage 3 costs two LLM calls. Common requests never reach the expensive stage.
- **Deterministic args are built by *extractors*, not the LLM.** Each route def carries its own arg builder: `extractMessageTarget`, `extractContactOrGroupTarget`, `extractDestination`, `stripCommonRequestWords`. The LLM never invents args on stages 1–2 — that's why the June "hallucinated args" class of bugs only ever came from Stage 3.
- **Margin condition in Stage 2** (`best - nextDifferent < 0.035 → no route`) is an "if unsure, do nothing" rule. It matches the router prompt's `Prefer NONE` — the whole system is biased against calling tools on doubt.
- **Two layers of output validation in Stage 3.** The raw router output goes through a *second* LLM asked to be a strict parser, then `parseToolRouterOutput()` drops any line whose tool name isn't in `TOOL_DEFS`. Redundant by design — one layer catches hallucination, the other catches malformed lines.
- **Execution contract in `toolCheck()`.** Args are positional pipe-strings (`sessionId|phone|text`), parsed per-tool by `splitArgs()` + small parsers (`parseCoordsOrPlace`, `parseSettingArgs`, `parseConvert`). Gating happens *inside* the tool, not the router: `ALLOW_WEB_SEARCH` for online tools, `ALLOW_SHELL` for shell, lazy `ConnectionTools.create()` only when a connection tool is actually used.
- **Human-in-the-loop disambiguation.** `resolveRecipientForTool()` fetches contacts+groups, scores matches (exact=2, partial=1), and if there's more than one candidate it returns a `needsSelection` JSON payload instead of executing. `formatSingleToolReply()` turns that into a "Which one do you mean? 1) … 2) …" reply and persists the pending choice in Settings — so it survives restarts. The next user message like "the first one" or "2" is picked up at the *top* of `memory.processMessage()` by `isSelectionReply()` before anything else runs.

### B. Manner identification — `isEverydayConversation()` / `everydayConversationScore()`

A hand-tuned additive scorer that decides *which persona lane* answers:

```
+4  greeting starter ("hi|hey|hello|yo|sup|thanks…")
+4  feelings/venting vocabulary (tired, stressed, miss her, rough day…)
+5  talk/advice intents ("can we talk", "what should I do", "need advice…")
+4  stress phrases ("that was stressful", "i'm tired today"…)
+2  casual-chat markers ("how are you", "what's up"…)
−5  tool/action verbs (send, search, summarize, weather, message, map…)
─────────
score ≥ 4  →  companion lane (no tools, no tool-context, just chat)
```

What it controls in `memory.processMessage()` — when `everyday` is true, all of this is skipped:
`handleContextualToolReply` → `llm_Check` → `fetchWhatsAppContext` → `formatToolContext`. The message goes straight to `llm.chat()` in companion voice, and only the background memory-store still runs (`keywordGenerator` + embed + upsert).

The design trick is the **−5 guard**: a bare "hey" is +4 → companion, but "hey can u send a message" is +4 −5 = 3 → tool lane. Greetings can never swallow tool requests, but tool verbs can't turn small talk into a tool call either.

---

## 2. What the build got right

1. **Fail-safe defaults everywhere.** Unsure → NONE. Ambiguous → ask a question instead of executing (`"Who should I send the message to?"`). Router output that names an unknown tool → dropped, not guessed.
2. **Deterministic-before-probabilistic.** Safety-relevant commands (`disable web search`, `TOOL_MODE off`) are Stage-1 regex — an LLM can never misroute them.
3. **The tool knows more than the router.** Arg parsing, gating, recipient resolution all live in `toolCheck`, so the router stays a thin classifier.
4. **Selection flow is stateful and restart-proof** (persisted in `settings.json`, not in RAM).
5. **Manner and tool lanes share one gate.** `isEverydayConversation` is consulted in exactly the right three places (contextual reply, tool check, tool context) plus WhatsApp context — one decision, applied consistently.

---

## 3. Where it's fragile

1. **Duplicate send-parsers that will drift.** `extractWhatsAppSendRequest()` (agenticFunction) and `parseSendRequest()` (memory.ts) are near-identical; same for `getRecipientCandidates()` vs `getCandidateList()` and `contactLabel`/`candidateValue`. Both copies run on every send request (memory's pre-handler fires first, and Stage 1 would re-run the same parse). One copy should own this.
2. **The memory.ts pre-handler is context-blind.** `handleWhatsAppSend()` runs *before* the tool lane and before recent-context is considered, so "send it to him" right after a contact was discussed → parses recipient as literal `"him"` → `resolveRecipientForTool` finds no contact → tries to send to `"him"`. The Stage-3 router prompt explicitly handles pronouns ("him/that/them"), but the deterministic pre-handler short-circuits before context exists. Same risk for "reply to him" in `handleReplyRequest`.
3. **Stage 3 costs two `opencode run` spawns per suspect query** — `llm.reasoning()` + `llm.subAgent()` each spawn the CLI. The strict-parser pass could be folded into the router prompt (ask for JSON, parse with regex fallback), halving latency on every LLM-routed request.
4. **String-typed tool protocol.** `toolCheck` returns JSON, prose questions, or `ERROR:` strings; `memory.ts` re-parses them with regex (`parseToolBlocks`) and string sniffing (`/^[{\[]/.test(payload)`). Works today, but a `{ ok, kind, payload }` result type would remove a whole class of silent mis-parses.
5. **Greeting regex misses elongations.** `^(hi|hey|hello|yo|sup|thanks)\b` doesn't match "heyy"/"heyyy" (`\b` fails before the extra letters) — so "heyy" pays the full retrieval+router cost before reaching chat. Cheap fix: `(hey+|hi+|hello+|yo+|sup+|thanks+)`.
6. **Stage 2's threshold is calibrated for two different models.** Under Bun, `embed()` uses the deterministic hash fallback — cosine on those is essentially character-bag overlap, so 0.54/0.035 behave like lexical thresholds. Under plain Node (real MiniLM vectors) the same numbers mean something else. The thresholds can't be right for both; worth keying them on `typeof Bun`.
7. **`summarizeDocuments`/`findSimilarFiles` args pass the raw query** (whole sentence, typos included) in both Stage 1 and Stage 2 — the exact shape the June logs flagged. Spec-locked (`agenticFunction.spec.ts` expects it), so changing means updating the test too.

---

## 4. Flow as one picture

```
processMessage(text)
 ├─ pending selection?  ──▶ execute stored candidate choice
 ├─ parseSendRequest / message-lookup / reply pre-handlers   (regex, context-blind)
 ├─ isEverydayConversation?  ──▶ llm.chat() companion lane ──▶ done
 ├─ handleContextualToolReply (short follow-up + lookup context)
 ├─ llm_Check cascade (deterministic → semantic → LLM router)
 │     └─ toolCheck per command: gate → sanitize → dispatch → result blocks
 ├─ isDirectToolResult?  ──▶ formatDirectToolReply ──▶ done
 ├─ fetchWhatsAppContext + retrieve memory
 └─ llm.chat() (augmented with tool results + memory) ──▶ followUps
```

The architecture is: **regex decides fast, embeddings decide cheap, the LLM decides last, and the tool layer double-checks everything the LLM says.** The weak joints are the duplicated parsers and the context-blind pre-handler — those are the two I'd fix first.
