import base64
import json
import os
import re
import sys
import time
import unicodedata
import uuid
import wave
from pathlib import Path
from typing import Any, Iterable, Iterator

import numpy as np


TMP_DIR = Path(os.getenv("TTS_TMP_DIR", "/tmp/studybuddy/tts"))
LANG_CODE = os.getenv("KOKORO_LANG_CODE", "b")
VOICE = os.getenv("KOKORO_VOICE", "bf_emma")
SPEED = float(os.getenv("KOKORO_SPEED", "1.05"))
SAMPLE_RATE = int(os.getenv("KOKORO_SAMPLE_RATE", "24000"))
PREWARM_TEXT = os.getenv("KOKORO_PREWARM_TEXT", "Hello.")
PREWARM = os.getenv("KOKORO_PREWARM", "1") != "0"
MAX_TEXT_CHARS = int(os.getenv("KOKORO_MAX_TEXT_CHARS", "800"))

TMP_DIR.mkdir(parents=True, exist_ok=True)

pipeline: Any = None
backend_name = "kokoro"


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def now_ms() -> int:
    return int(time.perf_counter() * 1000)


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def error(req_id: str, message: str) -> None:
    emit({"type": "error", "id": req_id, "error": message, "engine": "kokoro"})


def clean_text(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        raise ValueError("Text is required")
    return text[:MAX_TEXT_CHARS]


def import_pipeline() -> tuple[Any, str]:
    attempts = (
        ("kokoro", "KPipeline"),
        ("kokoro_onnx", "Kokoro"),
        ("kokoro_onnx", "KPipeline"),
    )
    last_error: Exception | None = None

    for module_name, attr_name in attempts:
        try:
            module = __import__(module_name, fromlist=[attr_name])
            return getattr(module, attr_name), module_name
        except Exception as exc:
            last_error = exc

    raise RuntimeError(
        "Could not import Kokoro. Install `kokoro` or `kokoro_onnx` in tts/.venv."
    ) from last_error


def load_pipeline() -> Any:
    global pipeline, backend_name
    if pipeline is not None:
        return pipeline

    factory, backend_name = import_pipeline()
    try:
        pipeline = factory(lang_code=LANG_CODE)
    except TypeError:
        pipeline = factory()

    log(f"[kokoro] loaded backend={backend_name} voice={VOICE} lang={LANG_CODE} speed={SPEED}")
    return pipeline


def call_pipeline(text: str, speed: float | None = None) -> Iterable[Any]:
    model = load_pipeline()
    pace = SPEED if speed is None else speed

    if hasattr(model, "__call__"):
        try:
            result = model(text, voice=VOICE, speed=pace)
            return result if isinstance(result, Iterable) else [result]
        except TypeError:
            pass

    if hasattr(model, "generate"):
        try:
            result = model.generate(text=text, voice=VOICE, speed=pace)
        except TypeError:
            result = model.generate(text)
        return result if isinstance(result, Iterable) else [result]

    if hasattr(model, "create"):
        result = model.create(text=text, voice=VOICE, speed=pace)
        return result if isinstance(result, Iterable) else [result]

    raise RuntimeError("Kokoro pipeline does not expose __call__, generate, or create")


def extract_audio(item: Any) -> Any:
    if isinstance(item, np.ndarray):
        return item

    if isinstance(item, dict):
        for key in ("audio", "samples", "waveform", "wav"):
            if key in item:
                return item[key]

    if isinstance(item, (tuple, list)):
        for candidate in reversed(item):
            try:
                arr = np.asarray(candidate, dtype=np.float32)
                if arr.size:
                    return candidate
            except Exception:
                continue

    if hasattr(item, "audio"):
        return getattr(item, "audio")

    return item


def to_float_array(audio: Any) -> np.ndarray:
    arr = np.asarray(extract_audio(audio), dtype=np.float32)
    if arr.ndim > 1:
        arr = np.squeeze(arr)
    if arr.ndim != 1:
        arr = arr.reshape(-1)
    return np.clip(arr, -1.0, 1.0)


def prepare_speech_text(text: str) -> str:
    value = str(text or "")
    kept = []
    for ch in value:
        code = ord(ch)
        if code in (0xFE0E, 0xFE0F, 0x200D, 0x20E3):
            continue
        if 0x1F000 <= code <= 0x1FAFF or 0x2600 <= code <= 0x27BF or 0x2B00 <= code <= 0x2BFF:
            continue
        if unicodedata.category(ch) in ("So", "Sk", "Cf", "Cs"):
            continue
        kept.append(ch)
    value = "".join(kept)

    # Strip markdown formatting and noisy symbols so the voice reads clean prose.
    value = re.sub(r"```[a-zA-Z0-9_-]*\n?", " ", value)
    value = value.replace("```", " ")
    value = re.sub(r"`([^`]*)`", r"\1", value)
    value = re.sub(r"!\[([^\]]*)\]\([^)]+\)", r"\1", value)
    value = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", value)
    value = re.sub(r"https?://\S+", " a link ", value)
    value = re.sub(r"(?m)^\s{0,3}#{1,6}\s*", "", value)
    value = re.sub(r"(?m)^\s{0,3}>\s?", "", value)
    value = re.sub(r"(?m)^\s{0,3}[-*•]\s+", "", value)
    value = re.sub(r"\*\*(.+?)\*\*", r"\1", value)
    value = re.sub(r"__(.+?)__", r"\1", value)
    value = re.sub(r"(?<!\w)\*([^*\n]+)\*(?!\w)", r"\1", value)
    value = re.sub(r"(?<!\w)_([^_\n]+)_(?!\w)", r"\1", value)
    value = value.replace("*", " ").replace("`", " ")
    value = re.sub(r"\s*[—–]\s*", ", ", value)
    value = re.sub(r"[ \t]+", " ", value)
    value = re.sub(r" +([,.;:!?])", r"\1", value)
    value = re.sub(r" *\n *", "\n", value)
    value = re.sub(r"\n{2,}", "\n", value)
    return value.strip()


ABBREVIATIONS = {
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc",
    "e.g", "i.e", "no", "fig", "inc", "ltd", "co", "dept", "approx",
    "a.m", "p.m",
}


def _split_sentences(line: str) -> list[str]:
    results: list[str] = []
    start = 0
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if ch in ".!?…":
            j = i + 1
            while j < n and line[j] in "\"')]}”’":
                j += 1
            if j >= n or line[j].isspace():
                candidate = line[start:j].strip()
                last = candidate[:-1].split()[-1].lower() if candidate else ""
                last = re.sub(r"[^a-z.]", "", last)
                is_abbrev = last in ABBREVIATIONS or (len(last) == 1 and candidate.endswith("."))
                if not is_abbrev:
                    if candidate:
                        results.append(candidate)
                    start = j
                    i = j
                    continue
        i += 1
    tail = line[start:].strip()
    if tail:
        results.append(tail)
    return results


def _split_long_beat(beat: str, limit: int = 170) -> list[str]:
    if len(beat) <= limit:
        return [beat]
    window = beat[:limit]
    cuts = list(re.finditer(r"[,;:] ", window))
    if cuts:
        cut = cuts[-1].end()
        left = beat[:cut].strip()
        right = beat[cut:].strip()
        if left and right:
            return [left] + _split_long_beat(right, limit)
    space = window.rfind(" ")
    if space > 40:
        left = beat[:space].strip()
        right = beat[space + 1:].strip()
        if left and right:
            return [left] + _split_long_beat(right, limit)
    return [beat]


def split_beats(text: str) -> list[tuple[str, bool]]:
    beats: list[tuple[str, bool]] = []
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        sentences = _split_sentences(line)
        for idx, sentence in enumerate(sentences):
            parts = _split_long_beat(sentence)
            for j, part in enumerate(parts):
                part = part.strip()
                if not part or not any(ch.isalnum() for ch in part):
                    continue
                line_end = idx == len(sentences) - 1 and j == len(parts) - 1
                beats.append((part, line_end))
    return beats


def beat_speed(beat: str) -> float:
    stripped = beat.rstrip()
    if stripped.endswith("?"):
        return SPEED * 0.97
    if stripped.endswith("!"):
        return SPEED * 0.99
    return SPEED


def pause_after(beat: str, is_line_end: bool) -> int:
    stripped = beat.rstrip().rstrip("\"'”’)]}")
    if stripped.endswith("?"):
        return 340
    if stripped.endswith("!"):
        return 300
    if stripped.endswith(".") or stripped.endswith("…"):
        return 280
    if stripped.endswith(";") or stripped.endswith(":"):
        return 210
    if stripped.endswith(","):
        return 130
    if is_line_end:
        return 240
    return 150


def fade_edges(audio: np.ndarray, ms: float = 4.0) -> np.ndarray:
    if audio.size == 0:
        return audio
    n = min(int(SAMPLE_RATE * ms / 1000), audio.size // 2)
    if n <= 1:
        return audio
    ramp = np.linspace(0.0, 1.0, n, dtype=np.float32)
    faded = audio.copy()
    faded[:n] *= ramp
    faded[-n:] *= ramp[::-1]
    return faded


def extract_words(result: Any, offset_s: float) -> list[dict[str, Any]]:
    tokens = getattr(result, "tokens", None) or []
    words: list[dict[str, Any]] = []
    for token in tokens:
        raw = str(getattr(token, "text", "") or "").strip()
        if not raw or not any(ch.isalnum() for ch in raw):
            continue
        start = getattr(token, "start_ts", None)
        end = getattr(token, "end_ts", None)
        if start is None or end is None:
            continue
        s = offset_s + max(0.0, float(start))
        e = offset_s + max(0.0, float(end))
        if e <= s:
            continue
        words.append({"w": raw, "s": round(s, 3), "e": round(e, 3)})
    return words


def audio_chunks(text: str, speed: float | None = None) -> Iterator[np.ndarray]:
    produced = False
    for item in call_pipeline(text, speed=speed):
        arr = to_float_array(item)
        if arr.size == 0:
            continue
        produced = True
        yield arr

    if not produced:
        raise RuntimeError("Kokoro returned no audio")


def synthesize_beat(text: str, speed: float) -> tuple[np.ndarray, list[dict[str, Any]]]:
    parts: list[np.ndarray] = []
    words: list[dict[str, Any]] = []
    offset_s = 0.0
    produced = False
    for item in call_pipeline(text, speed=speed):
        arr = to_float_array(item)
        if arr.size == 0:
            continue
        produced = True
        words.extend(extract_words(item, offset_s))
        offset_s += arr.size / SAMPLE_RATE
        parts.append(arr)

    if not produced:
        raise RuntimeError("Kokoro returned no audio")
    audio = fade_edges(np.concatenate(parts))
    return audio, words


def to_pcm16(audio: np.ndarray) -> bytes:
    return (np.clip(audio, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()


def write_wav(path: Path, audio: np.ndarray) -> None:
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(to_pcm16(audio))


def synthesize(text: str, req_id: str) -> None:
    started = now_ms()
    prepared = prepare_speech_text(text)
    beats = split_beats(prepared) or [(prepared or text, True)]
    parts: list[np.ndarray] = []
    for index, (beat, line_end) in enumerate(beats):
        audio, _words = synthesize_beat(beat, beat_speed(beat))
        parts.append(audio)
        if index < len(beats) - 1:
            gap_ms = pause_after(beat, line_end)
            if gap_ms > 0:
                parts.append(np.zeros(int(SAMPLE_RATE * gap_ms / 1000), dtype=np.float32))
    audio = np.concatenate(parts)
    out_path = TMP_DIR / f"kokoro-{uuid.uuid4().hex}.wav"
    write_wav(out_path, audio)
    total_ms = now_ms() - started

    emit(
        {
            "type": "audio",
            "id": req_id,
            "path": str(out_path),
            "length": out_path.stat().st_size,
            "generation_ms": total_ms,
            "total_ms": total_ms,
            "sample_rate": SAMPLE_RATE,
            "engine": "kokoro",
            "backend": backend_name,
        }
    )


def stream_synthesize(text: str, req_id: str) -> None:
    started = now_ms()
    prepared = prepare_speech_text(text)
    beats = split_beats(prepared) or [(prepared or text, True)]
    emit(
        {
            "type": "stream-start",
            "id": req_id,
            "sample_rate": SAMPLE_RATE,
            "channels": 1,
            "format": "pcm_s16le",
            "engine": "kokoro",
            "backend": backend_name,
        }
    )

    chunk_count = 0
    byte_count = 0
    for beat, line_end in beats:
        audio, words = synthesize_beat(beat, beat_speed(beat))
        pcm = to_pcm16(audio)
        if not pcm:
            continue
        gap_ms = pause_after(beat, line_end)
        chunk_count += 1
        byte_count += len(pcm)
        emit(
            {
                "type": "stream-chunk",
                "id": req_id,
                "length": len(pcm),
                "data": base64.b64encode(pcm).decode("ascii"),
                "words": words,
                "gap_ms": gap_ms,
                "duration_ms": round(audio.size / SAMPLE_RATE * 1000),
                "speed": beat_speed(beat),
            }
        )

    emit(
        {
            "type": "stream-end",
            "id": req_id,
            "chunks": chunk_count,
            "length": byte_count,
            "total_ms": now_ms() - started,
            "engine": "kokoro",
            "backend": backend_name,
        }
    )


def warmup() -> None:
    started = now_ms()
    load_pipeline()
    if PREWARM:
        next(audio_chunks(PREWARM_TEXT), None)
    log(f"[kokoro] ready ready_ms={now_ms() - started}")


def handle_line(line: str) -> None:
    req: dict[str, Any] = {}
    try:
        req = json.loads(line)
        req_id = str(req.get("id", ""))
        text = clean_text(req.get("text", ""))
        if req.get("stream"):
            stream_synthesize(text, req_id)
        else:
            synthesize(text, req_id)
    except Exception as exc:
        error(str(req.get("id", "")), str(exc))


def main() -> None:
    log("[kokoro] server starting")
    try:
        warmup()
    except Exception as exc:
        log(f"[kokoro] startup check failed: {exc}")

    for line in sys.stdin:
        line = line.strip()
        if line:
            handle_line(line)


if __name__ == "__main__":
    main()
