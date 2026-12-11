"""The import-probes command: registers ready-made probe files, all or nothing."""
import argparse
import csv
import json
import sys
import zipfile
from pathlib import Path

import numpy as np
import pytest
from sqlalchemy import select

from conftest import random_probe
from test_results import seed_file
from vox import config, db
from vox.probes import Probe

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import manage  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
REAL_PROBES = REPO / "vox-probes" / "vox-probes"
REAL_RUNS = REAL_PROBES / "a0_evar_seeds.zip"


@pytest.fixture
def probe_dir(env, monkeypatch):
    _, tmp = env
    monkeypatch.setattr(config, "DB_PATH", tmp / "vox.db")
    d = tmp / "incoming"
    d.mkdir()
    random_probe(10).save(d / "GTZAN.pt")
    tags = random_probe(50, multi_label=True)
    tags.thresholds = np.full(50, 0.6, np.float32)
    tags.save(d / "MTT.pt")
    (d / "notes.txt").write_text("not a probe")
    return d


def run(folder, model="original"):
    manage.cmd_import_probes(argparse.Namespace(dir=str(folder), model=model))


def test_import_probes_writes_files_and_rows(env, probe_dir):
    Session, tmp = env
    run(probe_dir)
    assert Probe.load(tmp / "probes" / "original" / "genre.pt").labels == [f"label{i}" for i in range(10)]
    assert np.allclose(Probe.load(tmp / "probes" / "original" / "tagging.pt").thresholds, 0.6)
    with Session() as s:
        rows = s.execute(select(db.Task.code, db.Probe.path).join(db.Task, db.Probe.task_id == db.Task.id)).all()
        assert dict(rows) == {"genre": "original/genre.pt", "tagging": "original/tagging.pt"}
        genre = s.scalar(select(db.Task).where(db.Task.code == "genre"))
        assert [l.name for l in genre.labels] == [f"label{i}" for i in range(10)]
    run(probe_dir)                                         # re-importing replaces, never duplicates
    with Session() as s:
        assert len(s.scalars(select(db.Probe)).all()) == 2


@pytest.mark.parametrize("bad", ["shape", "multi_label", "thresholds"])
def test_import_probes_writes_nothing_if_any_file_is_wrong(env, probe_dir, bad):
    Session, tmp = env
    p = random_probe(11)
    if bad == "shape":
        p.weight = p.weight[:, :100]
    elif bad == "multi_label":
        p.multi_label = True
    else:
        p.thresholds = np.full(11, 1.5, np.float32)
    p.save(probe_dir / "NSynthI.pt")
    with pytest.raises(SystemExit, match="Nothing imported"):
        run(probe_dir)
    assert not (tmp / "probes").exists()
    with Session() as s:
        assert s.scalars(select(db.Probe)).all() == []


def test_import_probes_refuses_reference_models(env, probe_dir):
    with pytest.raises(SystemExit, match="kind m2d"):
        run(probe_dir, model="mert_v1_95m")


@pytest.mark.skipif(not REAL_PROBES.is_dir(), reason="vox-probes folder not present")
def test_real_probe_files_match_the_tasks(env):
    sizes = {"GTZAN": (10, False), "MTT": (50, True), "NSynthI": (11, False), "NSynthP": (112, False)}
    Session, _ = env
    with Session() as s:
        tasks = {t.code: t for t in s.scalars(select(db.Task))}
    for stem, (n, multi) in sizes.items():
        probe = Probe.load(REAL_PROBES / f"{stem}.pt")
        manage._check_probe(probe, tasks[manage.PROBE_FILES[stem]])
        assert len(probe.labels) == n and probe.multi_label == multi
        assert (probe.thresholds is not None) == multi


# ---------- import-runs ----------
@pytest.fixture
def runs_zip(env, monkeypatch):
    _, tmp = env
    monkeypatch.setattr(config, "DB_PATH", tmp / "vox.db")
    zp = tmp / "runs.zip"
    with zipfile.ZipFile(zp, "w") as z:
        for seed, acc in zip(range(42, 48), [0.8517, 0.8241, 0.8586, 0.8379, 0.8552, 0.8552]):
            z.writestr(f"runs/evar/GTZAN/seed{seed}.json", json.dumps(seed_file("GTZAN", seed, acc)))
        for seed in (42, 43):
            z.writestr(f"runs/evar/MTT/seed{seed}.json", json.dumps(seed_file("MTT", seed, 0.39, metric="mAP")))
    return zp


def import_runs(path, model="original"):
    manage.cmd_import_runs(argparse.Namespace(path=str(path), model=model))


def test_import_runs_stores_seeds_and_recomputes_the_summary(env, runs_zip):
    Session, _ = env
    import_runs(runs_zip)
    import_runs(runs_zip)                                   # re-importing replaces, never duplicates
    with Session() as s:
        runs = s.scalars(select(db.EvaluationRun)).all()
        assert len(runs) == 8 and sorted({r.seed for r in runs}) == list(range(42, 48))
        tid = s.scalar(select(db.Task.id).where(db.Task.code == "genre"))
        r = s.scalar(select(db.EvaluationResult).where(db.EvaluationResult.task_id == tid))
        assert (r.mean, r.std, r.ci_low, r.ci_high, r.n_seeds) == pytest.approx((84.71, 1.34, 83.31, 86.11, 6), abs=0.011)


def test_import_runs_writes_nothing_if_any_file_is_wrong(env, runs_zip):
    Session, _ = env
    with zipfile.ZipFile(runs_zip, "a") as z:
        z.writestr("runs/evar/NSynthI/seed42.json", json.dumps(seed_file("NSynthI", 42, 1.7)))
        z.writestr("runs/evar/Unknown/seed42.json", json.dumps(seed_file("Unknown", 42)))
    with pytest.raises(SystemExit, match="Nothing imported") as e:
        import_runs(runs_zip)
    assert "between 0 and 1" in str(e.value) and "unknown task" in str(e.value)
    with Session() as s:
        assert s.scalars(select(db.EvaluationRun)).all() == [] and s.scalars(select(db.EvaluationResult)).all() == []


@pytest.mark.skipif(not REAL_RUNS.exists(), reason="a0_evar_seeds.zip not present")
def test_real_runs_reproduce_the_a0_csv(env, monkeypatch):
    Session, tmp = env
    monkeypatch.setattr(config, "DB_PATH", tmp / "vox.db")
    import_runs(REAL_RUNS)
    with open(REPO / "data" / "a0_results.csv", newline="") as f:
        expected = {r["task"]: r for r in csv.DictReader(f)}
    with Session() as s:
        got = {t: r for t, r in s.execute(select(db.Task.code, db.EvaluationResult)
                                          .join(db.Task, db.EvaluationResult.task_id == db.Task.id)).all()}
    assert set(got) == set(expected)
    for task, row in expected.items():
        r = got[task]
        for field in ("mean", "ci_low", "ci_high"):
            assert abs(getattr(r, field) - float(row[field])) <= 0.011, (task, field)
        assert r.n_seeds == int(row["n_seeds"])
