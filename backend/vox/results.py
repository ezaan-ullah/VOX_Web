"""Evaluation runs: reading EVAR's per-seed result files and summarising them across seeds.

Each seed file (runs/evar/<Task>/seed42.json) holds every test and validation metric, the dataset
sizes, the class list, the best epoch and the training history of one linear probe. No database or
web code here, so the functions can be tested and reused on their own.
"""
import json
import math
import statistics
import zipfile
from pathlib import Path

# EVAR's task name -> the dashboard's task code.
EVAR_TASKS = {"GTZAN": "genre", "MTT": "tagging", "NSynthI": "instrument", "NSynthP": "pitch", "FMA-small": "fma_small"}

METRIC_LABELS = {"accuracy": "Accuracy", "balanced_accuracy": "Balanced accuracy", "mAP": "mAP", "roc_auc": "ROC-AUC",
                 "macro_precision": "Macro precision", "macro_f1": "Macro F1"}

# Two-sided 95% critical values of Student's t for 1..30 degrees of freedom.
_T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131,
        2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042]

REQUIRED = ("task", "seed", "test", "valid", "sizes", "classes", "history")


def t95(df: int) -> float:
    return _T95[df - 1] if df <= len(_T95) else 1.96


def summarise(values) -> dict:
    """Mean, sample standard deviation and 95% t-interval of values (already in percent)."""
    v = [float(x) for x in values]
    mean = statistics.fmean(v)
    if len(v) < 2:
        return {"mean": round(mean, 2), "std": None, "ci_low": None, "ci_high": None, "n": len(v)}
    std = statistics.stdev(v)
    half = t95(len(v) - 1) * std / math.sqrt(len(v))
    return {"mean": round(mean, 2), "std": round(std, 2), "ci_low": round(mean - half, 2),
            "ci_high": round(mean + half, 2), "n": len(v)}


def read_runs(path) -> list[tuple[str, dict]]:
    """(source name, parsed JSON) for every seed*.json in a zip file or under a folder."""
    path = Path(path)
    out = []
    if path.is_file() and zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            for name in sorted(z.namelist()):
                if Path(name).name.startswith("seed") and name.endswith(".json"):
                    out.append((name, json.loads(z.read(name))))
    elif path.is_dir():
        for p in sorted(path.rglob("seed*.json")):
            out.append((str(p.relative_to(path)), json.loads(p.read_text(encoding="utf-8"))))
    else:
        raise ValueError(f"Not a zip file or folder: {path}")
    return out


def validate_run(d: dict, primary_metric: str) -> None:
    """Raises ValueError if a seed file is incomplete or holds impossible values."""
    missing = [k for k in REQUIRED if k not in d]
    if missing:
        raise ValueError(f"missing {', '.join(missing)}")
    if not isinstance(d["seed"], int):
        raise ValueError("seed must be a whole number")
    if primary_metric not in d["test"]:
        raise ValueError(f"no test {primary_metric}")
    for split in ("test", "valid"):
        for k, v in d[split].items():
            if not isinstance(v, (int, float)) or not 0 <= v <= 1:
                raise ValueError(f"{split} {k} must be between 0 and 1, got {v!r}")
    for k in ("train", "valid", "test"):
        if not isinstance(d["sizes"].get(k), int):
            raise ValueError(f"sizes.{k} missing")


def ordered_metrics(keys, primary: str) -> list[str]:
    """Primary metric first, then the others in METRIC_LABELS order, then any unknown ones."""
    known = [k for k in METRIC_LABELS if k in keys and k != primary]
    return [primary] + known + sorted(k for k in keys if k not in METRIC_LABELS and k != primary)
