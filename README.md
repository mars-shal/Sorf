# Sorf

**A local-first desktop voice assistant that actually does things — private, fast, and yours to shape.**

<img src="assets/readme/sorf-hero.png" alt="Sorf — local-first desktop voice assistant" width="100%" />

## Three things Sorf does well

1. **Hands-free voice from anywhere.**
   Press **Alt+B** and Sorf wakes as a compact pill, starts listening, and answers out loud. It uses local Whisper for speech-to-text and local Kokoro for text-to-speech, streams replies as they speak, and lets you pause, resume, stop, or interrupt just by typing or talking again. Click the pill to open the full transcript and composer.

2. **Real tools, not just chat.**
   Sorf actually runs your work:
   - **WhatsApp** via OpenWA — read chats, send messages and voice notes, search history, templates, reminders, groups, labels, channels and focus auto-replies.
   - **Google (read-only)** — Gmail search and unread digests, Calendar, Drive search/read.
   - **Instagram (read-only)** — profiles, posts, stories, feed, direct threads, notifications.
   - **Web research** — local SearXNG search, deep research with page reading and citations, document download + summaries, weather, directions, stock, sports and currency.
   - **Daily helpers** — weekly routines and today's schedule, flight fare watches with background price-drop alerts, markdown memory notes, and any **MCP servers** you connect.

3. **Private memory and your choice of models.**
   Sorf automatically saves durable facts, preferences, corrections and routines into its own markdown memory folder (created under `~/Documents/<your-pc-name>/Memory/<slug>`), editing existing notes instead of duplicating them. You choose which model providers to configure — OpenAI, Anthropic, Gemini, OpenRouter, Groq, DeepSeek, Ollama, or any OpenAI-compatible endpoint — add all your models, and every configured model works. Shell tools are off by default, allowlisted when enabled, and side-effecting actions confirm before running.

<p align="center">
  <img src="assets/readme/sorf-usage.png" alt="Sorf desktop product shot" width="100%" />
</p>

---

## How the install script works

The one-line install command is a small bootstrap script. Here is what it does, step by step:

