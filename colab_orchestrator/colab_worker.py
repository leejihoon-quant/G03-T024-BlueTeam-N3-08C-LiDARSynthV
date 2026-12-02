"""
Colab Pro Remote Worker (GitHub Control Plane — Zero Merge Conflicts)
=====================================================================
Run this ONCE in 1 cell on each Google Colab Pro account (colab1, colab2, colab3).

Architecture:
- Reads commands & scripts from branch `main`: `jobs/<WORKER_ID>/command.json` & `task.py`.
- Pushes live status, GPU telemetry & logs to its own dedicated branch `status/<WORKER_ID>`
  using a single clean snapshot commit (zero commit bloat, zero conflicts across 3 workers).
- Adaptive polling:
    * IDLE: lightweight `git ls-remote` check every POLL_IDLE_SEC (default 30s)
    * RUNNING: pushes log snapshot every LOG_PUSH_SEC (default 90s / 1.5 min)
    * ERROR / DONE: pushes IMMEDIATELY (0s delay) so Antigravity can auto-fix right away!
"""

import json
import os
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

# ==================== CONFIG (Set via env vars in Colab cell) ====================
WORKER_ID = os.environ.get("WORKER_ID", "NB1")               # NB1 | NB2 | NB3 | NB4 | NB5 | NB6
GITHUB_REPO = os.environ.get("GITHUB_REPO", "")              # e.g. "username/vinfast-lidar-control"
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")            # Fine-grained PAT (Contents: Read & Write)
POLL_IDLE_SEC = int(os.environ.get("POLL_IDLE_SEC", "30"))   # Check for new job every 30s when idle
LOG_PUSH_SEC = int(os.environ.get("LOG_PUSH_SEC", "90"))     # Push live.log every 90s while running
AUTO_SHUTDOWN_IDLE_MIN = int(os.environ.get("AUTO_SHUTDOWN_IDLE_MIN", "0"))  # 0 = disabled
# =================================================================================

WORK_ROOT = Path("/content/colab_worker_workspace")
MAIN_DIR = WORK_ROOT / "repo_main"
STATUS_DIR = WORK_ROOT / "repo_status"


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def auth_url() -> str:
    clean = GITHUB_REPO.replace("https://github.com/", "").strip("/")
    return f"https://x-access-token:{GITHUB_TOKEN}@github.com/{clean}.git"


def run_cmd(cmd, cwd=None, check=False):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=check)


def get_gpu_info() -> str:
    try:
        res = run_cmd([
            "nvidia-smi",
            "--query-gpu=name,utilization.gpu,memory.used,memory.total",
            "--format=csv,noheader",
        ])
        return res.stdout.strip() if res.returncode == 0 else "CPU Only (No GPU)"
    except FileNotFoundError:
        return "CPU Only (No GPU)"


def init_repos():
    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    url = auth_url()

    if MAIN_DIR.exists():
        shutil.rmtree(MAIN_DIR)
    run_cmd(["git", "clone", "--depth", "1", "--branch", "main", url, str(MAIN_DIR)], check=True)

    if STATUS_DIR.exists():
        shutil.rmtree(STATUS_DIR)
    STATUS_DIR.mkdir(parents=True, exist_ok=True)
    run_cmd(["git", "init"], cwd=STATUS_DIR, check=True)
    run_cmd(["git", "config", "user.name", f"Colab-{WORKER_ID}"], cwd=STATUS_DIR, check=True)
    run_cmd(["git", "config", "user.email", f"{WORKER_ID}@colab.local"], cwd=STATUS_DIR, check=True)
    run_cmd(["git", "remote", "add", "origin", url], cwd=STATUS_DIR, check=True)


