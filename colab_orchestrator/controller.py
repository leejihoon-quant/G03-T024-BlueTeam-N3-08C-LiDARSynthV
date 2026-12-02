"""
Local Controller for 3 Google Colab Pro Workers (Antigravity / User CLI)
========================================================================
Commands:
  python controller.py status                     # View live status + last logs of colab1, colab2, colab3
  python controller.py dispatch colab1 script.py --note "Run nuScenes mini"
  python controller.py shutdown colab2            # Tell colab2 to unassign GPU runtime
"""

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

WORKERS = ["NB1", "NB2", "NB3", "NB4", "NB5", "NB6"]


def run(cmd, cwd=None, check=True):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=check)


def cmd_status(repo_dir: Path, tail_lines: int = 20):
    print("=" * 72)
    print("  LiDARSynthV (LSV) — 6x GOOGLE COLAB PRO LIVE MONITOR (NB1 -> NB6)")
    print("=" * 72)
    for w in WORKERS:
        branch = f"status/{w}"
        res = run(["git", "fetch", "--depth", "1", "origin", branch], cwd=repo_dir, check=False)
        if res.returncode != 0:
            print(f"\n[{w}] OFFLINE (chưa có nhánh {branch} trên GitHub)")
            continue

        st_res = run(["git", "show", f"origin/{branch}:status.json"], cwd=repo_dir, check=False)
        log_res = run(["git", "show", f"origin/{branch}:live.log"], cwd=repo_dir, check=False)
        if st_res.returncode != 0:
            print(f"\n[{w}] Không đọc được status.json")
            continue

        st = json.loads(st_res.stdout)
        icon = {"RUNNING": "🔵", "DONE": "🟢", "ERROR": "🔴", "IDLE": "⚪", "SHUTDOWN": "⚫"}.get(st["state"], "❓")
        print(f"\n{icon} [{w.upper()}] State: {st['state']} | Job #{st['job_id']} | Updated: {st['updated_at']}")
        print(f"   GPU : {st.get('gpu', 'N/A')}")
        if st.get("note"):
            print(f"   Note: {st['note']}")
        if log_res.returncode == 0 and log_res.stdout.strip():
            lines = log_res.stdout.strip().splitlines()[-tail_lines:]
            print("   --- Latest Log ---")
            for ln in lines:
                print(f"   | {ln}")


def cmd_dispatch(repo_dir: Path, worker: str, script_src: Path, note: str):
    if worker not in WORKERS:
        sys.exit(f"Invalid worker '{worker}'. Choose from {WORKERS}")
    if not script_src.exists():
        sys.exit(f"Script not found: {script_src}")

    job_dir = repo_dir / "jobs" / worker
    job_dir.mkdir(parents=True, exist_ok=True)
    cmd_file = job_dir / "command.json"

    prev_id = 0
    if cmd_file.exists():
        prev_id = int(json.loads(cmd_file.read_text(encoding="utf-8")).get("job_id", 0))
    new_id = prev_id + 1

    dest_script = job_dir / "task.py"
    shutil.copy2(script_src, dest_script)
    cmd_payload = {
        "job_id": new_id,
        "action": "run",
        "script": f"jobs/{worker}/task.py",
        "note": note,
    }
    cmd_file.write_text(json.dumps(cmd_payload, indent=2, ensure_ascii=False), encoding="utf-8")

    run(["git", "add", f"jobs/{worker}"], cwd=repo_dir)
    run(["git", "commit", "-m", f"dispatch({worker}): job #{new_id} - {note}"], cwd=repo_dir)
    run(["git", "push", "origin", "main"], cwd=repo_dir)
    print(f"Dispatched Job #{new_id} to {worker} ({note}) -> pushed to GitHub main!")


def cmd_shutdown(repo_dir: Path, worker: str):
    job_dir = repo_dir / "jobs" / worker
    job_dir.mkdir(parents=True, exist_ok=True)
    cmd_file = job_dir / "command.json"
    prev_id = int(json.loads(cmd_file.read_text(encoding="utf-8")).get("job_id", 0)) if cmd_file.exists() else 0
    new_id = prev_id + 1
    cmd_file.write_text(json.dumps({"job_id": new_id, "action": "shutdown", "note": "manual shutdown"}, indent=2), encoding="utf-8")
    run(["git", "add", f"jobs/{worker}"], cwd=repo_dir)
    run(["git", "commit", "-m", f"shutdown({worker}): job #{new_id}"], cwd=repo_dir)
    run(["git", "push", "origin", "main"], cwd=repo_dir)
    print(f"Sent SHUTDOWN command (Job #{new_id}) to {worker}!")


def main():
    p = argparse.ArgumentParser(description="Control 3 Google Colab Pro workers via GitHub")
    p.add_argument("--repo", default=".", help="Path to local Git control repo")
    sub = p.add_subparsers(dest="cmd", required=True)

    s_stat = sub.add_parser("status")
    s_stat.add_argument("--tail", type=int, default=20)

    s_disp = sub.add_parser("dispatch")
    s_disp.add_argument("worker", choices=WORKERS)
    s_disp.add_argument("script")
    s_disp.add_argument("--note", default="")

    s_shut = sub.add_parser("shutdown")
    s_shut.add_argument("worker", choices=WORKERS)

    args = p.parse_args()
    repo_dir = Path(args.repo).resolve()

    if args.cmd == "status":
        cmd_status(repo_dir, tail_lines=args.tail)
    elif args.cmd == "dispatch":
        cmd_dispatch(repo_dir, args.worker, Path(args.script).resolve(), args.note)
    elif args.cmd == "shutdown":
        cmd_shutdown(repo_dir, args.worker)


if __name__ == "__main__":
    main()
