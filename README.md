# Sorf

<p align="center">
  <img src="assets/readme/sorf-hero.png" alt="Sorf — local-first desktop voice assistant" width="100%" />
</p>

<p align="center">
  <b>A local-first voice assistant for your desktop — private, fast, and yours to shape.</b><br/>
  <sub>Default name: <b>Sorf</b> · rename it, re-theme it, and pick its tools, providers, MCPs and memory folder at install.</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platforms-Linux%20%7C%20macOS%20%7C%20Windows-8a91ff?style=for-the-badge&logo=linux&logoColor=white" alt="Platforms" />
  <img src="https://img.shields.io/badge/runtime-Bun%20%2B%20Electron-b8b8c4?style=for-the-badge&logo=electron&logoColor=black" alt="Runtime" />
  <img src="https://img.shields.io/badge/voice-local%20Kokoro%20%2B%20Whisper-8a91ff?style=for-the-badge" alt="Voice" />
  <img src="https://img.shields.io/badge/search-local%20SearXNG-b8b8c4?style=for-the-badge" alt="Search" />
  <img src="https://img.shields.io/badge/models-OpenCode-b8b8c4?style=for-the-badge" alt="Models" />
</p>

---

## Watch it in action

<p align="center">
  <img src="assets/readme/sorf-demo.gif" alt="Sorf demo — Alt+B wakes the pill, ask questions, switch themes" width="820" />
</p>

<p align="center">
  <sub><a href="assets/readme/sorf-demo.mp4">▶ Watch the HD demo (MP4)</a> · <a href="assets/readme/sorf-usage.png">View the HD desktop product shot</a></sub>
</p>

Sorf is a sleek dark HUD that lives on your desktop, listens hands-free, speaks naturally, and gets real work done through tools. Press **Alt+B** and a compact pill wakes up ready to listen. Click it to open the full transcript and composer. She remembers what matters, saves notes to her own markdown memory folder, and edits existing notes instead of duplicating them.

---

## Install in one line

