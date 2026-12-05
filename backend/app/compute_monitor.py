"""Background monitor for the compute page: metrics history, event log, driver logs.

A daemon thread samples the Spark containers every ``INTERVAL`` seconds:
container CPU and memory from ``docker stats`` and task counters from the
Spark Connect driver's REST API. Samples are stored in the workspace database
for ``RETENTION_HOURS`` for the Metrics tab. State changes it notices (driver
unreachable, worker added or lost) go to the event log table, next to the
events the API records itself (session restarts, monitor start).
"""
from __future__ import annotations

import json
import logging
import re
import subprocess
import threading
import time
from typing import Any

import httpx

from . import db
from .config import settings

log = logging.getLogger("lakehouse.compute")

INTERVAL = 15
RETENTION_HOURS = 24
EVENT_RETENTION_DAYS = 30
_stop = threading.Event()
_thread: threading.Thread | None = None
_last: dict[str, Any] = {}

_UNITS = {"b": 1, "kb": 1e3, "mb": 1e6, "gb": 1e9, "tb": 1e12, "kib": 1024, "mib": 1024**2, "gib": 1024**3, "tib": 1024**4}


def _bytes(text: str) -> float:
    m = re.match(r"\s*([\d.]+)\s*([a-zA-Z]+)", text or "")
    if not m:
        return 0.0
    return float(m.group(1)) * _UNITS.get(m.group(2).lower(), 1)


def _pct(text: str) -> float:
    try:
        return float((text or "0").strip().rstrip("%"))
    except ValueError:
        return 0.0


def record_event(kind: str, message: str, **details: Any) -> None:
    db.execute(
        "INSERT INTO compute_events (id, time, type, message, details) VALUES (?,?,?,?,?)",
        (db.new_id(), db.now(), kind, message, db.dumps(details)),
    )


def events(limit: int = 200) -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM compute_events ORDER BY time DESC LIMIT ?", (limit,))
    for row in rows:
        row["details"] = db.loads(row.get("details"), {})
    return rows


def history(minutes: int = 60) -> list[dict[str, Any]]:
    cutoff = time.time() - minutes * 60
    rows = db.query("SELECT data FROM compute_samples WHERE ts >= ? ORDER BY ts", (cutoff,))
    return [db.loads(r["data"], {}) for r in rows]


def _store(point: dict[str, Any]) -> None:
    db.execute("INSERT OR REPLACE INTO compute_samples (ts, data) VALUES (?, ?)", (point["ts"], db.dumps(point)))
    db.execute("DELETE FROM compute_samples WHERE ts < ?", (time.time() - RETENTION_HOURS * 3600,))


def containers() -> list[str]:
    return [c.strip() for c in settings.spark_containers.split(",") if c.strip()]


