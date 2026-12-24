import os
import torch
import requests
import zipfile
import sys
from transformers import AutoModelForCausalLM
from audiotokenizer import AudioTokenizer, AudioTokenizerV2
from tqdm import tqdm

#define model storage directory
DEFAULT_MODEL_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "models")
MODEL_DIR = os.path.expanduser(os.getenv("YARNGPT_MODEL_DIR", DEFAULT_MODEL_DIR))
os.makedirs(MODEL_DIR, exist_ok=True)

#define file paths
CONFIG_PATH = os.path.join(MODEL_DIR, "wavtokenizer_mediumdata_frame75_3s_nq1_code4096_dim512_kmeans200_attn.yaml")
MODEL_PATH = os.path.join(MODEL_DIR, "wavtokenizer_medium_speech_320_24k_v2.ckpt")
LEGACY_MODEL_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "wavtokenizer_model.ckpt1p4to1t3.part")
MIN_MODEL_BYTES = 100 * 1024 * 1024

#urls from Hugging Face
CONFIG_URL = "https://huggingface.co/novateur/WavTokenizer-medium-speech-75token/resolve/main/wavtokenizer_mediumdata_frame75_3s_nq1_code4096_dim512_kmeans200_attn.yaml"
MODEL_URL = "https://huggingface.co/novateur/WavTokenizer-medium-speech-75token/resolve/main/wavtokenizer_medium_speech_320_24k_v2.ckpt"

def is_valid_file(path, min_bytes=1):
    return os.path.exists(path) and os.path.getsize(path) >= min_bytes

def is_valid_checkpoint(path):
    return is_valid_file(path, MIN_MODEL_BYTES) and zipfile.is_zipfile(path)

def download_file(url, dest_path, min_bytes=1, validator=None):
    """Downloads a file with a progress bar if it doesn't already exist."""
    if is_valid_file(dest_path, min_bytes) and (validator is None or validator(dest_path)):
        print(f"{dest_path} already exists. Skipping download.", file=sys.stderr)
        return

    print(f"Downloading {url} to {dest_path}...", file=sys.stderr)

    response = requests.get(url, stream=True)
    total_size = int(response.headers.get('content-length', 0))

    with open(dest_path, "wb") as f, tqdm(
        total=total_size, unit="B", unit_scale=True, desc=os.path.basename(dest_path)
    ) as progress_bar:
        for chunk in response.iter_content(chunk_size=8192):
            f.write(chunk)
            progress_bar.update(len(chunk))

    if not is_valid_file(dest_path, min_bytes):
        raise RuntimeError(
            f"Downloaded file is invalid or incomplete: {dest_path} "
            f"({os.path.getsize(dest_path) if os.path.exists(dest_path) else 0} bytes)"
        )

    print("Download complete.", file=sys.stderr)

def ensure_model_files():
    """Ensures WavTokenizer files are available before loading the model."""
    download_file(CONFIG_URL, CONFIG_PATH)
    if is_valid_checkpoint(MODEL_PATH):
        return MODEL_PATH
    if is_valid_checkpoint(LEGACY_MODEL_PATH):
        print(f"Using local WavTokenizer checkpoint: {LEGACY_MODEL_PATH}", file=sys.stderr)
        return LEGACY_MODEL_PATH
    download_file(MODEL_URL, MODEL_PATH, MIN_MODEL_BYTES, is_valid_checkpoint)
    if not is_valid_checkpoint(MODEL_PATH):
        raise RuntimeError(f"Downloaded checkpoint is not a valid PyTorch zip archive: {MODEL_PATH}")
    return MODEL_PATH

#list of available speakers
AVAILABLE_SPEAKERS = [
    "idera", "jude", "joke", "umar", "osagie", "onye"
]

def load_model_and_tokenizer():
    """Loads the YarnGPT model and tokenizer."""
    hf_path = "saheedniyi/YarnGPT"
    model_path = ensure_model_files()

    #initialize tokenizer
    tokenizer_cls = AudioTokenizerV2 if os.getenv("YARNGPT_TOKENIZER", "v2").lower() == "v2" else AudioTokenizer
    audio_tokenizer = tokenizer_cls(hf_path, model_path, CONFIG_PATH)

    #load model using Hugging Face's caching system
    model = AutoModelForCausalLM.from_pretrained(hf_path, torch_dtype="auto")
    model = model.to(audio_tokenizer.device)

    return model, audio_tokenizer

def generate_speech(text, speaker="idera", temperature=0.1, repetition_penalty=1.1, max_length=4000):
    """Generate speech audio from input text using the selected speaker.
    
    This function converts text to speech using YarnGPT's text-to-speech model with
    Nigerian-accented English. It supports multiple preset voices and allows customization
    of generation parameters.

    Args:
        text (str): The input text to convert to speech.
        speaker (str, optional): The voice to use for speech generation.
            Must be one of: idera, jude, joke, umar, osagie, onye.
            Defaults to "idera".
        temperature (float, optional): Controls randomness in generation.
            Higher values (e.g., 0.8) make output more random,
            lower values (e.g., 0.1) make it more deterministic.
            Defaults to 0.1.
        repetition_penalty (float, optional): Penalizes repetition in generated speech.
            Values > 1.0 reduce repetition. Defaults to 1.1.
        max_length (int, optional): Maximum length of generated sequence.
            Longer text needs higher values. Defaults to 4000.

    Returns:
        torch.Tensor: A 2D tensor containing the generated audio waveform
            with shape (1, num_samples) and sample rate of 24kHz.

    Raises:
        ValueError: If speaker is not one of the available preset voices.
        
    Example:
        >>> from yarngpt import generate_speech
        >>> import torchaudio
        >>> 
        >>> # Generate speech with default settings
        >>> audio = generate_speech("Hello, how are you?")
        >>> 
        >>> # Save the generated audio
        >>> torchaudio.save("output.wav", audio, sample_rate=24000)
        >>> 
        >>> # Use a different speaker with custom parameters
        >>> audio = generate_speech(
        ...     "This is a test.",
        ...     speaker="joke",
        ...     temperature=0.2,
        ...     repetition_penalty=1.2
        ... )
    """
    if speaker not in AVAILABLE_SPEAKERS:
        raise ValueError(f"Speaker must be one of: {', '.join(AVAILABLE_SPEAKERS)}")
    
    model, audio_tokenizer = load_model_and_tokenizer()
    prompt = audio_tokenizer.create_prompt(text, speaker)
    input_ids = audio_tokenizer.tokenize_prompt(prompt)
    
    output = model.generate(
        input_ids=input_ids,
        temperature=temperature,
        repetition_penalty=repetition_penalty,
        max_length=max_length
    )
    
    codes = audio_tokenizer.get_codes(output)
    audio = audio_tokenizer.get_audio(codes)
    
    return audio