### Linux, macOS or WSL
```sh
curl -fsSL https://raw.githubusercontent.com/mars-shal/Sorf/main/install.sh | bash
```
The script clones Sorf to `~/Sorf` (override with `SORF_DIR=...`), auto-installs [Charm gum](https://github.com/charmbracelet/gum) for the installer TUI (Linux/macOS/WSL binary → `~/.local/bin`, or Windows zip → `%LOCALAPPDATA%\Programs\gum`), installs Bun and missing dependencies with spinners, then launches the gum-styled wizard. Set `SORF_NO_GUM=1` to force plain text prompts.

Already have the repo? Just run:
```sh
./install.sh
```
macOS double-click: **`install.command`**.

### Windows
```powershell
irm https://raw.githubusercontent.com/mars-shal/Sorf/main/install.ps1 | iex
```
Or clone the repo and double-click **`install.cmd`** / run `.\install.ps1`.

The Windows script clones Sorf to `%USERPROFILE%\Sorf` if needed, installs Bun and dependencies, then opens the same wizard and generates `.cmd` / `.ps1` launchers.

### Agents & automation
```sh
cp installer/example.config.json my-config.json
./install.sh --config my-config.json
```
Useful discovery commands:
```sh
./install.sh --list-tools
./install.sh --list-themes
./install.sh --list-providers
./install.sh --config my-config.json --dry-run
./install.sh --config my-config.json --print-config   # secrets redacted
```
Full guide, every flag and config schema: **[INSTALL.md](INSTALL.md)**.

---

## What the installer configures

| Choice | What you get |
| --- | --- |
| **Identity** | Default name **Sorf**, your chosen slug, tagline, and what the assistant calls you |
| **Personality & voice** | Preset or custom personality, context about you, `natural` / `brief` / `detailed` voice style, timezone |
| **Memory directory** | Created during install with a `README.md`, default **`~/Documents/<your-pc-name>/Memory/<slug>`** (e.g. `~/Documents/marshall/Memory/sorf`); override with `--memory-folder` |
| **Tools** | Pick tool packs: `core`, `web`, `documents`, `memory`, `routines`, `flights`, `whatsapp`, `instagram`, `google`, `shell`, `mcp` |
| **Model providers** | Pick providers from a catalog, add all their models/keys/base URLs — every configured model works; optional chat/reasoning/subagent role pins |
| **MCPs** | Pick from the built-in catalog (filesystem, memory graph, sequential thinking, fetch, MarkItDown, GitHub, SQLite, time) or add custom stdio servers manually later |
| **URLs & search** | SearXNG URL, OpenWA API URL/key/session |
| **Social setup** | WhatsApp via OpenWA (QR pairing), Instagram read-only, Google read-only (Gmail / Calendar / Drive) |
| **Theme & style** | `midnight`, `oled`, `iris`, `ember`, `forest` plus motion on/off |
| **Launch** | Cross-platform launchers + optional login autostart (Linux `.desktop`, macOS LaunchAgent, Windows Startup) |

Re-running the installer merges changes safely: your memory, messages, databases and existing secrets are preserved.

---

## Model providers — configure once, all models work

No single mandatory default model. Pick the providers you actually use, add their models, and Sorf writes the full configuration to OpenCode so any of them can be used.

| Provider preset | What it configures |
| --- | --- |
| **OpenAI** | `@ai-sdk/openai`, `OPENAI_API_KEY`, models like `gpt-4o`, `gpt-4o-mini`, `o3-mini` |
| **Anthropic** | `@ai-sdk/anthropic`, `ANTHROPIC_API_KEY`, Claude Sonnet / Haiku / Opus |
| **Google Gemini** | `@ai-sdk/google`, `GEMINI_API_KEY`, Gemini Pro / Flash |
| **OpenRouter** | OpenAI-compatible gateway, `OPENROUTER_API_KEY`, models from any provider |
| **Groq** | Fast hosted open models, `GROQ_API_KEY` |
| **DeepSeek** | `deepseek-chat`, `deepseek-reasoner`, `DEEPSEEK_API_KEY` |
| **Ollama (local)** | `http://127.0.0.1:11434/v1`, no key needed |
| **Custom OpenAI-compatible** | Any endpoint (LM Studio, vLLM, LiteLLM, company gateway) |

What the installer does:
- Saves provider entries to `database/providers.json`
- Saves API keys to `.env` (mode `600`) and `~/.config/opencode/.env` for the shared OpenCode service
- Merges providers into `~/.config/opencode/opencode.jsonc` / `opencode.json` with a timestamped backup (skipped when no providers are configured)
- Lists every configured model as `provider/model` and lets you optionally assign models for chat, reasoning, or sub-agents — or leave all of them blank and let OpenCode choose
- Restart OpenCode/Sorf once after adding new providers so the shared service loads them

Example config snippet:
```json
"providers": [
  { "id": "ollama", "models": ["llama3.2:1b", "qwen2.5-coder:1.5b"] },
  { "id": "openai", "apiKey": "sk-...", "models": ["gpt-4o-mini"] }
]
```

---

## MCP servers — catalog now, manual later

In interactive mode the installer shows a catalog of ready-to-add MCP servers and detects which launch commands (`npx`, `uvx`) are available:

| Preset | What it adds |
| --- | --- |
| **Filesystem** | Read/write access to a folder you choose |
| **Memory graph** | Knowledge-graph memory server (alongside the built-in markdown memory) |
| **Sequential thinking** | Structured step-by-step reasoning helper |
| **Fetch** | Fetch web pages and convert them to markdown |
| **MarkItDown** | Convert PDFs, Office docs and images to markdown |
| **GitHub** | Repos, issues, PRs and code search (token via env) |
| **SQLite** | Query a local SQLite database |
| **Time & timezone** | Time conversion helpers |

You can also choose **“Add a custom MCP server manually?”** during install — enter a name, launch command, read-only flag, and optional `KEY=VALUE` environment variables (use `${ENV_VAR}` to pull secrets from `.env`).

Later, add more by simply re-running `./install.sh` (or `./install.cmd`) and choosing the custom MCP option, or edit **`database/mcp-servers.json`** directly:
```json
[
  {
    "name": "filesystem",
    "type": "stdio",
    "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/home/you/Documents"],
    "readOnly": false,
    "enabled": true
  }
]
```
Make sure the `mcp` tool pack is enabled; servers are exposed as `mcp_<server>_<tool>`.

---

## Product gallery

<p align="center">
  <img src="assets/readme/sorf-pill.png" alt="Sorf compact pill — Alt+B wakes it and hands-free listening starts" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/sorf-themes.png" alt="Sorf themes — Midnight, OLED, Iris, Ember, Forest" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/sorf-usage.png" alt="Sorf HD desktop shot — install, press Alt+B, ask anything" width="100%" />
</p>

<sub>All UI shots are real captures from the running app. The desktop shot composes live screenshots into an HD promo frame.</sub>

---

## Why Sorf?

- **Voice-first, hands-free.** Press **Alt+B** and she wakes into a compact pill shell, starts listening, and answers out loud. Text input is always a click away.
- **Real tools, not just chat.** Search locally through SearXNG, deep-research with citations, read and summarize documents, manage WhatsApp through OpenWA, watch flight fares, track routines, save memory notes, and call MCP servers.
- **Remembers what matters.** Durable facts, preferences, corrections and routines are saved automatically into your PC-named memory folder; existing notes are edited instead of duplicated.
- **Local-first and private.** Models run through your own OpenCode setup, search uses local SearXNG, voice can run locally with Kokoro + Whisper, and secrets stay in `.env` (mode `600`, never committed).
- **Safe by default.** Shell tools are off unless enabled, shell commands are allowlisted, and side-effecting actions ask for confirmation the first time and remember your approval.
- **Yours to shape.** Name, persona, voice style, tool packs, providers/models, MCPs, theme, motion, social links, timezone, and memory directory are all installer choices saved in `database/profile.json`.
- **Runs where you do.** Linux, macOS, WSL and Windows installers with generated launchers for every platform.
- **Glamorous installer TUI.** Interactive setup uses Charm’s **gum** (fuzzy multi-selects, styled inputs, spinners, polished banners) auto-installed on every platform — with a clean plain-text fallback for agents, CI or `SORF_NO_GUM=1`.

---

## Tool packs

| Pack | Highlights |
| --- | --- |
| `core` | Time/date/timezone awareness, math, conversions, dictionary, spelling, settings |
| `web` | Local SearXNG search, deep research with page reading, URL fetch/download, weather, directions, nearby places, stocks, sports, currency, translate, Wikipedia |
| `documents` | Local file search, document → markdown conversion, chunked summaries and study guides |
| `memory` | Save, edit, search, list and read notes in the assistant's own memory folder |
| `routines` | Weekly routine memory, today's schedule, next-up awareness |
| `flights` | Lagos–Abuja and general route fare checks, watches with background price-drop alerts |
| `whatsapp` | OpenWA sessions, chats, messages, sends, voice notes, search, templates, reminders, groups, labels, channels, VIPs, auto-replies |
| `instagram` | Read-only profiles, search, posts, stories, feed, direct threads, notifications |
| `google` | Read-only Gmail search/digest, Calendar, Drive |
| `shell` | Allowlisted local shell commands (off by default) |
| `mcp` | Any tools exposed by your configured MCP servers |

---

## Daily use

| Platform | Start in background | Wake / open |
| --- | --- | --- |
| Linux / WSL | `bin/start-<slug>.sh` | `bin/awake-<slug>.sh` or **Alt+B** |
| macOS | `bin/start-<slug>.command` | `bin/awake-<slug>.command` or **Alt+B** |
| Windows | `bin/start-<slug>.ps1` / `.cmd` | `bin/awake-<slug>.ps1` / `.cmd` or **Alt+B** |

- **Alt+B** wakes into the compact pill and starts hands-free listening once the backend is ready.
- Click the pill to expand the composer and transcript.
- `Esc` collapses, then hides. `Insert` toggles expanded. `Space` pauses/resumes speech while responding.
- The tray icon opens/wakes the app; Quit shuts everything down.

---

## Architecture

```mermaid
flowchart LR
  User([You]) -->|Alt+B · voice or text| UI[React + Electron HUD]
  UI <-->|WebSocket| Server[Bun backend]
  Server --> Brain[Decision + tool engine]
  Brain --> Tools[Tool packs<br/>web · docs · routines · flights · memory]
  Brain --> Socials[WhatsApp / Instagram / Google]
  Brain --> MCP[MCP servers<br/>catalog + custom]
  Brain --> Models[OpenCode models<br/>any configured provider]
  Server --> Voice[Local Kokoro TTS + Whisper STT]
  Server --> Mem[(Memory folder<br/>~/Documents/&lt;pc&gt;/Memory/&lt;slug&gt;)]
  Tools --> Search[SearXNG]
```

- **Backend:** Bun + WebSocket (`server.ts`) with a single decision layer, deterministic fast paths, tool execution, MCP client, and context memory.
- **UI:** React 19 + Vite + Electron with GSAP motion, compact pill shell, streaming TTS reveal, and installer-driven themes.
- **Models:** Routed through your OpenCode CLI/service — configure providers once, then every configured model works; role assignments are optional.
- **Voice:** Local Kokoro TTS and Whisper STT workers (CPU by default, optional API fallback) for replies, voice notes, and transcription.
- **Search & research:** Local SearXNG with deep search that reads top pages and returns cited digests, plus optional prompt compression for long page text.
- **Memory:** Conversation memory + markdown notes in the assistant's own folder, shared with the wider Obsidian vault when present.
- **MCP:** Connect external MCP servers to Sorf, and optionally expose Sorf tools back to OpenCode through `mcp/beatrice-server.ts`.

---

## Configuration files

| Path | What it controls |
| --- | --- |
| `database/profile.json` | Assistant name, persona, voice style, theme, tool packs, optional model role refs, memory folder |
| `database/providers.json` | Configured model providers and their models (no secrets) |
| `database/settings.json` | Runtime settings: timezone, search/OpenWA URLs, shell allowlist, tool packs, token mode |
| `database/mcp-servers.json` | MCP stdio servers exposed as `mcp_*` tools |
| `.env` | Provider keys, model refs, timeouts, voice toggles and optional social keys (gitignored, mode `600`) |
| `beatrice/public/profile.json` | UI-safe profile mirror used for name + theme at launch |
| `database/memory.json`, `database/*.json`, `database/context-events.jsonl` | Conversation memory and runtime state |
| `~/Documents/<your-pc-name>/Memory/<slug>/` | Assistant's editable markdown memory notes |

---

## Optional local voice setup

Local voice is optional but recommended for privacy and low latency. If `tts/.venv` exists, the backend uses it automatically; otherwise it uses `python3` and falls back to the TTS API if a key is set.

```sh
cd tts
python3 -m venv --system-site-packages .venv
. .venv/bin/activate
pip install -r requirements.txt
```

On Windows the runtime detects `.venv/Scripts/python.exe`.

---

## Social integrations

- **WhatsApp (OpenWA):** uses a local Dockerized OpenWA service. Set the API URL/key/session in the installer, start the stack, then scan the QR code in the app window.
- **Instagram (read-only):** add `IG_USERNAME` / `IG_PASSWORD` via the installer; requires `instagrapi` in `tools/instagram/.venv`.
- **Google (read-only):** drop your OAuth desktop client JSON at `database/client_secret.json`, then run `bun run util/googleAuth.ts` once.

---

## Requirements & troubleshooting

- **Bun** is auto-installed by the install scripts if missing.
- **Node.js 18+ / npm** is required for the Electron UI.
- **OpenCode** must be installed and authenticated for model replies; verify with `opencode --version` and `opencode models`.
- Default ports: backend `9876`, UI `5173` (or next free port), OpenWA `2785` / dashboard `2886`, SearXNG `8080`.
- **Providers not showing after install?** Restart OpenCode and Sorf so the shared service reloads `~/.config/opencode/opencode.jsonc`.
- More help: **[INSTALL.md](INSTALL.md)**.

---

<p align="center">
  <sub>Built with Bun, React, Electron, OpenCode, Kokoro, Whisper and SearXNG. Default name: <b>Sorf</b> — yours to rename.</sub>
</p>
