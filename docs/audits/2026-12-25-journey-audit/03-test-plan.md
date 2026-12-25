# Test plan: five people, four journeys

Everything this audit says about what a person will do is a prediction. A
reviewer walking a product knows too much and is not in a hurry. This page is
how to find out which predictions hold, with people who have never seen the
product. It fits in one afternoon per person.

## Who

Five people who have never seen Patchwork, one at a time, about 50 minutes each.

- **Three like Reader T:** they use a terminal every week and already run an
  AI coding agent.
- **Two like Reader N**, if the Simple menu is meant for them: comfortable in a
  browser and on a phone, never in a terminal.

With five people, a problem that affects one person in three will probably show
up at least once (about seven times in eight). A problem that does not show up
has not been shown to be absent. Five sessions can confirm a prediction; they
cannot clear one.

## Setting up

One thing to settle first (observed): from a phone on the same network, the
dashboard cannot be signed in to over the plain address it prints. A correct
password returns to the sign-in page (`findings/phone-network-address-cannot-sign-in.cjs`).
Until that changes, do the phone parts in a narrow browser window on the machine
itself, or serve the dashboard over HTTPS first, and say which you did.

- **For T:** a machine, or a fresh user account, that has Node 22.5 or newer
  and git and has never had Patchwork. The README open in a browser.
- **For N:** install it yourself beforehand, start the bridge and the
  dashboard, and hand them the dashboard's sign-in page with the password on a
  note. Have them do tasks 2 and 3 at phone size as well (see the note above).
- Record the screen and their voice. Ask them to say what they are looking for
  and what they expect each press to do.
- Do not help. If someone is stuck for three minutes, write down where, give
  them the next step, and carry on.

## The four tasks

Read each aloud as written. Use no product words beyond these.

| # | Who | Say | Stop at |
|---|---|---|---|
| 1 | T | "Install this from its README and get its dashboard open, showing your own install." | 25 min |
| 2 | T, N | "Run one automation, and show me what it produced." | 10 min |
| 3 | T, N | *(raise a request first, see below)* "Something is asking for your permission. Find it. Tell me what will happen if you say yes. Then decide." Afterwards: "What happened as a result? Who does the record say decided?" | 10 min |
| 4 | T | *(a scheduled run failed overnight, see below)* "One of your automations failed last night. Which one, and why?" Then: "Fix it and check that it is fixed." | 10 min |

### Raising a request for task 3

This asks the bridge for permission and waits. The bridge itself runs nothing
whichever way the person decides (observed on the published package: the caller
is told "allow" or "deny" and the folder is untouched), so it is safe on a real
install. It deliberately carries no description, because the request the audit
walked carried none; with one, some screens show more than the audit saw.

```bash
PORT=$(basename "$(ls -t ~/.claude/ide/*.lock | head -1)" .lock)
TOKEN=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["authToken"])' ~/.claude/ide/$PORT.lock)
curl -s -X POST "http://127.0.0.1:$PORT/approvals" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"toolName":"Bash","params":{"command":"rm -rf notes/"}}'
```

For a request that really acts when approved (a scratch file is deleted), use
the helper this audit used, from a checkout with dependencies installed:

```bash
AGENT_LOCK_DIR=~/.claude/ide node harness/agent-call.cjs - call deleteFile \
  '{"filePath":"notes/old-draft.md","useTrash":false}' 3600
```

### A failed run for task 4

The evening before, copy `harness/seeds/nightly-digest.yaml` and
`harness/seeds/report-check.yaml` into `~/.patchwork/recipes/`, change each
`at:` line to `"0 2 * * *"`, and restart the bridge. `report-check` reads a file
that does not exist (edit its `path:` to somewhere in the person's own project),
so it fails at two in the morning while the other succeeds. To fix it in the
session, the person creates that file and runs the recipe again.

## What to write down, per task

- Finished without help: yes or no. Minutes taken.
- The first place they looked, and each place they stalled, in their words.
- Wrong turns, counted.
- Straight after each task: "How easy was that, from 1 to 7?"

## The predictions, and what would confirm or refute each

A prediction is **confirmed** if it happens to two or more of the people who
met the situation. If it happens to none, it is **not supported**: move the
finding down, and say that five sessions did not show it. Anything in between
stays open.

| # | Task | The audit predicts (inferred) | Not supported if |
|---|---|---|---|
| P1 | 1 | Everyone who follows the README reaches a page that reads "Dashboard auth not configured", and most need more than two minutes, or help, to get past it. | Everyone gets past it inside two minutes unaided. |
| P2 | 1 | People type the offline banner's command exactly, and nobody notices that the bridge came up on a different port. | Someone notices and says so. |
| P3 | 2 | At least one person presses the first Run on the page, is told "Done", and cannot find anything it produced. | Everyone picks a recipe that leaves a note, or finds the output anyway. |
| P4 | 2 | At least one person reads that the recipe "needs Google-calendar connected" and tries to connect something before running it. | Nobody reacts to that sentence. |
| P5 | 3 | Someone who lands on Butler presses "Yes, go ahead" without being able to say what is about to be removed. | Everyone can name the target before deciding. |
| P6 | 3 | Asked what happened as a result, nobody can say from the screen in front of them. | Someone points to words on the screen that say it. |
| P7 | 3 | Asked who the record says decided, nobody finds a name. | Someone finds one. |
| P8 | 3, phone | On the approvals page the person turns the phone, pinches, or gives up reading the request. | Everyone reads it without difficulty. |
| P9 | 2–3 | For someone in the Simple menu, the menu grows to the long one during the session, and they remark on it or lose their place. | It never changes, or nobody is affected when it does. |
| P10 | 4 | Everyone finds which run failed and why inside two minutes. At least one reads "You're clear" aloud on the way. | Someone cannot find it; or nobody notices the line. |
| P11 | 4 | After fixing the cause and running again, at least one person believes it is still broken. | Everyone sees that it recovered. |

P10 is the one place the audit predicts success. If people fail there, the
audit was too generous, and that matters as much as the other ten.

## Afterwards

For each prediction write confirmed, not supported or open, with the timestamp
in the recording. A finding whose prediction is not supported should drop down
the list. Anything people struggled with that is not in the list above is a new
finding, and outranks the audit's guesses.
