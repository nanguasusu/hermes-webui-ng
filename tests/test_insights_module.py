"""Contract checks for the analytics builder apart from its HTTP adapter."""

import json
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Barrier

from api.insights import build_insights_payload


def _profile(root, name, now):
    root.mkdir()
    (root / "_index.json").write_text(json.dumps([{
        "id": name, "model": name, "updated_at": now - 60,
        "message_count": 1, "input_tokens": 13, "output_tokens": 3,
    }]), encoding="utf-8")
    db_path = root / "state.db"
    with closing(sqlite3.connect(db_path)) as db:
        with db:
            db.execute("""
                CREATE TABLE sessions (
                    id TEXT, source TEXT, model TEXT, message_count INTEGER,
                    input_tokens INTEGER, output_tokens INTEGER,
                    estimated_cost_usd REAL, started_at REAL, ended_at REAL
                )
            """)
            db.execute(
                "INSERT INTO sessions VALUES (?, 'cli', ?, 1, 24, 4, 0, ?, ?)",
                (name, f"{name}-cli", now - 120, now - 60),
            )
    return db_path


def test_payload_scopes_webui_and_cli_sources_per_call(tmp_path):
    now = time.time()
    alpha_dir, beta_dir = tmp_path / "alpha", tmp_path / "beta"
    alpha_db = _profile(alpha_dir, "alpha", now)
    beta_db = _profile(beta_dir, "beta", now)
    # Interleave two resolvers to catch shared globals carrying a different
    # caller's sidecar index or CLI profile across simultaneous requests.
    both_resolving = Barrier(2, timeout=5)

    def synchronized_path(db_path):
        both_resolving.wait()
        return db_path

    with ThreadPoolExecutor(max_workers=2) as pool:
        alpha = pool.submit(
            build_insights_payload, "days=7",
            session_dir=alpha_dir, active_state_db_path=lambda: synchronized_path(alpha_db),
        )
        beta = pool.submit(
            build_insights_payload, "days=30",
            session_dir=beta_dir, active_state_db_path=lambda: synchronized_path(beta_db),
        )
        for expected, future, days in [("alpha", alpha, 7), ("beta", beta, 30)]:
            data = future.result()
            assert data["period_days"] == days
            assert len(data["daily_tokens"]) == days
            assert data["total_sessions"] == 2
            assert data["total_tokens"] == 44
            assert {row["model"] for row in data["models"]} == {expected, f"{expected}-cli"}


def test_payload_retains_webui_usage_if_active_db_resolver_fails(tmp_path):
    session_dir = tmp_path / "alpha"
    _profile(session_dir, "alpha", time.time())

    def unavailable():
        raise OSError("fixture: no active CLI database")

    data = build_insights_payload(
        "days=7", session_dir=session_dir, active_state_db_path=unavailable,
    )
    assert data["total_sessions"] == 1
    assert data["total_tokens"] == 16
