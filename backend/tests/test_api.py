import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from conftest import FakeEncoder, random_probe, wav_bytes
from vox import config, db
from vox.service import Dashboard


def add_probe(Session, task, probe):
    probe.save(config.PROBES_DIR / "original" / f"{task}.pt")
    with Session() as s:
        m = s.scalar(select(db.Model).where(db.Model.code == "original"))
        t = s.scalar(select(db.Task).where(db.Task.code == task))
        s.add(db.Probe(model_id=m.id, task_id=t.id, path=f"original/{task}.pt"))
        s.commit()


def make_client(Session, with_probe=True):
    if with_probe:
        add_probe(Session, "genre", random_probe(10))
    import app as app_module
    dash = Dashboard(Session, encoder_factory=FakeEncoder).load()
    return TestClient(app_module.create_app(Session=Session, dashboard=dash, serve_frontend=False))


def test_catalogue_endpoints(env):
    Session, _ = env
    with make_client(Session) as c:
        assert c.get("/api/health").json()["models_loaded"] == ["original"]
        models = {m["code"]: m for m in c.get("/api/models").json()}
        assert models["original"]["loaded"] and not models["further"]["loaded"]
        tasks = {t["code"]: t for t in c.get("/api/tasks").json()}
        assert set(tasks) == {"genre", "tagging", "instrument", "pitch"}       # FMA-small is not in the demo
        assert tasks["genre"]["ready"]["original"]["ready"]
        assert not tasks["tagging"]["ready"]["original"]["ready"]
        assert c.get("/api/samples").json()[0]["code"] == "volatile_reaction"


def test_predict_upload_returns_real_shape_and_deletes_file(env):
    Session, tmp = env
    with make_client(Session) as c:
        r = c.post("/api/predict", data={"task": "genre", "model": "original"},
                   files={"file": ("song.wav", wav_bytes(seconds=8), "audio/wav")})
        assert r.status_code == 200, r.text
        body = r.json()
        res = body["results"][0]
        assert res["status"] == "ok" and len(res["top"]) == 10 and len(res["scores"]) == 10
        assert abs(sum(res["scores"]) - 1) < 1e-3
        stats = res["embedding_stats"]
        assert set(stats) == {"min", "max", "mean", "std", "norm"} and stats["min"] <= stats["mean"] <= stats["max"]
        assert body["input"]["analyzed_s"] == 6.08 and body["input"]["channels"] == 2
        assert list((tmp / "uploads").glob("*")) == []                       # upload deleted (FR-15)
    with Session() as s:
        logs = s.scalars(select(db.InferenceLog)).all()
        assert len(logs) == 1 and logs[0].status == "ok" and logs[0].source == "upload"


def test_predict_lists_top_10_and_returns_every_score(env):
    Session, _ = env
    add_probe(Session, "pitch", random_probe(112, seed=3))
    with make_client(Session) as c:
        res = c.post("/api/predict", data={"task": "pitch", "model": "original"},
                     files={"file": ("a.wav", wav_bytes(), "audio/wav")}).json()["results"][0]
    assert len(res["top"]) == 10 and len(res["scores"]) == 112 and len(res["labels"]) == 112
    probs = [e["probability"] for e in res["top"]]
    assert probs == sorted(probs, reverse=True) and probs[0] == max(res["scores"])
    assert all(res["labels"][e["index"]] == e["label"] and res["scores"][e["index"]] == e["probability"] for e in res["top"])


def test_tagging_uses_per_tag_thresholds(env):
    import numpy as np
    Session, _ = env
    probe = random_probe(50, multi_label=True, seed=5)
    probe.weight *= 30                                       # spread the sigmoid outputs over 0-1
    probe.thresholds = np.linspace(0.05, 0.95, 50).astype(np.float32)
    add_probe(Session, "tagging", probe)
    with make_client(Session) as c:
        res = c.post("/api/predict", data={"task": "tagging", "model": "original"},
                     files={"file": ("a.wav", wav_bytes(), "audio/wav")}).json()["results"][0]
    assert res["status"] == "ok" and "threshold" not in res and len(res["thresholds"]) == 50
    assert res["thresholds"][0] == 0.05 and res["thresholds"][-1] == 0.95
    on = {l for l, p, t in zip(res["labels"], res["scores"], res["thresholds"]) if p >= t}
    assert set(res["above_threshold"]) == on and 0 < len(on) < 50


def test_tagging_without_saved_thresholds_uses_the_task_default(env):
    Session, _ = env
    add_probe(Session, "tagging", random_probe(50, multi_label=True))
    with make_client(Session) as c:
        res = c.post("/api/predict", data={"task": "tagging", "model": "original"},
                     files={"file": ("a.wav", wav_bytes(), "audio/wav")}).json()["results"][0]
    assert res["thresholds"] == [0.5] * 50


def test_predict_without_probe_is_honest(env):
    Session, _ = env
    with make_client(Session) as c:
        res = c.post("/api/predict", data={"task": "tagging", "model": "original"},
                     files={"file": ("a.wav", wav_bytes(), "audio/wav")}).json()["results"][0]
        assert res["status"] == "no_probe" and "top" not in res and res["embedding"]


def test_compare_includes_untrained_model_as_unavailable(env):
    Session, _ = env
    with make_client(Session) as c:
        body = c.post("/api/predict", data={"task": "genre", "model": "original", "compare": "true"},
                      files={"file": ("a.wav", wav_bytes(), "audio/wav")}).json()
        statuses = {r["model"]: r["status"] for r in body["results"]}
        assert statuses == {"original": "ok", "further": "model_unavailable"}


