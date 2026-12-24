import json
import os
import sys
import time
import uuid
import warnings
from typing import Any

import torch
import torchaudio

TMP_DIR = os.getenv("TTS_TMP_DIR", "/tmp/studybuddy/tts")
MAX_CHARS = int(os.getenv("TTS_MAX_CHARS", "140"))
SPEAKER = os.getenv("YARNGPT_SPEAKER", "idera").lower()
SAMPLE_RATE = int(os.getenv("YARNGPT_SAMPLE_RATE", "24000"))
PREWARM_TEXT = os.getenv("YARNGPT_PREWARM_TEXT", "Hello.")
PREWARM = os.getenv("YARNGPT_PREWARM", "1") != "0"
REQUIRE_CUDA = os.getenv("YARNGPT_REQUIRE_CUDA", "0") == "1"
MAX_NEW_TOKENS = int(os.getenv("YARNGPT_MAX_NEW_TOKENS", "1400"))
TOKENIZER_MODE = os.getenv("YARNGPT_TOKENIZER", "v2").lower()

os.makedirs(TMP_DIR, exist_ok=True)
warnings.filterwarnings("ignore", message=r"`torch\.nn\.utils\.weight_norm` is deprecated.*")
warnings.filterwarnings("ignore", message=r"The 'format' parameter is not used by TorchCodec AudioEncoder.*")

model = None
audio_tokenizer = None
available_speakers = None
model_ready = False
load_ms = None
prewarm_ms = None


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def now_ms() -> int:
    return int(time.perf_counter() * 1000)


