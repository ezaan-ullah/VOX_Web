import json
import zipfile

import pytest

from vox.results import ordered_metrics, read_runs, summarise, validate_run


def seed_file(task="GTZAN", seed=42, acc=0.85, metric="accuracy", **over):
    d = {"protocol": "evar", "task": task, "seed": seed, "best_epoch": 10, "epochs_run": 30, "seconds": 0.5,
         "test": {metric: acc, "macro_f1": acc - 0.01}, "valid": {metric: acc - 0.05, "macro_f1": acc - 0.06},
         "classes": ["a", "b", "c"], "sizes": {"train": 100, "valid": 20, "test": 30},
         "history": [{"epoch": e, "train_loss": 1 / e, f"valid_{metric}": acc * e / 30} for e in range(1, 31)]}
    d.update(over)
    return d


def test_summarise_matches_the_t_interval():
    s = summarise([85.17, 82.41, 85.86, 83.79, 85.52, 85.52])     # GTZAN A0, seeds 42-47 (rounded inputs)
    assert s == pytest.approx({"mean": 84.71, "std": 1.34, "ci_low": 83.31, "ci_high": 86.11, "n": 6}, abs=0.011)
    assert summarise([70.0]) == {"mean": 70.0, "std": None, "ci_low": None, "ci_high": None, "n": 1}


@pytest.mark.parametrize("change,msg", [
    ({"test": {"macro_f1": 0.5}}, "no test accuracy"),
    ({"test": {"accuracy": 85.0}}, "between 0 and 1"),
    ({"seed": "42"}, "whole number"),
    ({"sizes": {"train": 1}}, "sizes.valid"),
])
def test_validate_run_rejects_bad_files(change, msg):
    with pytest.raises(ValueError, match=msg):
        validate_run(seed_file(**change), "accuracy")
    d = seed_file()
    del d["history"]
    with pytest.raises(ValueError, match="missing history"):
        validate_run(d, "accuracy")


def test_read_runs_from_zip_and_folder(tmp_path):
    zp = tmp_path / "runs.zip"
    with zipfile.ZipFile(zp, "w") as z:
        z.writestr("runs/evar/GTZAN/seed42.json", json.dumps(seed_file()))
        z.writestr("runs/evar/GTZAN/notes.txt", "x")
    assert [n for n, _ in read_runs(zp)] == ["runs/evar/GTZAN/seed42.json"]
    (tmp_path / "f" / "MTT").mkdir(parents=True)
    (tmp_path / "f" / "MTT" / "seed43.json").write_text(json.dumps(seed_file("MTT", 43, metric="mAP")))
    assert read_runs(tmp_path / "f")[0][1]["seed"] == 43
    with pytest.raises(ValueError):
        read_runs(tmp_path / "missing")


def test_primary_metric_comes_first():
    assert ordered_metrics({"macro_f1", "roc_auc", "mAP"}, "mAP") == ["mAP", "roc_auc", "macro_f1"]
