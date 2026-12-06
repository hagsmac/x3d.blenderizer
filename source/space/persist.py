"""Keep what the agents and the page record across Space restarts, in a PRIVATE dataset repo on the Hub.

A Space's disk is wiped on every restart or rebuild. The hub writes into $BLENDERIZER_DATA (cache/, accret/); this script

    persist.py restore    once at start: download the dataset into $BLENDERIZER_DATA (and creates it, private, if it is missing)
    persist.py sync       forever: every 2 minutes, upload what changed among the files worth keeping

Kept: accret/ (the muse's ledger and its readable digest), cache/agent-log.jsonl + agent-budget.json (the NVIDIA agent's log and
its hourly/daily budget, so a restart does not reset the caps), the saved tours and replays. Not kept: exports, shots, USD
(rebuilt from the scenes, cached by content). splats/ is only downloaded: put the .spz files there yourself (the Pantheon
capture and the Niantic samples are not redistributed in the code repo).

Needs HF_TOKEN (a write token, a Space secret). Without it everything is a no-op and the Space simply forgets on restart.
"""
import hashlib
import os
import sys
import time

DATA = os.environ.get("BLENDERIZER_DATA", "/home/node/data")
REPO = os.environ.get("BLENDERIZER_DATASET", "HagsMac/blenderizer-data")
TOKEN = os.environ.get("HF_TOKEN")
KEEP = ["accret/*", "cache/agent-log.jsonl", "cache/agent-budget.json", "cache/tour-latest.json", "cache/library-latest.json",
        "cache/tours/*", "cache/replay/**"]
MAX_FILE = 8_000_000


def say(*a):
    print("[persist]", *a, flush=True)


def kept_files():
    import fnmatch
    out = []
    for root, _, files in os.walk(DATA):
        for f in files:
            p = os.path.join(root, f)
            rel = os.path.relpath(p, DATA).replace(os.sep, "/")
            if any(fnmatch.fnmatch(rel, pat) or (pat.endswith("/**") and rel.startswith(pat[:-2])) for pat in KEEP):
                try:
                    if os.path.getsize(p) <= MAX_FILE:
                        out.append(p)
                except OSError:
                    pass
    return sorted(out)


def fingerprint():
    h = hashlib.sha256()
    for p in kept_files():
        st = os.stat(p)
        h.update(f"{p}\0{st.st_size}\0{int(st.st_mtime)}\n".encode())
    return h.hexdigest()


def api():
    from huggingface_hub import HfApi
    return HfApi(token=TOKEN)


def restore():
    os.makedirs(DATA, exist_ok=True)
    if not TOKEN:
        say("no HF_TOKEN: nothing is kept across restarts")
        return
    a = api()
    try:
        a.create_repo(REPO, repo_type="dataset", private=True, exist_ok=True)
    except Exception as e:   # not fatal: the Space runs, it just cannot keep things
        say("could not create or reach", REPO, "->", str(e)[:160])
        return
    try:
        from huggingface_hub import snapshot_download
        snapshot_download(REPO, repo_type="dataset", local_dir=DATA, token=TOKEN)
        n = len(kept_files())
        sp = os.path.join(DATA, "splats")
        say(f"restored from {REPO}: {n} kept files; splats: {sorted(os.listdir(sp)) if os.path.isdir(sp) else 'none'}")
    except Exception as e:
        say("restore failed ->", str(e)[:200])


def sync():
    if not TOKEN:
        return
    a, last = api(), None
    while True:
        time.sleep(120)
        try:
            fp = fingerprint()
            if fp == last:
                continue
            a.upload_folder(folder_path=DATA, repo_id=REPO, repo_type="dataset", allow_patterns=KEEP,
                            commit_message="sync " + time.strftime("%Y-%m-%d %H:%M:%SZ", time.gmtime()))
            last = fp
            say("synced", len(kept_files()), "files")
        except Exception as e:
            say("sync failed (will retry) ->", str(e)[:200])


if __name__ == "__main__":
    {"restore": restore, "sync": sync}[sys.argv[1]]()
