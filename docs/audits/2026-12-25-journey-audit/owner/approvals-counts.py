# Counts only: how many approval requests were made, how each ended, and how
# long a person took. Prints no tool name, no file name and no id.
#
#   python3 approvals-counts.py          (reads ~/.patchwork, or $PATCHWORK_HOME)
#
# "expired" is a request nobody answered before its deadline. The product's own
# `patchwork approvals` reports decisions people made and leaves these out.
import json, os, statistics as st
home = os.path.expanduser(os.environ.get("PATCHWORK_HOME", "~/.patchwork"))
req, dec = {}, {}
path = os.path.join(home, "approval_log.jsonl")
if not os.path.exists(path):
    raise SystemExit("no approval log yet: nothing has ever been held for approval on this install")
for line in open(path):
    try:
        r = json.loads(line)
    except ValueError:
        continue
    if r.get("kind") == "request":
        req[r["callId"]] = r
    elif r.get("kind") == "decision":
        dec[r["callId"]] = r
ended = {}
for d in dec.values():
    ended[d.get("decision")] = ended.get(d.get("decision"), 0) + 1
waits = sorted(
    (dec[c]["decidedAt"] - req[c]["requestedAt"]) / 60000
    for c in dec
    if c in req and dec[c].get("decision") in ("approved", "rejected")
)
print("requests:", len(req))
print("ended as:", ended)
print("expired with nobody deciding:", ended.get("expired", 0))
print("still waiting or never recorded:", sum(1 for c in req if c not in dec))
if waits:
    print("minutes until a person decided: median %.1f, longest %.1f" % (st.median(waits), waits[-1]))
