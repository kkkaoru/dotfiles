#!/usr/bin/env python3
"""Run a command at low priority, pausing/resuming its process group on high Mac load."""

from __future__ import annotations

import argparse
import os
import re
import signal
import subprocess
import sys
import time
from dataclasses import dataclass

LOAD_RE = re.compile(r"\{\s*([0-9.]+)")
MEM_FREE_RE = re.compile(r"System-wide memory free percentage:\s*(\d+)%")
CPU_SPEED_RE = re.compile(r"CPU_Speed_Limit\s*=\s*(\d+)")


@dataclass(frozen=True)
class HostMetrics:
    load_1m: float
    ncpu: int
    mem_free_pct: int
    cpu_speed_limit: int


def read_ncpu() -> int:
    try:
        out = subprocess.check_output(["sysctl", "-n", "hw.ncpu"], text=True, timeout=3)
        return max(1, int(out.strip()))
    except (OSError, ValueError, subprocess.SubprocessError):
        return max(1, os.cpu_count() or 1)


def read_load_1m() -> float:
    try:
        out = subprocess.check_output(["sysctl", "-n", "vm.loadavg"], text=True, timeout=3)
        match = LOAD_RE.search(out)
        if match:
            return float(match.group(1))
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return os.getloadavg()[0]


def read_mem_free_pct() -> int:
    try:
        out = subprocess.check_output(["memory_pressure", "-Q"], text=True, timeout=5)
        match = MEM_FREE_RE.search(out)
        if match:
            return int(match.group(1))
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return 100


def read_cpu_speed_limit() -> int:
    try:
        out = subprocess.check_output(["pmset", "-g", "therm"], text=True, timeout=5)
        match = CPU_SPEED_RE.search(out)
        if match:
            return int(match.group(1))
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return 100


def sample_metrics(ncpu: int) -> HostMetrics:
    return HostMetrics(
        load_1m=read_load_1m(),
        ncpu=ncpu,
        mem_free_pct=read_mem_free_pct(),
        cpu_speed_limit=read_cpu_speed_limit(),
    )


def should_pause(
    metrics: HostMetrics,
    pause_load_ratio: float,
    min_mem_free_pct: int,
    min_cpu_speed: int,
) -> str | None:
    reasons: list[str] = []
    if metrics.load_1m >= metrics.ncpu * pause_load_ratio:
        reasons.append(f"load={metrics.load_1m:.2f}/{metrics.ncpu}")
    if metrics.mem_free_pct < min_mem_free_pct:
        reasons.append(f"mem_free={metrics.mem_free_pct}%<{min_mem_free_pct}%")
    if metrics.cpu_speed_limit < min_cpu_speed:
        reasons.append(f"cpu_speed={metrics.cpu_speed_limit}%<{min_cpu_speed}%")
    return ", ".join(reasons) if reasons else None


def can_resume(
    metrics: HostMetrics,
    resume_load_ratio: float,
    resume_mem_free_pct: int,
    resume_cpu_speed: int,
) -> bool:
    return (
        metrics.load_1m <= metrics.ncpu * resume_load_ratio
        and metrics.mem_free_pct >= resume_mem_free_pct
        and metrics.cpu_speed_limit >= resume_cpu_speed
    )


def signal_pgroup(pgid: int, sig: int) -> None:
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        pass


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interval", type=float, default=5.0)
    parser.add_argument("--pause-load-ratio", type=float, default=0.75)
    parser.add_argument("--resume-load-ratio", type=float, default=0.55)
    parser.add_argument("--min-mem-free", type=int, default=15)
    parser.add_argument("--resume-mem-free", type=int, default=22)
    parser.add_argument("--min-cpu-speed", type=int, default=80)
    parser.add_argument("--resume-cpu-speed", type=int, default=90)
    parser.add_argument("--nice", type=int, default=10)
    parser.add_argument("--status-every", type=float, default=30.0)
    parser.add_argument("--watch-dir", default="")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    ns = parser.parse_args(argv)
    if ns.command and ns.command[0] == "--":
        ns.command = ns.command[1:]
    if not ns.command:
        parser.error("missing command after --")
    return ns


def dir_size_gb(path: str) -> float:
    total = 0
    for root, _, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total / 1_000_000_000


def log(msg: str) -> None:
    stamp = time.strftime("%H:%M:%S")
    print(f"[load-throttle {stamp}] {msg}", file=sys.stderr, flush=True)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    ncpu = read_ncpu()

    # Wait before launching if the host is already overloaded.
    while True:
        metrics = sample_metrics(ncpu)
        reason = should_pause(metrics, args.pause_load_ratio, args.min_mem_free, args.min_cpu_speed)
        if reason is None:
            break
        log(f"waiting before start ({reason})")
        time.sleep(args.interval)

    def preexec() -> None:
        os.setsid()
        try:
            os.nice(args.nice)
        except OSError:
            pass

    proc = subprocess.Popen(args.command, preexec_fn=preexec)
    pgid = proc.pid
    paused = False
    last_status = time.monotonic()

    def handle_term(signum: int, _frame: object) -> None:
        if paused:
            signal_pgroup(pgid, signal.SIGCONT)
        signal_pgroup(pgid, signum)
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGINT, handle_term)
    signal.signal(signal.SIGTERM, handle_term)

    try:
        while True:
            rc = proc.poll()
            if rc is not None:
                return rc
            metrics = sample_metrics(ncpu)
            if not paused:
                reason = should_pause(
                    metrics, args.pause_load_ratio, args.min_mem_free, args.min_cpu_speed
                )
                if reason is not None:
                    signal_pgroup(pgid, signal.SIGSTOP)
                    paused = True
                    log(f"PAUSED ({reason})")
            elif can_resume(
                metrics, args.resume_load_ratio, args.resume_mem_free, args.resume_cpu_speed
            ):
                signal_pgroup(pgid, signal.SIGCONT)
                paused = False
                log(
                    f"RESUMED (load={metrics.load_1m:.2f}/{metrics.ncpu}, "
                    f"mem_free={metrics.mem_free_pct}%, cpu_speed={metrics.cpu_speed_limit}%)"
                )

            now = time.monotonic()
            if now - last_status >= args.status_every:
                state = "PAUSED" if paused else "RUNNING"
                size_note = f", size={dir_size_gb(args.watch_dir):.2f}GB" if args.watch_dir else ""
                log(
                    f"{state} (load={metrics.load_1m:.2f}/{metrics.ncpu}, "
                    f"mem_free={metrics.mem_free_pct}%, cpu_speed={metrics.cpu_speed_limit}%{size_note})"
                )
                last_status = now
            time.sleep(args.interval)
    finally:
        if paused:
            signal_pgroup(pgid, signal.SIGCONT)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
