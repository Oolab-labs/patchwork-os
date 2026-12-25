# Counts only: failed runs, and how long each failure stood before the same
# recipe next succeeded. Prints no recipe name and no error text.
#
#   python3 runs-counts.py               (reads ~/.patchwork, or $PATCHWORK_HOME)
#
# Nothing in the product records which runs a person opened, so "failed runs
# nobody looked at" cannot be counted. How long a failure stood before the next
# success is the nearest thing that can.
import collections, json, os, statistics as st
home = os.path.expanduser(os.environ.get("PATCHWORK_HOME", "~/.patchwork"))
last = {}
for name in ("runs.jsonl.1", "runs.jsonl"):
    path = os.path.join(home, name)
    if not os.path.exists(path):
        continue
    for line in open(path):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if r.get("taskId"):
            last[r["taskId"]] = r
runs = sorted(
    (
        r for r in last.values()
        if r.get("status") in ("done", "error")
        and not r.get("replay")
        and not str(r.get("recipeName", "")).endswith(":agent")
    ),
    key=lambda r: r.get("startedAt", 0),
)
by = collections.defaultdict(list)
for r in runs:
    by[r.get("recipeName")].append(r)
failed = [r for r in runs if r["status"] == "error"]
stood, never, latest_failed = [], 0, 0
for rs in by.values():
    if rs[-1]["status"] == "error":
        latest_failed += 1
    for i, r in enumerate(rs):
        if r["status"] != "error":
            continue
        nxt = next((x for x in rs[i + 1:] if x["status"] == "done"), None)
        if nxt:
            stood.append((nxt["startedAt"] - r["startedAt"]) / 3600000)
        else:
            never += 1
print("runs:", len(runs), "· failed:", len(failed), "· scheduled among the failed:", sum(1 for r in failed if r.get("trigger") == "cron"))
print("recipes whose latest run failed:", latest_failed, "of", len(by))
print("failures not yet followed by a success:", never)
if stood:
    print("hours a failure stood before the next success: median %.1f, longest %.1f" % (st.median(stood), max(stood)))
