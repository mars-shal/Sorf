"""Local speech-to-text worker backed by OpenAI Whisper.

Protocol: JSON lines on stdin, JSON lines on stdout. All diagnostic output
goes to stderr so stdout stays a clean protocol stream.

Request:
  {"type": "transcribe", "id": "...", "audio": "<base64>", "mime": "audio/webm;codecs=opus"}

Responses:
  {"type": "ready", "model": "small.en", "device": "cuda", "load_ms": 1234}
  {"type": "transcription", "id": "...", "text": "...", "ms": 420}
  {"type": "error", "id": "...", "error": "..."}
  {"type": "fatal", "error": "..."}
"""

import base64
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

MODEL_NAME = os.getenv("WHISPER_MODEL", "base.en")
TMP_DIR = Path(os.getenv("STT_TMP_DIR", "/tmp/friday/stt"))
PREWARM = os.getenv("STT_PREWARM", "1") != "0"
MAX_AUDIO_BYTES = int(os.getenv("STT_MAX_AUDIO_BYTES", str(20 * 1024 * 1024)))
LANGUAGE = os.getenv("STT_LANGUAGE", "en")

TMP_DIR.mkdir(parents=True, exist_ok=True)

model: Any = None
device_name = "cpu"
fp16 = False
load_error: str | None = None


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def now_ms() -> int:
    return int(time.perf_counter() * 1000)


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def pick_device() -> str:
    forced = os.getenv("WHISPER_DEVICE", "").strip().lower()
    if forced in ("cpu", "cuda"):
        return forced
    # Default to CPU: on this machine CUDA half-precision inference fails at
    # runtime ("expected scalar type Float but found Half"), and CPU base.en
    # is reliable. Set WHISPER_DEVICE=cuda to opt in explicitly.
    return "cpu"


def load_model() -> Any:
    global model, device_name, fp16, load_error
    if model is not None:
        return model

    started = now_ms()
    device_name = pick_device()
    fp16 = False
    log(f"[whisper] loading model={MODEL_NAME} device={device_name} fp16={fp16}")

    import whisper  # imported lazily so --help/errors stay readable

    model = whisper.load_model(MODEL_NAME, device=device_name)

    log(f"[whisper] loaded model={MODEL_NAME} device={device_name} in {now_ms() - started}ms")
    return model


def warmup() -> None:
    global load_error
    try:
        started = now_ms()
        instance = load_model()
        if PREWARM:
            import numpy as np

            # Touch the model once with a short silent buffer so CUDA kernels
            # and the tokenizer are initialised before the first real request.
            instance.transcribe(
                np.zeros(8000, dtype=np.float32),
                language=LANGUAGE,
                fp16=fp16,
                condition_on_previous_text=False,
                verbose=False,
            )
        emit(
            {
                "type": "ready",
                "model": MODEL_NAME,
                "device": device_name,
                "load_ms": now_ms() - started,
            }
        )
        log(f"[whisper] ready model={MODEL_NAME} device={device_name} ready_ms={now_ms() - started}")
    except Exception as exc:
        load_error = str(exc)
        log(f"[whisper] startup failed: {exc}")
        emit({"type": "fatal", "error": load_error})


def extension_for(mime: str) -> str:
    mime = (mime or "").lower()
    if "ogg" in mime:
        return ".ogg"
    if "mp4" in mime or "m4a" in mime or "aac" in mime:
        return ".m4a"
    if "wav" in mime:
        return ".wav"
    if "mpeg" in mime or "mp3" in mime:
        return ".mp3"
    return ".webm"


def collapse_repetitions(text: str) -> str:
    """Remove Whisper's repetitive hallucination loops from low-quality audio."""
    words = text.split()
    norm = lambda w: re.sub(r"[^a-z0-9']+", "", w.lower())

    changed = True
    while changed:
        changed = False
        keys = [norm(w) for w in words]
        out: list[str] = []
        i = 0
        n = len(words)
        while i < n:
            best_len = 0
            best_total = 0
            for size in range(1, min(9, (n - i) // 2) + 1):
                phrase = keys[i:i + size]
                if not any(phrase):
                    continue
                rep = 1
                while i + (rep + 1) * size <= n and keys[i + rep * size:i + (rep + 1) * size] == phrase:
                    rep += 1
                if rep >= 2 and size * rep > best_total:
                    best_len = size
                    best_total = size * rep
            if best_total > 0 and best_len > 0:
                out.extend(words[i:i + best_len])
                i += best_total
                changed = True
            else:
                out.append(words[i])
                i += 1
        words = out

    cleaned = " ".join(words).strip()
    parts = re.split(r"(?<=[.!?])\s+", cleaned)
    deduped: list[str] = []
    for part in parts:
        key = norm(part)
        if deduped and key and key == norm(deduped[-1]):
            continue
        deduped.append(part)
    return " ".join(deduped).strip()


def transcribe_bytes(audio: bytes, mime: str, req_id: str) -> dict[str, Any]:
    started = now_ms()
    tmp_path: Path | None = None
    try:
        if model is None:
            raise RuntimeError(load_error or "Speech recognition model is not loaded")

        handle = tempfile.NamedTemporaryFile(
            dir=str(TMP_DIR),
            prefix="stt-",
            suffix=extension_for(mime),
            delete=False,
        )
        tmp_path = Path(handle.name)
        handle.write(audio)
        handle.close()

        result = model.transcribe(
            str(tmp_path),
            language=LANGUAGE,
            fp16=fp16,
            condition_on_previous_text=False,
            temperature=0,
            verbose=False,
        )
        text = collapse_repetitions(str(result.get("text", "")).strip())
        elapsed = now_ms() - started
        log(f"[whisper] transcribed id={req_id} bytes={len(audio)} ms={elapsed} text={text[:80]!r}")
        return {"type": "transcription", "id": req_id, "text": text, "ms": elapsed}
    except Exception as exc:
        return {"type": "error", "id": req_id, "error": str(exc)}
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass


def handle_line(line: str) -> None:
    req: dict[str, Any] = {}
    try:
        req = json.loads(line)
        req_id = str(req.get("id", ""))
        audio_b64 = str(req.get("audio", ""))
        mime = str(req.get("mime", "audio/webm"))
        if not audio_b64:
            emit({"type": "error", "id": req_id, "error": "Audio is required"})
            return
        try:
            audio = base64.b64decode(audio_b64)
        except Exception as exc:
            emit({"type": "error", "id": req_id, "error": f"Invalid audio encoding: {exc}"})
            return
        if not audio:
            emit({"type": "error", "id": req_id, "error": "Audio is empty"})
            return
        if len(audio) > MAX_AUDIO_BYTES:
            emit({"type": "error", "id": req_id, "error": "Audio clip is too large"})
            return
        emit(transcribe_bytes(audio, mime, req_id))
    except Exception as exc:
        emit({"type": "error", "id": str(req.get("id", "")), "error": str(exc)})


def main() -> None:
    log(f"[whisper] server starting model={MODEL_NAME}")
    warmup()
    for line in sys.stdin:
        line = line.strip()
        if line:
            handle_line(line)


if __name__ == "__main__":
    main()
