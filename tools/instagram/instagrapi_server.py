#!/usr/bin/env python3
"""Instagram read-only worker for Beatrice (JSON-lines over stdio).

Requests:  {"id": "...", "action": "...", "params": {...}}
Responses: {"type": "result", "id": "...", "ok": true, "data": ...}
           {"type": "error", "id": "...", "error": "...", "code": "..."}
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SESSION_PATH = Path(os.getenv("IG_SESSION_PATH", str(ROOT / "database" / "instagram-session.json")))
DOWNLOAD_DIR = ROOT / "tmp" / "downloads"

client: Any = None
last_request_at = 0.0
MIN_REQUEST_GAP = 2.5

CHALLENGE_NAMES = {
    "ChallengeRequired",
    "ChallengeUnknownStep",
    "LoginRequired",
    "TwoFactorRequired",
    "PleaseWaitFewMinutes",
    "FeedbackRequired",
    "BadPassword",
    "SentryBlock",
    "RateLimitError",
}


def log(message: str) -> None:
    print(f"[instagram] {message}", file=sys.stderr, flush=True)


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":"), default=str) + "\n")
    sys.stdout.flush()


def sanitize(value: Any, depth: int = 0) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        if isinstance(value, str) and len(value) > 600:
            return value[:600] + "…"
        return value
    if depth >= 3:
        return str(value)[:200]
    if isinstance(value, dict):
        return {str(k): sanitize(v, depth + 1) for k, v in list(value.items())[:25]}
    if isinstance(value, (list, tuple)):
        return [sanitize(v, depth + 1) for v in list(value)[:25]]
    if hasattr(value, "model_dump"):
        return sanitize(value.model_dump(mode="json"), depth + 1)
    if hasattr(value, "dict"):
        try:
            return sanitize(value.dict(), depth + 1)
        except Exception:
            pass
    return str(value)[:200]


def serialize_user(user: Any) -> dict[str, Any]:
    return {
        "pk": str(getattr(user, "pk", "")),
        "username": getattr(user, "username", ""),
        "full_name": getattr(user, "full_name", ""),
        "is_private": bool(getattr(user, "is_private", False)),
        "is_verified": bool(getattr(user, "is_verified", False)),
        "follower_count": getattr(user, "follower_count", None),
        "following_count": getattr(user, "following_count", None),
        "media_count": getattr(user, "media_count", None),
        "biography": (getattr(user, "biography", "") or "")[:400],
    }


def serialize_media(media: Any) -> dict[str, Any]:
    user = getattr(media, "user", None)
    return {
        "pk": str(getattr(media, "pk", "")),
        "code": getattr(media, "code", ""),
        "media_type": getattr(media, "media_type", None),
        "product_type": getattr(media, "product_type", ""),
        "caption": (getattr(media, "caption_text", "") or "")[:400],
        "taken_at": getattr(media, "taken_at", None),
        "like_count": getattr(media, "like_count", None),
        "comment_count": getattr(media, "comment_count", None),
        "user": getattr(user, "username", None) if user else None,
        "url": f"https://www.instagram.com/p/{getattr(media, 'code', '')}/" if getattr(media, "code", "") else None,
    }


def serialize_story(story: Any) -> dict[str, Any]:
    return {
        "pk": str(getattr(story, "pk", "")),
        "media_type": getattr(story, "media_type", None),
        "product_type": getattr(story, "product_type", ""),
        "taken_at": getattr(story, "taken_at", None),
        "expiring_at": getattr(story, "expiring_at", None),
        "caption": (getattr(story, "caption", "") or "")[:300],
    }


def serialize_thread(thread: Any) -> dict[str, Any]:
    users = []
    for user in (getattr(thread, "users", None) or [])[:8]:
        users.append(getattr(user, "username", str(user)))
    messages = getattr(thread, "messages", None) or []
    last = None
    if messages:
        msg = messages[0]
        last = {
            "id": str(getattr(msg, "id", "")),
            "user_id": str(getattr(msg, "user_id", "")),
            "timestamp": getattr(msg, "timestamp", None),
            "item_type": getattr(msg, "item_type", ""),
            "text": (getattr(msg, "text", "") or "")[:300],
        }
    return {
        "id": str(getattr(thread, "id", "")),
        "title": getattr(thread, "thread_title", "") or "",
        "is_group": bool(getattr(thread, "is_group", False)),
        "users": users,
        "last_message": last,
        "unread_count": getattr(thread, "unread_count", None),
        "last_activity_at": getattr(thread, "last_activity_at", None),
    }


def serialize_message(msg: Any) -> dict[str, Any]:
    return {
        "id": str(getattr(msg, "id", "")),
        "user_id": str(getattr(msg, "user_id", "")),
        "timestamp": getattr(msg, "timestamp", None),
        "item_type": getattr(msg, "item_type", ""),
        "text": (getattr(msg, "text", "") or "")[:500],
    }


def needs_login_response() -> None:
    if client is None:
        raise RuntimeError("Instagram is not logged in")


def get_client() -> Any:
    global client
    if client is not None:
        return client
    username = os.getenv("IG_USERNAME", "").strip()
    password = os.getenv("IG_PASSWORD", "").strip()
    if not username or not password:
        raise RuntimeError("Instagram credentials are not configured. Add IG_USERNAME and IG_PASSWORD to .env and restart the backend.")
    from instagrapi import Client

    cl = Client()
    try:
        cl.delay_range = [2, 5]
    except Exception:
        pass
    if SESSION_PATH.exists():
        try:
            cl.load_settings(SESSION_PATH)
            log("loaded saved Instagram session")
        except Exception as exc:
            log(f"could not load session: {exc}")
    cl.login(username, password)
    try:
        SESSION_PATH.parent.mkdir(parents=True, exist_ok=True)
        cl.dump_settings(SESSION_PATH)
        try:
            os.chmod(SESSION_PATH, 0o600)
        except Exception:
            pass
        log("login ok; session saved")
    except Exception as exc:
        log(f"session dump failed: {exc}")
    client = cl
    return cl


def throttle() -> None:
    global last_request_at
    wait = MIN_REQUEST_GAP - (time.time() - last_request_at)
    if wait > 0:
        time.sleep(min(wait, MIN_REQUEST_GAP))
    last_request_at = time.time()


def ok(result: Any) -> dict[str, Any]:
    return {"ok": True, "data": result}


def handle_action(action: str, params: dict[str, Any]) -> Any:
    if action == "health":
        return {
            "configured": bool(os.getenv("IG_USERNAME") and os.getenv("IG_PASSWORD")),
            "session_file": SESSION_PATH.exists(),
            "logged_in": client is not None,
        }
    cl = get_client()
    throttle()

    if action == "profile":
        username = str(params.get("username") or "").strip().lstrip("@")
        if username:
            return serialize_user(cl.user_info_by_username(username))
        return serialize_user(cl.user_info(cl.user_id))

    if action == "search":
        query = str(params.get("query") or "").strip()
        if not query:
            raise ValueError("query is required")
        kind = str(params.get("kind") or "users").lower()
        limit = max(1, min(int(params.get("limit") or 10), 25))
        if kind in ("users", "accounts"):
            raw = cl.fbsearch_accounts_v2(query)
            users = raw.get("users", []) if isinstance(raw, dict) else []
            out = []
            for item in users[:limit]:
                u = item.get("user", item) if isinstance(item, dict) else item
                out.append(serialize_user(u) if not isinstance(u, dict) else {
                    "pk": str(u.get("pk") or u.get("pk_id") or ""),
                    "username": u.get("username", ""),
                    "full_name": u.get("full_name", ""),
                    "is_private": bool(u.get("is_private", False)),
                    "is_verified": bool(u.get("is_verified", False)),
                })
            return {"kind": "users", "query": query, "results": out}
        if kind in ("hashtags", "tags"):
            tags = cl.search_hashtags(query)
            return {"kind": "hashtags", "query": query, "results": [
                {"name": getattr(t, "name", str(t)), "media_count": getattr(t, "media_count", None)} for t in tags[:limit]
            ]}
        if kind in ("media", "posts"):
            media = cl.media_search(query, amount=limit)
            return {"kind": "media", "query": query, "results": [serialize_media(m) for m in media[:limit]]}
        raise ValueError(f"Unsupported search kind: {kind}")

    if action == "user_posts":
        username = str(params.get("username") or "").strip().lstrip("@")
        if not username:
            raise ValueError("username is required")
        amount = max(1, min(int(params.get("amount") or 12), 25))
        user_id = cl.user_id_from_username(username)
        media = cl.user_medias(user_id, amount=amount)
        return {"username": username, "count": len(media), "posts": [serialize_media(m) for m in media]}

    if action == "feed":
        amount = max(1, min(int(params.get("amount") or 12), 25))
        raw = cl.get_timeline_feed()
        items = raw.get("feed_items", []) if isinstance(raw, dict) else []
        posts = []
        for item in items:
            media = item.get("media_or_ad") if isinstance(item, dict) else None
            if media is not None:
                posts.append(serialize_media(media))
            if len(posts) >= amount:
                break
        return {"count": len(posts), "posts": posts}

    if action == "stories":
        username = str(params.get("username") or "").strip().lstrip("@")
        if not username:
            raise ValueError("username is required")
        user_id = cl.user_id_from_username(username)
        stories = cl.user_stories(user_id, amount=10)
        return {"username": username, "count": len(stories), "stories": [serialize_story(s) for s in stories]}

    if action == "download_media":
        url = str(params.get("url") or "").strip()
        media_pk = str(params.get("media_pk") or "").strip()
        if url and not media_pk:
            media_pk = str(cl.media_pk_from_url(url))
        if not media_pk:
            raise ValueError("url or media_pk is required")
        info = cl.media_info(media_pk)
        DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
        product_type = str(getattr(info, "product_type", "") or "")
        media_type = int(getattr(info, "media_type", 1) or 1)
        if product_type in ("clips", "igtv") or media_type == 2:
            path = cl.video_download(media_pk, folder=DOWNLOAD_DIR)
        else:
            path = cl.photo_download(media_pk, folder=DOWNLOAD_DIR)
        return {
            "path": str(path),
            "media_type": media_type,
            "product_type": product_type,
            "caption": (getattr(info, "caption_text", "") or "")[:400],
            "url": f"https://www.instagram.com/p/{getattr(info, 'code', '')}/",
        }

    if action == "direct_threads":
        amount = max(1, min(int(params.get("amount") or 15), 25))
        threads = cl.direct_threads(amount=amount, thread_message_limit=1)
        return {"count": len(threads), "threads": [serialize_thread(t) for t in threads]}

    if action == "direct_read":
        thread_id = str(params.get("thread_id") or "").strip()
        if not thread_id:
            raise ValueError("thread_id is required")
        amount = max(1, min(int(params.get("amount") or 20), 40))
        thread = cl.direct_thread(int(thread_id), amount=amount)
        messages = list(getattr(thread, "messages", None) or [])
        messages.reverse()
        return {
            "thread": serialize_thread(thread),
            "count": len(messages),
            "messages": [serialize_message(m) for m in messages],
        }

    if action == "notifications":
        try:
            raw = cl.news_inbox_v1()
            return sanitize(raw)
        except Exception as exc:
            return {"error": f"notifications unavailable: {exc}"}

    raise ValueError(f"Unknown action: {action}")


def handle_line(line: str) -> None:
    req: dict[str, Any] = {}
    req_id = ""
    try:
        req = json.loads(line)
        req_id = str(req.get("id", ""))
        action = str(req.get("action", "")).strip()
        params = req.get("params") or {}
        if not isinstance(params, dict):
            params = {}
        data = handle_action(action, params)
        emit({"type": "result", "id": req_id, "ok": True, "data": sanitize(data)})
    except Exception as exc:
        name = type(exc).__name__
        message = str(exc)
        if name in CHALLENGE_NAMES or "challenge" in name.lower() or "checkpoint" in message.lower():
            message = f"Instagram needs verification ({name}). Open Instagram, approve the login/check, then try again. Detail: {message[:200]}"
        emit({"type": "error", "id": req_id, "ok": False, "error": message[:500], "code": name})


def main() -> None:
    log("worker starting")
    emit({"type": "ready", "ok": True, "configured": bool(os.getenv("IG_USERNAME") and os.getenv("IG_PASSWORD"))})
    for line in sys.stdin:
        line = line.strip()
        if line:
            handle_line(line)


if __name__ == "__main__":
    main()
