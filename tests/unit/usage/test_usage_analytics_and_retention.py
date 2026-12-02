"""Unit tests for usage ledger retention (#3237), summary semantics (#3239/#3243), and analytics."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.threads import ThreadRepo
from octop.infra.db.repos.trajectory_events import TrajectoryEventRepo
from octop.infra.db.repos.usage import UsageRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.history.trajectory.types import TrajectoryEvent
from octop.infra.usage.analytics import (
    build_usage_context,
    build_usage_ledger,
    build_usage_overview,
    build_usage_sessions,
)


def _setup_db(tmp_path: Path) -> SqlitePool:
    pool = SqlitePool(tmp_path / "usage.db")
    run_migrations(pool)
    return pool


def test_migration_027_preserves_usage_on_agent_and_user_delete(tmp_path: Path) -> None:
    pool = _setup_db(tmp_path)
    users = UserRepo(pool)
    agents = AgentRepo(pool)
    usage = UsageRepo(pool)

    uid = users.create(username="alice", password_hash="hash", role="user")
    agents.create(agent_id="agt-del", user_id=uid, name="Deleted Expert")

    usage.record(
        agent_id="agt-del",
        user_id=uid,
        thread_id="t-keep",
        model="anthropic/claude-sonnet-4-6",
        input_tokens=1000,
        output_tokens=200,
        source="chat",
        agent_name="Deleted Expert",
        username="alice",
        ts=1_750_000_000,
    )

    # Delete both the agent and the user — usage_log MUST remain intact
    agents.delete("agt-del")
    users.delete(uid)
    assert agents.get("agt-del") is None
    assert users.get(uid) is None

    rows = usage.list_detail(user_id=uid, window="all")
    assert len(rows) == 1
    assert rows[0].agent_id == "agt-del"
    assert rows[0].agent_name == "Deleted Expert"
    assert rows[0].username == "alice"
    assert rows[0].total_tokens == 1200
    pool.close()


def test_summary_semantics_source_filters_and_unbounded_days(tmp_path: Path) -> None:
    pool = _setup_db(tmp_path)
    users = UserRepo(pool)
    agents = AgentRepo(pool)
    usage = UsageRepo(pool)

    uid = users.create(username="bob", password_hash="hash", role="user")
    agents.create(agent_id="a1", user_id=uid, name="Alpha")

    tz = ZoneInfo("Asia/Shanghai")
    base_ts = int(datetime(2026, 1, 1, 12, 0, tzinfo=tz).timestamp())

    # Insert 120 distinct days so > 100 days are never silently truncated (#3243)
    for i in range(120):
        usage.record(
            agent_id="a1",
            user_id=uid,
            thread_id=f"t-{i}",
            model="anthropic/claude-sonnet-4-6",
            input_tokens=100,
            output_tokens=50,
            source="chat" if i < 100 else "memory_extract",
            agent_name="Alpha",
            username="bob",
            ts=base_ts + i * 86400,
        )

    all_day = usage.summary(
        user_id=uid, window="all", granularity="by_day", timezone="Asia/Shanghai"
    )
    assert all_day["truncated"] is False
    assert all_day["total_buckets"] == 120
    assert len(all_day["buckets"]) == 120
    assert all_day["ledger_rows"] == 120
    assert all_day["chat_turns"] == 100
    assert all_day["turns"] == 100
    assert all_day["avg_per_turn"] == 150

    bg = usage.summary(user_id=uid, window="all", source="background", granularity="by_source")
    assert bg["ledger_rows"] == 20
    assert bg["chat_turns"] == 0
    assert bg["turns"] == 20
    assert bg["buckets"][0]["key"] == "memory_extract"

    capped = usage.summary(user_id=uid, window="all", granularity="by_source", max_buckets=1)
    assert capped["truncated"] is True
    assert capped["total_buckets"] == 2
    assert len(capped["buckets"]) == 1
    pool.close()


def test_analytics_four_views_end_to_end(tmp_path: Path) -> None:
    pool = _setup_db(tmp_path)
    users = UserRepo(pool)
    agents = AgentRepo(pool)
    threads = ThreadRepo(pool)
    traj = TrajectoryEventRepo(pool)
    usage = UsageRepo(pool)

    uid = users.create(username="carol", password_hash="hash", role="user")
    agents.create(agent_id="a-live", user_id=uid, name="Live Agent")
    agents.create(agent_id="a-gone", user_id=uid, name="Old Agent")

    tz = ZoneInfo("Asia/Shanghai")
    ts1 = int(datetime(2026, 6, 10, 10, 0, tzinfo=tz).timestamp())
    ts2 = int(datetime(2026, 6, 10, 10, 5, tzinfo=tz).timestamp())
    ts3 = int(datetime(2026, 6, 11, 14, 0, tzinfo=tz).timestamp())

    threads.insert(
        thread_id="t-1",
        agent_id="a-live",
        user_id=uid,
        channel_type="web",
        session_key="web:t-1",
        title="Context Design Session",
    )

    usage.record(
        agent_id="a-live",
        user_id=uid,
        thread_id="t-1",
        model="anthropic/claude-sonnet-4-6",
        input_tokens=40_000,
        output_tokens=2_000,
        cache_read_tokens=28_000,
        cache_write_tokens=4_000,
        reasoning_tokens=500,
        model_calls=2,
        source="chat",
        agent_name="Live Agent",
        username="carol",
        ts=ts1,
    )
    usage.record(
        agent_id="a-live",
        user_id=uid,
        thread_id="t-1",
        model="anthropic/claude-sonnet-4-6",
        input_tokens=15_000,  # sharp drop -> compaction sawtooth
        output_tokens=1_500,
        cache_read_tokens=10_000,
        cache_write_tokens=1_000,
        reasoning_tokens=200,
        model_calls=1,
        source="chat",
        agent_name="Live Agent",
        username="carol",
        ts=ts2,
    )
    usage.record(
        agent_id="a-gone",
        user_id=uid,
        thread_id="t-2",
        model="openai/gpt-4o",
        input_tokens=5_000,
        output_tokens=1_000,
        source="team",
        agent_name="Old Agent",
        username="carol",
        ts=ts3,
    )

    # Delete a-gone so analytics must mark it deleted=True with snapshot name
    agents.delete("a-gone")

    traj.append(
        TrajectoryEvent(
            event_id="ev-tool-1",
            agent_id="a-live",
            thread_id="t-1",
            seq=1,
            ts=float(ts1),
            kind="tool",
            turn_id="turn-1",
            request_seq=1,
            is_error=False,
            summary="bash",
            payload={
                "name": "bash",
                "tool_duration_ms": 1250,
                "result": "ok" * 100,
            },
        )
    )
    traj.append(
        TrajectoryEvent(
            event_id="ev-cmp-1",
            agent_id="a-live",
            thread_id="t-1",
            seq=2,
            ts=float(ts2),
            kind="compacted",
            turn_id="turn-2",
            request_seq=2,
            is_error=False,
            summary="compacted",
            payload={"summary": "compacted"},
        )
    )

    fake_server = SimpleNamespace(
        services=SimpleNamespace(
            usage_repo=usage,
            agent_repo=agents,
            user_repo=users,
            thread_repo=threads,
            trajectory_event_repo=traj,
        )
    )

    ov = build_usage_overview(
        fake_server,
        user_id=uid,
        agent_id=None,
        source=None,
        model=None,
        window="all",
        split_by="agent",
        timezone="Asia/Shanghai",
    )
    assert ov["totals"]["total_tokens"] == 64_500
    assert ov["totals"]["chat_turns"] == 2
    assert any(s["key"] == "a-gone" and s["deleted"] is True for s in ov["trend"]["series"])
    assert len(ov["top_models"]) == 2
    assert len(ov["calendar"]["days"]) >= 360

    led = build_usage_ledger(
        fake_server,
        user_id=uid,
        agent_id=None,
        source=None,
        model=None,
        window="all",
        query=None,
        limit=20,
        offset=0,
        timezone="Asia/Shanghai",
    )
    assert led["total"] == 3
    assert any(r["agent_name"] == "Old Agent" and r["agent_deleted"] is True for r in led["items"])

    sess = build_usage_sessions(
        fake_server,
        user_id=uid,
        agent_id=None,
        source=None,
        model=None,
        window="all",
        sort_by="tokens",
        query=None,
        limit=20,
        timezone="Asia/Shanghai",
    )
    assert sess["kpis"]["total_sessions"] == 2
    assert sess["kpis"]["total_tool_calls"] == 1
    assert sess["tools"][0]["name"] == "bash"
    assert sess["tools"][0]["avg_duration_ms"] == 1250
    # Confirm removed modules are NOT present
    assert "heatmap" not in sess
    assert "shape_distribution" not in sess
    assert "tool_trend_8w" not in sess

    ctx = build_usage_context(
        fake_server,
        user_id=uid,
        agent_id=None,
        window="all",
        timezone="Asia/Shanghai",
    )
    assert len(ctx["experts"]) == 2
    live_ctx = next(a for a in ctx["experts"] if a["agent_id"] == "a-live")
    assert live_ctx["compactions"] >= 1
    assert live_ctx["score"] >= 0
    assert len(ctx["sessions"]) >= 1
    pool.close()
