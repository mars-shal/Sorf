#!/usr/bin/env python3
"""One-time interactive Instagram login for Sorf's read-only worker.

Reads IG_USERNAME / IG_PASSWORD from the project .env (or environment),
logs in with instagrapi, saves the session to database/instagram-session.json
(mode 600), and prints the account summary. Prompts for a 2FA/challenge code
if Instagram asks for one.
"""
from __future__ import annotations

import getpass
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_PATH = ROOT / ".env"
SESSION_PATH = ROOT / "database" / "instagram-session.json"


def load_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, raw = line.partition("=")
        raw = raw.strip()
        if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in ("'", '"'):
            try:
                raw = json.loads(raw) if raw[0] == '"' else raw[1:-1]
            except Exception:
                raw = raw[1:-1]
        values[key.strip()] = raw
    return values


def ask_code(label: str) -> str:
    try:
        return input(f"{label}: ").strip()
    except EOFError:
        return ""


def main() -> int:
    env = load_env_file(ENV_PATH)
    username = (os.environ.get("IG_USERNAME") or env.get("IG_USERNAME") or "").strip().lstrip("@")
    password = os.environ.get("IG_PASSWORD") or env.get("IG_PASSWORD") or ""
    if not username:
        print("Instagram username missing. Add IG_USERNAME to .env first.", file=sys.stderr)
        return 2
    if not password:
        print("Instagram password missing. Add IG_PASSWORD to .env first.", file=sys.stderr)
        return 2

    try:
        from instagrapi import Client
        from instagrapi.exceptions import ChallengeRequired, TwoFactorRequired
    except Exception as exc:
        print(f"instagrapi is not installed in tools/instagram/.venv: {exc}", file=sys.stderr)
        return 2

    cl = Client()
    try:
        cl.delay_range = [2, 5]
    except Exception:
        pass

    if SESSION_PATH.exists():
        try:
            cl.load_settings(SESSION_PATH)
            print(f"Loaded existing Instagram session for {username}.")
        except Exception as exc:
            print(f"Could not load old session ({exc}); doing a fresh login.")

    code = os.environ.get("IG_2FA_CODE", "").strip()
    try:
        print(f"Logging in to Instagram as @{username}...")
        cl.login(username, password, verification_code=code)
    except TwoFactorRequired as exc:
        print(f"Instagram requested two-factor verification: {exc}")
        code = ask_code("Enter the 6-digit Instagram verification code")
        try:
            cl.login(username, password, verification_code=code)
        except Exception as exc2:
            print(f"Instagram login failed after 2FA: {exc2}", file=sys.stderr)
            return 1
    except ChallengeRequired as exc:
        print(f"Instagram requested a challenge: {exc}")
        code = ask_code("Enter the code Instagram sent you")
        try:
            cl.login(username, password, verification_code=code)
        except Exception as exc2:
            print(f"Instagram login failed after challenge: {exc2}", file=sys.stderr)
            return 1
    except Exception as exc:
        print(f"Instagram login failed: {exc}", file=sys.stderr)
        print("Tip: if Instagram asked for a verification code, rerun with IG_2FA_CODE=<code> or check the code prompt/email/authenticator.", file=sys.stderr)
        return 1

    try:
        SESSION_PATH.parent.mkdir(parents=True, exist_ok=True)
        cl.dump_settings(SESSION_PATH)
        try:
            os.chmod(SESSION_PATH, 0o600)
        except Exception:
            pass
    except Exception as exc:
        print(f"Logged in, but could not save session: {exc}", file=sys.stderr)

    try:
        info = cl.account_info()
        print(f"Connected to Instagram as @{info.username} ({info.full_name or 'no display name'}), followers={getattr(info, 'follower_count', '?')}")
    except Exception as exc:
        print(f"Logged in; account summary unavailable ({exc}).")
    print(f"Session saved to {SESSION_PATH} (read-only tools will use it).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