def push_status(state: str, job_id: int, log_text: str, note: str = "", exit_code=None):
    """Force-pushes a single clean snapshot commit to branch `status/<WORKER_ID>`."""
    branch = f"status/{WORKER_ID}"
    status_payload = {
        "worker_id": WORKER_ID,
        "state": state,  # IDLE | RUNNING | DONE | ERROR | SHUTDOWN
        "job_id": job_id,
        "exit_code": exit_code,
        "note": note,
        "gpu": get_gpu_info(),
        "updated_at": now_iso(),
    }
    (STATUS_DIR / "status.json").write_text(
        json.dumps(status_payload, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    # Keep last 250 lines of log so file stays tiny (<30KB)
    tail_lines = log_text.splitlines()[-250:]
    (STATUS_DIR / "live.log").write_text("\n".join(tail_lines), encoding="utf-8")

    # Recreate single orphan snapshot commit to keep repo super lightweight
    git_dir = STATUS_DIR / ".git"
    if git_dir.exists():
        shutil.rmtree(git_dir)
    run_cmd(["git", "init"], cwd=STATUS_DIR)
    run_cmd(["git", "config", "user.name", f"Colab-{WORKER_ID}"], cwd=STATUS_DIR)
    run_cmd(["git", "config", "user.email", f"{WORKER_ID}@colab.local"], cwd=STATUS_DIR)
    run_cmd(["git", "checkout", "-b", branch], cwd=STATUS_DIR)
    run_cmd(["git", "add", "status.json", "live.log"], cwd=STATUS_DIR)
    run_cmd(["git", "commit", "-m", f"[{WORKER_ID}] {state} job={job_id} @ {now_iso()}"], cwd=STATUS_DIR)
    run_cmd(["git", "remote", "add", "origin", auth_url()], cwd=STATUS_DIR)
    res = run_cmd(["git", "push", "-f", "origin", branch], cwd=STATUS_DIR)
    if res.returncode != 0:
        print(f"[{WORKER_ID}] Warning: push failed: {res.stderr.strip()}")


def get_remote_main_sha() -> str:
    res = run_cmd(["git", "ls-remote", auth_url(), "refs/heads/main"])
    if res.returncode == 0 and res.stdout.strip():
        return res.stdout.strip().split()[0]
    return ""


def sync_main():
    run_cmd(["git", "fetch", "--depth", "1", "origin", "main"], cwd=MAIN_DIR)
    run_cmd(["git", "reset", "--hard", "origin/main"], cwd=MAIN_DIR)


def unassign_colab_runtime():
    print(f"[{WORKER_ID}] Shutting down Colab runtime to save Compute Units...")
    try:
        from google.colab import runtime
        runtime.unassign()
    except Exception as e:
        print(f"[{WORKER_ID}] Not in Colab or unassign failed: {e}")


def run_job(job_id: int, script_path: Path, note: str):
    print(f"[{WORKER_ID}] >>> Starting job #{job_id}: {script_path} ({note})")
    log_file = WORK_ROOT / f"job_{job_id}.log"
    with open(log_file, "w", encoding="utf-8") as lf:
        proc = subprocess.Popen(
            ["python", "-u", str(script_path)],
            cwd=str(MAIN_DIR),
            stdout=lf,
            stderr=subprocess.STDOUT,
            text=True,
        )

        last_push = 0.0
        while proc.poll() is None:
            now = time.time()
            if now - last_push >= LOG_PUSH_SEC:
                text = log_file.read_text(encoding="utf-8", errors="replace")
                push_status("RUNNING", job_id, text, note=note)
                last_push = now
            time.sleep(5)

    final_log = log_file.read_text(encoding="utf-8", errors="replace")
    state = "DONE" if proc.returncode == 0 else "ERROR"
    print(f"[{WORKER_ID}] <<< Finished job #{job_id} with state={state} (code={proc.returncode})")
    # Push IMMEDIATELY on DONE or ERROR (0s delay!)
    push_status(state, job_id, final_log, note=note, exit_code=proc.returncode)


def main():
    assert GITHUB_REPO and GITHUB_TOKEN, "Please set GITHUB_REPO and GITHUB_TOKEN env vars!"
    print(f"[{WORKER_ID}] Booting Colab Worker | GPU: {get_gpu_info()}")
    init_repos()
    push_status("IDLE", 0, f"Worker {WORKER_ID} online and waiting for jobs.", note="boot")

    last_job_id = 0
    last_sha = ""
    idle_since = time.time()

    while True:
        try:
            sha = get_remote_main_sha()
            if sha and sha != last_sha:
                sync_main()
                last_sha = sha
                cmd_file = MAIN_DIR / "jobs" / WORKER_ID / "command.json"
                if cmd_file.exists():
                    cmd = json.loads(cmd_file.read_text(encoding="utf-8"))
                    job_id = int(cmd.get("job_id", 0))
                    action = cmd.get("action", "run")
                    note = cmd.get("note", "")

                    if action == "shutdown" and job_id > last_job_id:
                        push_status("SHUTDOWN", job_id, "Received shutdown command. Unassigning runtime.", note=note)
                        unassign_colab_runtime()
                        break

                    if action == "run" and job_id > last_job_id:
                        last_job_id = job_id
                        script_rel = cmd.get("script", f"jobs/{WORKER_ID}/task.py")
                        script_path = MAIN_DIR / script_rel
                        if script_path.exists():
                            run_job(job_id, script_path, note)
                        else:
                            push_status("ERROR", job_id, f"Script not found: {script_rel}", note=note, exit_code=1)
                        idle_since = time.time()

            if AUTO_SHUTDOWN_IDLE_MIN > 0 and (time.time() - idle_since) > AUTO_SHUTDOWN_IDLE_MIN * 60:
                push_status("SHUTDOWN", last_job_id, "Auto-shutdown due to idle timeout.", note="idle_timeout")
                unassign_colab_runtime()
                break

        except Exception as exc:
            print(f"[{WORKER_ID}] Loop error: {exc}")

        time.sleep(POLL_IDLE_SEC)


if __name__ == "__main__":
    main()
