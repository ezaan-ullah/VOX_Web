"""Decoding and the single 6.08-s input window (report FR-11, Table 5.2)."""
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import torchaudio.functional as AF

from . import config


class AudioError(ValueError):
    """Raised with a message that can be shown to the visitor as is."""


@dataclass
class ClipWindow:
    samples: np.ndarray       # float32 mono at 16 kHz, exactly one window long
    duration_s: float         # length of the whole file
    sample_rate: int          # sample rate of the file
    channels: int
    analyzed_s: float         # audio actually analysed (≤ 6.08 s)
    padded: bool              # True if the selection was shorter than one window
    decode_ms: float
    start_s: float = 0.0      # where the selected window starts in the file
    window_s: float = config.WINDOW_SECONDS  # selected length (≤ one window); the rest is silence


def check_upload(filename: str, size: int) -> str:
    """Server-side checks of type and size; returns the lower-case extension."""
    ext = Path(filename or "").suffix.lower().lstrip(".")
    if ext not in config.ALLOWED_EXTENSIONS:
        raise AudioError("Unsupported file format. Please use WAV or MP3.")
    if size > config.MAX_UPLOAD_BYTES:
        raise AudioError("File too large (maximum 10 MB).")
    return ext


def load_window(path, seconds: float = config.WINDOW_SECONDS, start: float = 0.0,
                length: float | None = None) -> ClipWindow:
    """Reads `length` seconds (default: one window) from `start` as 16 kHz mono, zero-padded to exactly
    one window of `seconds`."""
    length = seconds if length is None else min(length, seconds)
    t0 = time.perf_counter()
    try:
        with sf.SoundFile(str(path)) as f:
            rate, channels, total = f.samplerate, f.channels, f.frames
            first = int(round(start * rate))
            past_end = total > 0 and first >= total
            if first > 0 and not past_end:
                f.seek(first)
            data = np.zeros((0, channels), np.float32) if past_end else \
                f.read(frames=int(np.ceil(length * rate)), dtype="float32", always_2d=True)
    except Exception as exc:  # corrupt, truncated or not really audio
        raise AudioError("The file could not be read.") from exc
    if data.size == 0:
        raise AudioError("The selected window starts after the end of the clip." if start > 0
                         else "The file could not be read.")

    mono = torch.from_numpy(data.mean(axis=1))
    if rate != config.SAMPLE_RATE:
        mono = AF.resample(mono, rate, config.SAMPLE_RATE)
    target = int(round(seconds * config.SAMPLE_RATE))
    analyzed = min(len(mono), int(round(length * config.SAMPLE_RATE)), target) / config.SAMPLE_RATE
    out = np.zeros(target, dtype=np.float32)
    keep = int(round(analyzed * config.SAMPLE_RATE))
    out[:keep] = mono[:keep].numpy()

    duration = total / rate if total and total > 0 else len(data) / rate
    return ClipWindow(out, float(duration), int(rate), int(channels), float(analyzed),
                      analyzed < seconds - 1e-3, (time.perf_counter() - t0) * 1000, float(start), float(length))