def test_predict_uses_the_selected_window(env):
    Session, _ = env
    with make_client(Session) as c:
        body = c.post("/api/predict", data={"task": "genre", "model": "original", "start": "1.5", "length": "3"},
                      files={"file": ("a.wav", wav_bytes(seconds=8), "audio/wav")}).json()
        inp = body["input"]
        assert inp["start_s"] == 1.5 and inp["window_s"] == 3.0 and inp["analyzed_s"] == 3.0 and inp["padded"]


@pytest.mark.parametrize("start,length,msg", [
    ("0", "0.2", "between 1 and 6.08"),
    ("0", "7", "between 1 and 6.08"),
    ("-1", "6.08", "not valid"),
    ("nan", "6.08", "not valid"),
    ("20", "6.08", "after the end"),
])
def test_predict_rejects_bad_windows(env, start, length, msg):
    Session, _ = env
    with make_client(Session) as c:
        r = c.post("/api/predict", data={"task": "genre", "model": "original", "start": start, "length": length},
                   files={"file": ("a.wav", wav_bytes(seconds=8), "audio/wav")})
        assert r.status_code == 422 and msg in r.json()["detail"]


@pytest.mark.parametrize("name,payload,msg", [
    ("a.flac", b"xxxx", "Unsupported file format"),
    ("a.mp3", b"garbage" * 50, "could not be read"),
])
def test_predict_rejects_bad_files(env, name, payload, msg):
    Session, tmp = env
    with make_client(Session) as c:
        r = c.post("/api/predict", data={"task": "genre", "model": "original"},
                   files={"file": (name, payload, "application/octet-stream")})
        assert r.status_code == 422 and msg in r.json()["detail"]
        assert list((tmp / "uploads").glob("*")) == []


def test_predict_rejects_oversized_upload(env, monkeypatch):
    Session, _ = env
    monkeypatch.setattr(config, "MAX_UPLOAD_BYTES", 1000)
    with make_client(Session) as c:
        r = c.post("/api/predict", data={"task": "genre", "model": "original"},
                   files={"file": ("a.wav", wav_bytes(), "audio/wav")})
        assert r.status_code == 422 and "too large" in r.json()["detail"]


def _add_runs(Session):
    import json
    from test_results import seed_file
    with Session() as s:
        m = s.scalar(select(db.Model).where(db.Model.code == "original"))
        t = s.scalar(select(db.Task).where(db.Task.code == "tagging"))
        for seed, v in [(42, 0.39), (43, 0.40)]:
            d = seed_file("MTT", seed, v, metric="mAP", test={"macro_f1": v - 0.07, "roc_auc": 0.88, "mAP": v})
            s.add(db.EvaluationRun(model_id=m.id, task_id=t.id, seed=seed, best_epoch=10, epochs_run=30, seconds=9.0,
                                   n_classes=50, sizes=json.dumps(d["sizes"]), test=json.dumps(d["test"]),
                                   valid=json.dumps(d["valid"]), history=json.dumps(d["history"])))
        s.add(db.EvaluationResult(model_id=m.id, task_id=t.id, mean=39.5, std=0.71, ci_low=33.15, ci_high=45.85, n_seeds=2))
        s.commit()


def test_result_details(env):
    Session, _ = env
    _add_runs(Session)
    with make_client(Session) as c:
        by = {m["code"]: m for m in c.get("/api/results").json()["models"]}
        assert by["original"]["detailed"] == ["tagging"]
        d = c.get("/api/results/original/tagging").json()
        assert [m["key"] for m in d["metrics"]] == ["mAP", "roc_auc", "macro_f1"] and d["metrics"][0]["primary"]
        assert d["metrics"][0]["test"]["mean"] == 39.5 and d["metrics"][0]["test"]["n"] == 2
        assert d["summary"]["ci_low"] == 33.15
        assert d["facts"] == {"classes": 50, "protocol": "evar", "train": 100, "valid": 20, "test": 30}
        assert [r["seed"] for r in d["runs"]] == [42, 43] and d["runs"][1]["test"]["mAP"] == 40.0
        curve = d["curves"]["seeds"][0]
        assert d["curves"]["metric_label"] == "Validation mAP" and len(curve["points"]) == 30 and curve["best_epoch"] == 10
        assert c.get("/api/results/original/genre").status_code == 404           # no runs
        assert c.get("/api/results/nope/tagging").status_code == 404


def test_results_music_score(env):
    Session, _ = env
    with Session() as s:
        ids = {m.code: m.id for m in s.scalars(select(db.Model))}
        tids = {t.code: t.id for t in s.scalars(select(db.Task))}
        for task, v in {"genre": 80, "tagging": 40, "instrument": 70, "pitch": 90}.items():
            s.add(db.EvaluationResult(model_id=ids["original"], task_id=tids[task], mean=v))
        s.add(db.EvaluationResult(model_id=ids["mert_v1_95m"], task_id=tids["genre"], mean=75))
        s.commit()
    with make_client(Session) as c:
        body = c.get("/api/results").json()
        by = {m["code"]: m for m in body["models"]}
        assert by["original"]["music_score"] == 70.0
        assert by["mert_v1_95m"]["music_score"] is None                        # incomplete -> no score
        assert [m["code"] for m in c.get("/api/results?group=reference").json()["models"]] == ["mert_v1_95m"]
