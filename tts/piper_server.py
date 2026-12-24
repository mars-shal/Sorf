import json
import os
import subprocess
import sys
import time
import uuid
import base64
from pathlib import Path
from typing import Any

import requests


TMP_DIR = Path(os.getenv("TTS_TMP_DIR", "/tmp/studybuddy/tts"))
MODEL_DIR = Path(os.getenv("PIPER_MODEL_DIR", Path(__file__).parent / "piper_models"))
VOICE = os.getenv("PIPER_VOICE", "en_US-lessac-low")
PIPER_BIN = os.getenv("PIPER_BIN", str(Path(__file__).parent / ".venv" / "bin" / "piper"))
LENGTH_SCALE = os.getenv("PIPER_LENGTH_SCALE", "1.0")
SENTENCE_SILENCE = os.getenv("PIPER_SENTENCE_SILENCE", "0.1")
NOISE_SCALE = os.getenv("PIPER_NOISE_SCALE", "0.55")
NOISE_W = os.getenv("PIPER_NOISE_W", "0.75")

TMP_DIR.mkdir(parents=True, exist_ok=True)
MODEL_DIR.mkdir(parents=True, exist_ok=True)


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def now_ms() -> int:
    return int(time.perf_counter() * 1000)


def json_line(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def download(url: str, path: Path) -> None:
    if path.exists() and path.stat().st_size > 0:
        return

    log(f"[piper] downloading {url}")
    with requests.get(url, stream=True, timeout=60) as res:
        res.raise_for_status()
        tmp_path = path.with_suffix(path.suffix + ".part")
        with tmp_path.open("wb") as f:
            for chunk in res.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    f.write(chunk)
        tmp_path.replace(path)


def voice_base_url(voice: str) -> str:
    override = os.getenv("PIPER_VOICE_BASE_URL")
    if override:
        return override.rstrip("/")

    parts = voice.split("-")
    if len(parts) < 3:
        raise RuntimeError(f"Unsupported Piper voice name: {voice}")

    locale, voice_name, quality = parts[0], parts[1], parts[2]
    language = locale.split("_", 1)[0]
    return f"https://huggingface.co/rhasspy/piper-voices/resolve/main/{language}/{locale}/{voice_name}/{quality}"


def ensure_voice() -> tuple[Path, Path]:
    model_path = MODEL_DIR / f"{VOICE}.onnx"
    config_path = MODEL_DIR / f"{VOICE}.onnx.json"
    base_url = voice_base_url(VOICE)
    download(f"{base_url}/{VOICE}.onnx", model_path)
    download(f"{base_url}/{VOICE}.onnx.json", config_path)
    return model_path, config_path


def ensure_ready() -> tuple[Path, Path]:
    if not Path(PIPER_BIN).exists():
        raise RuntimeError(f"piper binary not found: {PIPER_BIN}")
    return ensure_voice()


def synthesize(text: str, req_id: str) -> dict[str, Any]:
    model_path, config_path = ensure_ready()
    out_path = TMP_DIR / f"{uuid.uuid4().hex}.wav"
    started = now_ms()
    proc = subprocess.run(
        [
            PIPER_BIN,
            "--model",
            str(model_path),
            "--config",
            str(config_path),
            "--output_file",
            str(out_path),
            "--length_scale",
            LENGTH_SCALE,
            "--sentence_silence",
            SENTENCE_SILENCE,
            "--noise_scale",
            NOISE_SCALE,
            "--noise_w",
            NOISE_W,
        ],
        input=text.strip() + "\n",
        text=True,
        capture_output=True,
        timeout=45,
    )
    total_ms = now_ms() - started
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or proc.stdout.strip() or f"piper exited {proc.returncode}")
    if not out_path.exists() or out_path.stat().st_size == 0:
        raise RuntimeError("piper did not write audio")

    return {
        "type": "audio",
        "id": req_id,
        "path": str(out_path),
        "length": out_path.stat().st_size,
        "load_ms": 0,
        "prewarm_ms": 0,
        "generation_ms": total_ms,
        "save_ms": 0,
        "total_ms": total_ms,
        "sample_rate": 22050,
        "engine": "piper",
    }


def stream_synthesize(text: str, req_id: str) -> None:
    model_path, config_path = ensure_ready()
    started = now_ms()
    proc = subprocess.Popen(
        [
            PIPER_BIN,
            "--model",
            str(model_path),
            "--config",
            str(config_path),
            "--output_raw",
            "--length_scale",
            LENGTH_SCALE,
            "--sentence_silence",
            SENTENCE_SILENCE,
            "--noise_scale",
            NOISE_SCALE,
            "--noise_w",
            NOISE_W,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.stdin is None or proc.stdout is None:
        raise RuntimeError("piper stream pipes unavailable")

    proc.stdin.write((text.strip() + "\n").encode("utf-8"))
    proc.stdin.close()

    json_line(
        {
            "type": "stream-start",
            "id": req_id,
            "sample_rate": 22050,
            "channels": 1,
            "format": "pcm_s16le",
            "engine": "piper",
        }
    )

    chunk_count = 0
    byte_count = 0
    while True:
        chunk = proc.stdout.read(8192)
        if not chunk:
            break
        chunk_count += 1
        byte_count += len(chunk)
        json_line(
            {
                "type": "stream-chunk",
                "id": req_id,
                "length": len(chunk),
                "data": base64.b64encode(chunk).decode("ascii"),
            }
        )

    stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
    code = proc.wait(timeout=5)
    if code != 0:
        raise RuntimeError(stderr.strip() or f"piper exited {code}")

    json_line(
        {
            "type": "stream-end",
            "id": req_id,
            "chunks": chunk_count,
            "length": byte_count,
            "total_ms": now_ms() - started,
            "engine": "piper",
        }
    )


log(f"[piper] server starting voice={VOICE}")

try:
    ready_started = now_ms()
    ensure_ready()
    log(f"[piper] ready ready_ms={now_ms() - ready_started}")
except Exception as exc:
    log(f"[piper] startup check failed: {exc}")

for line in sys.stdin:
    req: dict[str, Any] = {}
    try:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        if req.get("stream"):
            stream_synthesize(req.get("text", ""), req.get("id", ""))
        else:
            json_line(synthesize(req.get("text", ""), req.get("id", "")))
    except Exception as exc:
        json_line(
            {
                "type": "error",
                "id": req.get("id", ""),
                "error": str(exc),
                "engine": "piper",
            }
        )