def _docker_stats() -> dict[str, dict[str, float]] | None:
    names = containers()
    if not names:
        return None
    try:
        proc = subprocess.run(
            ["docker", "stats", "--no-stream", "--format", "{{json .}}", *names],
            capture_output=True, text=True, timeout=20,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    stats: dict[str, dict[str, float]] = {}
    for line in proc.stdout.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        used, _, limit = (row.get("MemUsage") or "").partition("/")
        stats[row.get("Name", "")] = {
            "cpu_pct": _pct(row.get("CPUPerc", "0")),
            "mem_used": _bytes(used),
            "mem_limit": _bytes(limit),
        }
    return stats or None


def _docker_cpus() -> int:
    """CPUs available to Docker; `docker stats` reports CPU % per core."""
    if "ncpu" not in _last:
        try:
            out = subprocess.run(["docker", "info", "--format", "{{.NCPU}}"], capture_output=True, text=True, timeout=20).stdout
            _last["ncpu"] = max(1, int(out.strip()))
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return 1
    return _last["ncpu"]


def _driver() -> dict[str, Any] | None:
    base = settings.spark_connect_ui.rstrip("/")
    try:
        with httpx.Client(timeout=5.0) as client:
            apps = client.get(f"{base}/api/v1/applications").json()
            if not apps:
                return None
            rows = client.get(f"{base}/api/v1/applications/{apps[0]['id']}/executors").json()
    except Exception:
        return None
    return {
        "active_tasks": sum(e.get("activeTasks", 0) for e in rows),
        "completed_tasks": sum(e.get("completedTasks", 0) for e in rows),
        "failed_tasks": sum(e.get("failedTasks", 0) for e in rows),
        "storage_used": sum(e.get("memoryUsed", 0) for e in rows),
        "storage_max": sum(e.get("maxMemory", 0) for e in rows),
        "cores": sum(e.get("totalCores", 0) for e in rows),
    }


def _workers() -> int | None:
    try:
        with httpx.Client(timeout=5.0) as client:
            data = client.get(f"{settings.spark_master_ui.rstrip('/')}/json/").json()
        return int(data.get("aliveworkers", 0))
    except Exception:
        return None


def sample() -> dict[str, Any]:
    stats = _docker_stats()
    driver = _driver()
    workers = _workers()
    point: dict[str, Any] = {"ts": time.time(), "time": db.now(), "containers": stats or {}, "driver": driver, "workers": workers}
    if stats:
        # Share of all Docker CPUs used by the Spark containers, 0-100.
        point["cpu_pct"] = round(sum(s["cpu_pct"] for s in stats.values()) / _docker_cpus(), 2)
        point["cpus"] = _docker_cpus()
        point["mem_used"] = sum(s["mem_used"] for s in stats.values())
        point["mem_limit"] = max(s["mem_limit"] for s in stats.values())
    prev = _last.get("completed_tasks")
    if driver:
        done = driver["completed_tasks"]
        point["tasks_per_min"] = 0 if prev is None or done < prev else round((done - prev) * 60 / INTERVAL, 1)
        _last["completed_tasks"] = done
    _transitions(driver is not None, workers)
    _store(point)
    return point


def _transitions(driver_up: bool, workers: int | None) -> None:
    was_up = _last.get("driver_up")
    if was_up is not None and was_up != driver_up:
        if driver_up:
            record_event("DRIVER_HEALTHY", "The Spark Connect driver is responding again.")
        else:
            record_event("DRIVER_NOT_RESPONDING", "The Spark Connect driver's application UI stopped responding.")
    _last["driver_up"] = driver_up
    prev = _last.get("workers")
    if workers is not None and prev is not None and workers != prev:
        if workers > prev:
            record_event("WORKERS_ADDED", f"Alive workers went from {prev} to {workers}.", workers=workers)
        else:
            record_event("WORKERS_LOST", f"Alive workers went from {prev} to {workers}.", workers=workers)
    if workers is not None:
        _last["workers"] = workers


def _loop() -> None:
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() - EVENT_RETENTION_DAYS * 86400))
    db.execute("DELETE FROM compute_events WHERE time < ?", (cutoff,))
    first = sample()
    record_event(
        "MONITORING_STARTED",
        "The workspace API started monitoring the cluster.",
        workers=first.get("workers"),
        driver_reachable=first.get("driver") is not None,
    )
    while not _stop.wait(INTERVAL):
        try:
            sample()
        except Exception:  # noqa: BLE001
            log.exception("compute sample failed")


def start() -> None:
    global _thread
    if _thread and _thread.is_alive():
        return
    _stop.clear()
    _thread = threading.Thread(target=_loop, name="compute-monitor", daemon=True)
    _thread.start()


def stop() -> None:
    _stop.set()


def driver_logs(lines: int = 500) -> dict[str, Any]:
    """Tail of the Spark Connect server's container log (stdout and stderr)."""
    name = settings.spark_driver_container
    try:
        proc = subprocess.run(
            ["docker", "logs", "--timestamps", "--tail", str(max(1, min(lines, 5000))), name],
            capture_output=True, text=True, timeout=20,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"container": name, "available": False, "error": str(exc), "lines": []}
    if proc.returncode != 0:
        return {"container": name, "available": False, "error": (proc.stderr or "docker logs failed").strip(), "lines": []}
    # Spark writes its log4j output to stderr; merge both streams by timestamp.
    merged = sorted((proc.stdout + proc.stderr).splitlines())
    out = []
    for raw in merged:
        stamp, _, text = raw.partition(" ")
        level = next((lv for lv in ("ERROR", "WARN", "INFO", "DEBUG") if f" {lv} " in f" {text} "), None)
        out.append({"time": stamp, "level": level, "text": text})
    return {"container": name, "available": True, "error": None, "lines": out}