1. **Fetches Sorf if needed.** When run with `curl`, `install.sh` (Linux/macOS/WSL) or `install.ps1` (Windows) clones `https://github.com/mars-shal/Sorf.git` into `~/Sorf` (override with `SORF_DIR`, `SORF_REPO_URL`). If you already have the repo, it runs directly inside it.
2. **Installs Charm gum for the TUI.** Interactive installs auto-install [gum](https://github.com/charmbracelet/gum) — Linux/macOS binary → `~/.local/bin/gum`, Windows portable zip → `%LOCALAPPDATA%\Programs\gum`, with WinGet/Scoop and Go fallbacks. Set `SORF_NO_GUM=1` to force plain text.
3. **Installs runtimes and dependencies.** It installs Bun if missing, then runs `bun install` for the backend and `npm install` inside `sorf/` for the Electron/React UI. Each step shows a spinner.
4. **Runs the setup wizard** (`installer/wizard.ts`, gum-styled):
   - identity: assistant name (default **Sorf**), slug, tagline, what it calls you, timezone, memory folder (default matches your PC name)
   - personality preset or custom description, notes about you, voice style
   - theme (`midnight`, `oled`, `iris`, `ember`, `forest`) and motion on/off
   - tool packs to enable
   - model providers and all their models/keys/base URLs (optional role pins for chat/reasoning/subagent)
   - MCP servers from a catalog (Filesystem, Memory graph, Sequential thinking, Fetch, MarkItDown, GitHub, SQLite, Time) or custom stdio servers
   - social integrations: WhatsApp/OpenWA, Instagram read-only, Google read-only
   - local voice toggle, login autostart, start now
5. **Writes your configuration safely.**
   - `database/profile.json` + `sorf/public/profile.json` (name, persona, theme, tool packs, memory folder)
   - `database/providers.json` (providers/models) and merges providers into `~/.config/opencode/opencode.json`/`jsonc` with a timestamped backup
   - `database/settings.json`, `database/mcp-servers.json`, `.env` (mode `600`; secrets preserved on re-run)
   - creates the memory directory with a starter `README.md`
   - generates platform launchers in `bin/` and the repo root for Linux/macOS/WSL/Windows (`.sh`, `.command`, `.ps1`, `.cmd`), plus an optional login autostart entry
6. **Hands off to the launchers.** Start in the background with `bin/start-<slug>.sh` (`.command` on macOS, `.ps1`/`.cmd` on Windows); wake/unhide with `bin/awake-<slug>.sh` or **Alt+B**.

Agent/non-interactive mode skips the prompts and uses a JSON config or flags:
```sh
./install.sh --config installer/example.config.json
./install.sh --list-tools
./install.sh --list-themes
./install.sh --list-providers
./install.sh --config my-config.json --dry-run
./install.sh --config my-config.json --print-config   # secrets redacted
```
Full flag reference: **[INSTALL.md](INSTALL.md)**.

---

## Install

### Linux, macOS or WSL
```sh
curl -fsSL https://raw.githubusercontent.com/mars-shal/Sorf/main/install.sh | bash
```
Or inside a checkout:
```sh
./install.sh
```
macOS double-click: **`install.command`**.

### Windows
```powershell
irm https://raw.githubusercontent.com/mars-shal/Sorf/main/install.ps1 | iex
```
Or clone the repo and double-click **`install.cmd`** / run `.\install.ps1`.

---

## Product tour

<p align="center">
  <img src="assets/readme/sorf-demo.gif" alt="Sorf demo — Alt+B wakes the pill, ask questions, switch themes" width="820" />
</p>

<p align="center">
  <sub><a href="assets/readme/sorf-demo.mp4">▶ Watch the HD demo (MP4)</a></sub>
</p>

<p align="center">
  <img src="assets/readme/sorf-pill.png" alt="Sorf compact pill — Alt+B wakes it and hands-free listening starts" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/sorf-themes.png" alt="Sorf themes — Midnight, OLED, Iris, Ember, Forest" width="100%" />
</p>

<sub>UI shots are real captures from the running app; the desktop shot composes live screenshots into an HD promo frame.</sub>

---

## Tool packs

| Pack | What it adds |
| --- | --- |
| `core` | Time/date/timezone awareness, math, conversions, dictionary, spelling, settings |
| `web` | Local SearXNG search, deep research, URL fetch/download, weather, directions, nearby places, stocks, sports, currency, translate, Wikipedia |
| `documents` | Local file search, document → markdown conversion, chunked summaries and study guides |
| `memory` | Save, edit, search, list and read notes in Sorf's memory folder |
| `routines` | Weekly routine memory, today's schedule, next-up awareness |
| `flights` | Fare lookups and price watches with background drop alerts |
| `whatsapp` | OpenWA sessions, chats, messages, sends, voice notes, templates, reminders, groups, channels, VIPs, auto-replies |
| `instagram` | Read-only profiles, search, posts, stories, feed, direct threads, notifications |
| `google` | Read-only Gmail, Calendar and Drive |
| `shell` | Allowlisted local shell commands (off by default) |
| `mcp` | Tools exposed by connected MCP servers |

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
  User([You]) -->|Alt+B · voice or text| UI[React + Electron HUD in sorf/]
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
- **UI:** React 19 + Vite + Electron in `sorf/` with GSAP motion, compact pill shell, streaming TTS reveal, and installer-driven themes.
- **Models:** Routed through your OpenCode CLI/service; configure providers once, then every configured model works.
- **Voice:** Local Kokoro TTS and Whisper STT workers (CPU by default, optional API fallback).
- **Memory:** Conversation memory plus markdown notes in the assistant's own folder.
- **MCP:** Connect external MCP servers, and optionally expose Sorf tools to OpenCode through `mcp/sorf-server.ts`.

---

## Configuration files

| Path | What it controls |
| --- | --- |
| `database/profile.json` | Assistant name, persona, voice style, theme, tool packs, optional model role refs, memory folder |
| `database/providers.json` | Configured model providers and models (no secrets) |
| `database/settings.json` | Timezone, search/OpenWA URLs, shell allowlist, tool packs, token mode |
| `database/mcp-servers.json` | MCP stdio servers exposed as `mcp_*` tools |
| `.env` | Provider keys, model refs, timeouts, voice toggles and optional social keys (gitignored, mode `600`) |
| `sorf/public/profile.json` | UI-safe profile mirror used for name + theme at launch |
| `~/Documents/<your-pc-name>/Memory/<slug>/` | Assistant's editable markdown memory notes |

---

## Optional local voice setup

```sh
cd tts
python3 -m venv --system-site-packages .venv
. .venv/bin/activate
pip install -r requirements.txt
```

Windows runtime detects `tts/.venv/Scripts/python.exe`.

---

## Requirements & troubleshooting

- **Bun** is auto-installed by the install scripts if missing.
- **Node.js 18+ / npm** is required for the Electron UI.
- **OpenCode** must be installed and authenticated for model replies; verify with `opencode --version`.
- Default ports: backend `9876`, UI `5173` (or next free port), OpenWA `2785` / dashboard `2886`, SearXNG `8080`.
- **Providers not showing after install?** Restart OpenCode and Sorf so the shared service reloads `~/.config/opencode/opencode.jsonc`.
- More help: **[INSTALL.md](INSTALL.md)**.

---

<p align="center">
  <sub>Built with Bun, React, Electron, OpenCode, Kokoro, Whisper and SearXNG. Default name: <b>Sorf</b> — yours to rename.</sub>
</p>