def json_line(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def init_model() -> None:
    global model, audio_tokenizer, available_speakers, model_ready, load_ms, prewarm_ms
    if model_ready:
        return

    if REQUIRE_CUDA and not torch.cuda.is_available():
        raise RuntimeError("CUDA is required but torch.cuda.is_available() is false")

    started = now_ms()
    try:
        patch_torch_load_for_legacy_checkpoints()
        from yarngpt.core import AVAILABLE_SPEAKERS, load_model_and_tokenizer
    except Exception as exc:
        raise RuntimeError(
            "Could not import YarnGPT. Install it with: "
            "pip install --no-deps git+https://github.com/saheedniyi02/yarngpt.git#subdirectory=python-wrapper"
        ) from exc

    available_speakers = AVAILABLE_SPEAKERS
    if SPEAKER not in available_speakers:
        raise ValueError(f"Speaker must be one of: {', '.join(available_speakers)}")

    model, audio_tokenizer = load_model_and_tokenizer()
    model.eval()
    load_ms = now_ms() - started
    model_ready = True

    log(
        "[yarngpt] loaded "
        f"load_ms={load_ms} cuda={torch.cuda.is_available()} "
        f"device={torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'cpu'}"
    )

    if PREWARM:
        warm_started = now_ms()
        try:
            synthesize(PREWARM_TEXT, save=False)
            prewarm_ms = now_ms() - warm_started
            log(f"[yarngpt] prewarm complete prewarm_ms={prewarm_ms}")
        except Exception as exc:
            prewarm_ms = now_ms() - warm_started
            log(f"[yarngpt] prewarm failed prewarm_ms={prewarm_ms} error={exc}")


def patch_torch_load_for_legacy_checkpoints() -> None:
    if getattr(torch.load, "_studybuddy_legacy_patch", False):
        return

    original_load = torch.load

    def patched_load(*args: Any, **kwargs: Any) -> Any:
        kwargs.setdefault("weights_only", False)
        return original_load(*args, **kwargs)

    patched_load._studybuddy_legacy_patch = True  # type: ignore[attr-defined]
    torch.load = patched_load  # type: ignore[assignment]


def call_generate_speech(text: str) -> Any:
    if model is None or audio_tokenizer is None:
        raise RuntimeError("YarnGPT model is not loaded")

    if TOKENIZER_MODE == "v2":
        prompt = audio_tokenizer.create_prompt(text, "english", SPEAKER)
    else:
        prompt = audio_tokenizer.create_prompt(text, SPEAKER)
    input_ids = audio_tokenizer.tokenize_prompt(prompt)
    attention_mask = torch.ones_like(input_ids)
    word_count = max(1, len(text.split()))
    max_new_tokens = min(MAX_NEW_TOKENS, max(520, word_count * 120 + 260))
    output = model.generate(
        input_ids=input_ids,
        attention_mask=attention_mask,
        pad_token_id=getattr(model.config, "eos_token_id", None),
        repetition_penalty=1.1,
        max_new_tokens=max_new_tokens,
    )
    codes = audio_tokenizer.get_codes(output)
    if not codes:
        raise RuntimeError("YarnGPT generated no audio codes")
    return audio_tokenizer.get_audio(codes)


def extract_audio(result: Any) -> tuple[Any, int]:
    sample_rate = SAMPLE_RATE
    audio = result

    if isinstance(result, dict):
        audio = result.get("audio") or result.get("waveform") or result.get("wav") or result
        sample_rate = int(result.get("sample_rate") or result.get("sr") or sample_rate)
    elif isinstance(result, tuple) and len(result) >= 2:
        audio, sample_rate = result[0], int(result[1])
    elif hasattr(result, "audio"):
        audio = result.audio
        sample_rate = int(getattr(result, "sr", getattr(result, "sample_rate", sample_rate)))

    if isinstance(audio, str):
        return audio, sample_rate

    if not torch.is_tensor(audio):
        audio = torch.as_tensor(audio)

    if audio.ndim == 1:
        audio = audio.unsqueeze(0)
    elif audio.ndim > 2:
        audio = audio.squeeze()
        if audio.ndim == 1:
            audio = audio.unsqueeze(0)

    return audio.detach().cpu().float(), sample_rate


def synthesize(text: str, save: bool = True) -> dict[str, Any]:
    trimmed = text[:MAX_CHARS].strip()
    if not trimmed:
        raise ValueError("empty text")

    started = now_ms()
    with torch.inference_mode():
        result = call_generate_speech(trimmed)
    generation_ms = now_ms() - started

    if not save:
        return {"generation_ms": generation_ms}

    audio, sample_rate = extract_audio(result)
    if isinstance(audio, str):
        return {
            "path": audio,
            "generation_ms": generation_ms,
            "save_ms": 0,
            "sample_rate": sample_rate,
        }

    save_started = now_ms()
    out_path = os.path.join(TMP_DIR, f"{uuid.uuid4().hex}.wav")
    torchaudio.save(out_path, audio, sample_rate=sample_rate, format="wav")
    save_ms = now_ms() - save_started

    return {
        "path": out_path,
        "generation_ms": generation_ms,
        "save_ms": save_ms,
        "sample_rate": sample_rate,
    }


log(
    "[yarngpt] server starting "
    f"cuda={torch.cuda.is_available()} "
    f"device={torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'cpu'}"
)

for line in sys.stdin:
    req: dict[str, Any] = {}
    request_started = now_ms()
    try:
        line = line.strip()
        if not line:
            continue

        req = json.loads(line)
        text = req.get("text", "")
        req_id = req.get("id", "")

        init_model()
        result = synthesize(text)
        total_ms = now_ms() - request_started
        file_size = os.path.getsize(result["path"]) if os.path.exists(result["path"]) else None

        json_line(
            {
                "type": "audio",
                "id": req_id,
                "path": result["path"],
                "length": file_size,
                "load_ms": load_ms,
                "prewarm_ms": prewarm_ms,
                "generation_ms": result["generation_ms"],
                "save_ms": result["save_ms"],
                "total_ms": total_ms,
                "sample_rate": result["sample_rate"],
                "cuda": torch.cuda.is_available(),
            }
        )
    except Exception as exc:
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        json_line(
            {
                "type": "error",
                "id": req.get("id", ""),
                "error": str(exc),
                "cuda": torch.cuda.is_available(),
            }
        )
