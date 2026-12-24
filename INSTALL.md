# Installing and configuring Sorf

The installer works on **Linux, macOS, WSL and Windows**. It can run as an
interactive wizard in a terminal, or fully non-interactively from a JSON config
for agents and automated setups.

## Quick start

### Linux / macOS / WSL (one line)
```sh
curl -fsSL https://raw.githubusercontent.com/mars-shal/Sorf/main/install.sh | bash
```
The script clones Sorf to `~/Sorf` (override with `SORF_DIR=...` or `SORF_REPO_URL=...`), auto-installs [Charm gum](https://github.com/charmbracelet/gum) for the installer TUI, installs Bun and missing dependencies with spinners, then launches the gum-styled wizard. Set `SORF_NO_GUM=1` to skip gum and use plain text prompts.

Inside an existing checkout:
```sh
./install.sh
```

### macOS double-click
Double-click `install.command` or run `./install.command`.

### Windows (PowerShell one line)
```powershell
irm https://raw.githubusercontent.com/mars-shal/Sorf/main/install.ps1 | iex
```
Or clone the repo and double-click `install.cmd` / run `powershell -ExecutionPolicy Bypass -File .\install.ps1`.

The Windows script auto-installs gum (portable release zip → `%LOCALAPPDATA%\Programs\gum`, with WinGet/Scoop fallbacks), clones Sorf when needed, installs Bun and dependencies, and runs the same gum-styled wizard. Set `SORF_NO_GUM=1` for plain prompts. Generated launchers include `.cmd` and `.ps1` files.

## Requirements

| Component | Needed for | Notes |
| --- | --- | --- |
| Bun | Backend + installer wizard | Auto-installed by the install scripts if missing |
| Charm gum | Glamorous installer TUI | Auto-installed on Linux/macOS/WSL/Windows; optional (`SORF_NO_GUM=1`) |
| Node.js 18+ / npm | Electron + Vite desktop UI | Install from nodejs.org |
| OpenCode CLI or shared OpenCode service | Model answers | Configure models/providers in OpenCode itself; no API keys are stored by this project |
| Python 3 | Optional local voice / Instagram / search helpers | Existing local venvs under `tts/.venv`, `tools/instagram/.venv`, etc. are detected automatically on Linux/macOS/Windows |
| Docker | Optional local OpenWA (WhatsApp) | `tools/OpenWA` has Docker Compose files |
| SearXNG | Web search and flight fares | Default `http://127.0.0.1:8080` |

## What the wizard configures

- **Identity**: assistant name (default `Sorf`), slug used for folder/launcher names, your name, tagline, and a memory directory at `~/Documents/<your-pc-name>/Memory/<slug>` by default (the installer creates it with a `README.md`).
- **Personality & voice**: preset personality or custom description, optional notes about you, voice style (`natural`, `brief`, `detailed`), timezone, and theme with motion on/off.
- **Tools**: choose any combination of tool packs: `core`, `web`, `documents`, `memory`, `routines`, `flights`, `whatsapp`, `instagram`, `google`, `shell`, `mcp`. Run `./install.sh --list-tools` for details. Disabled packs are excluded from the decision prompt and blocked at execution time.
- **Model providers & models**: pick from preset providers (OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, DeepSeek, Ollama, custom OpenAI-compatible) or add any provider config; add all models you want. Every configured provider/model is written to `database/providers.json` and merged into OpenCode config with a backup; provider keys go to project `.env` and `~/.config/opencode/.env`. Model assignments for chat/reasoning/subagent are optional — leave blank to let OpenCode choose, or pick from all configured model refs.
- **URLs**: SearXNG URL, OpenWA API URL/key/session.
- **MCP servers**: pick from the built-in catalog (Filesystem, Memory graph, Sequential thinking, Fetch, MarkItDown, GitHub, SQLite, Time & timezone) with availability checks for `npx`/`uvx`, or add custom stdio servers manually (name, command, read-only flag, optional `KEY=VALUE` env / `${ENV}` refs). Saved in `database/mcp-servers.json`; rerun the wizard or edit the file later to add more.
- **Socials**:
  - WhatsApp via OpenWA: API URL, optional key, default session; pair by scanning the QR in the app.
  - Instagram read-only: username/password saved to `.env`; requires instagrapi in `tools/instagram/.venv`.
  - Google read-only: copy OAuth desktop `client_secret.json` to `database/client_secret.json`, then run `bun run util/googleAuth.ts`.
- **Memory directory**: the installer creates the chosen memory folder and a `README.md` for the assistant. Notes are added/edited automatically in that folder.
- **Launchers**: platform-specific start/wake scripts are generated in `bin/` and at the project root:
  - Linux/WSL/macOS: `start-<slug>.sh`, `awake-<slug>.sh` (macOS also `.command`)
  - Windows: `start-<slug>.ps1` / `.cmd`, `awake-<slug>.ps1` / `.cmd`
- **Autostart**: optional login startup entry for Linux (`.desktop`), macOS (LaunchAgent), or Windows (Startup folder).

## Non-interactive / agent install

Pass a JSON config file; it implies non-interactive mode (use `--interactive` to
preview prefilled prompts):

```sh
cp installer/example.config.json my-config.json
./install.sh --config my-config.json
```

On Windows:
```powershell
.\install.ps1 --config my-config.json
```

Useful agent commands:
```sh
./install.sh --list-tools
./install.sh --list-themes
./install.sh --list-providers
./install.sh --config my-config.json --print-config   # shows resolved config (secrets redacted)
./install.sh --config my-config.json --dry-run        # shows planned writes
```

Common flags (see `./install.sh --help` for all):
```text
--name Nova --user-name Ada --personality "a calm science mentor"
--tools core,web,memory,routines --theme iris --motion off
--voice-style brief --timezone Europe/London
--memory-folder "~/Documents/your-pc-name/Memory/nova"
--providers '[{"id":"ollama","models":["llama3.2:1b"]}]'
--model provider/model --reasoning-model provider/model --subagent-model provider/model
--searxng-url http://127.0.0.1:8080
--openwa-url http://localhost:2785/api --openwa-session <id>
--with-whatsapp / --no-whatsapp
--ig-username <user> --ig-password <secret>
--google-client-secret ./client_secret.json
--voice-local on|off
--mcps '[{"name":"filesystem","command":["npx","-y","@modelcontextprotocol/server-filesystem","/tmp"],"readOnly":true}]'
--autostart / --no-start / --force-launchers / --skip-deps
```

`--config` values merge over existing local config, so re-running the installer
to change one setting preserves your memory, messages, databases, and secrets
(blank secrets keep the existing `.env` value).

## Generated config files

| File | Purpose |
| --- | --- |
| `database/profile.json` | Runtime profile: name, slug, user, persona, voice style, theme, tool packs, optional model role refs, memory folder |
| `database/providers.json` | Configured model providers and models (secrets stay in `.env`) |
| `beatrice/public/profile.json` | UI-facing profile copy served to the frontend / Electron IPC |
| `database/settings.json` | Runtime settings merged with the chosen timezone, style, tool packs, search and OpenWA values |
| `database/mcp-servers.json` | MCP stdio servers used by the backend (`mcp_*` tools); edit or rerun wizard to add manually later |
| `.env` | Model refs, timeouts, voice toggles, optional API keys/social credentials; written with mode 600 |
| `bin/` + root launchers | Start/wake scripts for Linux, macOS and Windows |
| `<memoryFolder>/README.md` | The assistant's memory directory and starter note |

## Tool packs

| Pack | What it adds |
| --- | --- |
| `core` | Clock/date/timezone awareness, math, conversions, dictionary, spelling, settings |
| `web` | SearXNG search, deep research, URL reading/downloads, weather, maps, stocks, sports, currency, translate, Wikipedia |
| `documents` | Local file search and document summaries/study guides |
| `memory` | Save, edit, search, list and read notes in the assistant's memory folder |
| `routines` | Weekly routine memory, today's schedule, next-up awareness |
| `flights` | Flight fare lookup and route watches with background drop alerts |
| `whatsapp` | OpenWA sessions, chats, messages, sends, voice notes, templates, reminders, groups, channels, VIPs, automation |
| `instagram` | Read-only Instagram profiles, posts, stories, feed, DMs and notifications |
| `google` | Read-only Gmail, Calendar and Drive |
| `shell` | Allowlisted local shell commands (off by default) |
| `mcp` | Tools exposed by connected MCP servers |

## Theme presets

`midnight` (default monochrome), `oled` (true black), `iris` (indigo/violet),
`ember` (warm amber), `forest` (deep jade). Theme and motion are applied
through `data-theme` / `data-motion` attributes on the UI root.

## Local voice setup (optional)

Local Kokoro TTS + Whisper STT are used when `tts/.venv` and their scripts are
present. If local voice is disabled, the assistant uses the configured TTS API
fallback (if a key is provided) or stays silent.

```sh
cd tts
python3 -m venv --system-site-packages .venv
. .venv/bin/activate
pip install -r requirements.txt
```
Whisper and Kokoro dependencies can be heavy; the installer never blocks on
them and lets you toggle local voice on/off. On Windows use
`tts\.venv\Scripts\python.exe`; runtime paths detect both `bin/python` and
`Scripts/python.exe`.

## Daily use

- **Wake**: `bin/awake-<slug>.sh` (Linux/macOS/WSL), `awake-<slug>.command` (macOS), `awake-<slug>.cmd` / `.ps1` (Windows). On a running desktop session `Alt+B` wakes the window into the compact pill shell.
- **Start in background**: `bin/start-<slug>.sh` / `start-<slug>.ps1`.
- Click the pill to expand the composer/transcript. `Esc` collapses then hides; `Insert` toggles expanded; `Space` pauses/resumes speech while responding.
- Profiles and settings can be edited by hand in `database/profile.json` and rerunning the installer.

## Troubleshooting

- **Ports already in use**: backend uses 9876; UI dev server 5173; OpenWA 2785/2886; SearXNG 8080.
- **Model issues**: verify `opencode --version` and `opencode models`; leave model fields blank to use OpenCode's default.
- **MCP tool not showing**: make sure the `mcp` pack is enabled and the server appears in `database/mcp-servers.json`; check backend logs for connection errors.
- **Voice not working**: confirm `tts/.venv` exists and `tts/kokoro_server.py` / `stt/whisper_server.py` are present, or enable the TTS API key fallback.
