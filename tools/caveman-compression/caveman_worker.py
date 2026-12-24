#!/usr/bin/env python3
"""Persistent JSON-lines worker for Caveman NLP prompt compression.

Adapted from https://github.com/wilpel/caveman-compression (MIT) —
caveman_compress_nlp.py: remove stop words, auxiliaries, determiners and
filler adverbs with spaCy, keeping facts/numbers/names.
Requests:  {"id": "...", "text": "..."}
Responses: {"id": "...", "text": "..."} or {"id": "...", "error": "..."}
"""
import json
import sys

try:
    import spacy
except Exception as exc:  # pragma: no cover
    print(f"[caveman] spacy import failed: {exc}", file=sys.stderr)
    sys.exit(1)

FILLER_ADVERBS = {
    "very", "really", "quite", "extremely", "incredibly", "absolutely",
    "totally", "completely", "utterly", "highly", "particularly",
    "especially", "truly", "actually", "basically", "essentially",
}

try:
    nlp = spacy.load("en_core_web_sm")
except Exception:
    nlp = spacy.blank("en")

KEEP_PUNCT = {"-", "/", ":", "%", "$", "€", "£"}


def compress_text(text: str) -> str:
    doc = nlp(text)
    sentences = []
    for sent in doc.sents:
        kept = []
        for token in sent:
            if token.is_punct and token.text not in KEEP_PUNCT:
                continue
            if token.is_stop:
                continue
            if token.pos_ in ("AUX", "DET"):
                continue
            if token.pos_ == "ADV" and token.text.lower() in FILLER_ADVERBS:
                continue
            if token.pos_ == "CCONJ" and token.text.lower() in {"and", "or"}:
                continue
            kept.append(token.text)
        if kept:
            sentences.append(" ".join(kept) + ".")
    result = " ".join(sentences).strip()
    if result:
        result = result[0].upper() + result[1:]
    return result


def main() -> None:
    print("[caveman] worker ready", file=sys.stderr, flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            text = str(req.get("text", ""))
            compressed = compress_text(text)
            if not compressed or len(compressed) >= len(text):
                compressed = text
            sys.stdout.write(json.dumps({"id": req.get("id"), "text": compressed}, separators=(",", ":")) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            try:
                sys.stdout.write(json.dumps({"id": None, "error": str(exc)}, separators=(",", ":")) + "\n")
                sys.stdout.flush()
            except Exception:
                pass


if __name__ == "__main__":
    main()
