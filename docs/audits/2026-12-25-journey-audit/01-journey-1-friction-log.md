# Journey 1 — install, to the dashboard open in a browser

A first run on a machine with no trace of the product, following the README
from the top. Every command was run in a throwaway home directory with a
cleaned environment (`harness/auditenv.sh`), under a pseudo-terminal, and its
output kept verbatim. Run on 2026-12-25 between 04:22 and 04:35 UTC.

- **Bridge:** the published package, `patchwork-os@1.2.7` from the registry.
- **Dashboard:** `main` at `80f9ac6`, because the README has the reader clone
  the default branch.
- **Machine:** Linux, Node 22.24.0, npm 10.9.9, git 2.43.0, 4 CPUs.

Labels: **observed** (seen running), **read** (read in source or docs),
**inferred** (a prediction about a person).

## The run, step by step

| # | Where the step comes from | What the reader does | What the product does | Seconds |
|---|---|---|---|---|
| 1 | README, *Install* | `npm install -g patchwork-os` | Installs 38 packages. One deprecation warning from a dependency. | 4.1 |
| 2 | README, *Install* | `patchwork-os init` | Scaffolds `~/.patchwork`, copies 5 recipes, registers a hook, prints a dashboard password and three "Next" steps. | 0.3 |
| 3 | README, *Install* | `git clone … && cd patchwork-os/dashboard` | Clones. | 2.6 |
| 4 | README, *Install* | `npm install` | 538 packages. Ends with `5 vulnerabilities (1 low, 1 moderate, 1 high, 2 critical)`. | 12.2 |
| 5 | README, *Install* | `npm run build` | Builds. Prints the framework's telemetry notice and six lint warnings from test files. | 55.9 |
| 6 | README, *Install* | `npm start` | Prints `⚠ "next start" does not work with "output: standalone" configuration. Use "node .next/standalone/server.js" instead.` and then `✓ Ready`. | 1 |
| 7 | README, *Install* | Opens `http://localhost:3200` | **A blank page with one line of text, HTTP 503.** See below. | — |
| 8 | *Not written anywhere* | Works out that the credentials `init` saved must be handed to the dashboard, copies `~/.patchwork/.env` to `dashboard/.env.local`, stops and reruns `npm start` | The login page appears. | — |
| 9 | The login page | Types the password `init` printed in step 2 | Lands on Overview with the Simple menu. Banner: bridge offline. | — |
| 10 | The banner's own command | `patchwork start --port 3101` | Starts a bridge on a different port, and warns about it. See below. | — |
| 11 | — | Reloads the dashboard | "Connected". The onboarding list reads "2 of 4 done". See the note on steps 10 and 11. | — |

Command time, steps 1 to 6: **76 seconds**. Typing, reading and the time spent
stuck at step 7 are a person's, and were not measured here.

## What happened at each point of friction

### Step 7 — the README path ends at an error (observed)

```
GET /            307 → /dashboard
GET /dashboard   503   text/plain

Dashboard auth not configured. Set DASHBOARD_PASSWORD and DASHBOARD_SESSION_SECRET (and remove DASHBOARD_ALLOW_UNAUTHENTICATED).
```

Reproduce, and save the screenshot: `CHECK_EVIDENCE_DIR=<dir> node findings/readme-path-ends-in-503.cjs <instance>`.

The two values the page asks for already exist. Step 2 printed
`✓ ~/.patchwork/.env created with dashboard credentials` and wrote both of
them there. Nothing connects the two: the README's dashboard snippet does not
mention them, `init`'s closing text does not, and the error does not say where
the values are or how to pass them. It also asks the reader to remove a setting
they never made.

**Read:** `init` does hand the credentials over when it finds a dashboard
directory beside the installed package (`src/commands/patchworkInit.ts:126`).
A package installed from the registry has no such directory, so on the path the
README describes the handover never happens. The same holds on `main`.

Against the line written beforehand, this is a fail for Reader T: a needed step
is not written down.

### Step 6 — the documented start command prints its own warning (observed)

`npm start` is what the README says to run, and the first thing it prints is
that this command "does not work" with the project's configuration. It then
works. A reader who has just hit step 7 has good reason to blame this warning
and follow it somewhere unhelpful (inferred).

### Step 4 — two critical advisories on first install (observed)

`npm install` in the dashboard ends with five advisories, two of them critical.
The journey does not stop here. The project's own audit run (see the report)
found all five in development tooling, none in what the dashboard serves, each
with a fix available. How a newcomer reads the line is not known (inferred: some
will take it as a statement about the product).

### Step 9 — the login page does not say where the password is (observed)

The page reads "Enter the dashboard password to continue." The password was
printed once, in step 2, several commands and a long build ago, and is kept in
`~/.patchwork/.env`. The page mentions neither.

### Step 9 — "You're clear" while nothing can be known (observed)

With no bridge running the Overview shows, together: a banner saying the bridge
is offline; a green strip reading `✓ You're clear — check back tomorrow.`;
`approvals: 0`, `halts: 0`, `runs 24h: 0 ok · 0 err` and `kill switch: released`.
None of those four can be known without a bridge. The onboarding list is drawn
for an instant and then removed (the source says deliberately, to avoid showing
"0 of 4" offline).

Reproduce, and save the screenshots: `CHECK_EVIDENCE_DIR=<dir> node findings/offline-overview-says-clear.cjs <instance> <dashboard-url>`.

### Step 10 — the banner's command does not do what the banner says (observed)

**How steps 10 and 11 were observed.** `patchwork start` needs a model
command-line tool and starts it. The first run typed the banner's command once
with such a tool on the path; the output quoted below is that terminal output.
The command keeps running, and the run was stopped by the audit's own time
limit, so this output is not in the kept transcript. The tool was then taken
off the audit path, and the "Connected" screen of step 11 was seen after
starting the bridge alone, with the arguments `patchwork start` passes to it.
The independent second run typed the banner's command with a stand-in tool
present and saw the same port mismatch, the same warning, and "Connected"
straight afterwards. `findings/start-port-flag-ignored.cjs` repeats the port
part on both pairings.

The offline banner offers `patchwork start --port 3101`. Run exactly as shown:

```
[bridge] Ready on port 40027
[bridge] WARN [patchwork] OAuth callbacks advertise http://localhost:3101/connections/<name>/callback,
         but this bridge is listening on port 40027. Every OAuth redirect will land on port 3101 and fail.
           … pin the bridge instead:
             patchwork start --port 3101
[dashboard] node_modules not found — installing...
[dashboard] npm install failed — pass --no-dashboard to skip
```

The bridge did not take port 3101, and its warning recommends the command that
was just run. The dashboard still connects, because it finds the bridge through
a lock file and not through the port. What breaks is later: connecting any
service that signs in through a browser redirect.

Reproduce: `node findings/start-port-flag-ignored.cjs published` (or `main`).

**Read:** `patchwork start` passes its arguments to `scripts/start-all.mjs`,
which reads `--bridge-port` (`scripts/start-all.mjs:46`). `--port` is not a flag
it knows, and an unknown flag is ignored without a word. The banner
(`dashboard/src/components/BridgeOfflineBanner.tsx:130`) and the bridge's own
warning (`src/connectors/connectorRedirectUri.ts:135`) both print `--port`.
Published and `main` are the same here.

The product describes this command in two ways (observed, both pairings).
`patchwork --help` lists `start [--port N] [--workspace <dir>]  Start a single
bridge (no tmux)`. `patchwork start --help` says "Launch the full Patchwork
stack. Starts bridge + Claude + dashboard" and lists no `--port`. It then says
"For advanced flags see: patchwork start-all --help", and that command prints no
help: it starts a second stack (observed by the second run;
`findings/j1r-start-all-help-starts-stack.cjs`).

`patchwork start` also needs a model command-line tool on the path. Without
one it exits at once with a clear message and a link. With one it starts that
tool and a remote-control session alongside the bridge; neither could be
observed faithfully on the audit machine, and they are not assessed.

### Step 11 — "Connect a service" is ticked on an install with none (observed)

The onboarding list shows step 4, *Connect a service*, struck through as done.
The bridge reported 47 services, all 47 `disconnected`.

Reproduce: `node findings/checklist-connect-service-ticked.cjs <instance> <dashboard-url>`.

**Read:** the step is done when the list of services has any entry
(`dashboard/src/components/FirstRunChecklist.tsx:136`), and the bridge always
lists every service it knows.

### Smaller things seen on the way (observed)

- Three names for one program in the first two commands: the README and `init`
  say `patchwork-os`, `init`'s first "Next" step says `patchwork`, and
  `patchwork --version` prints `claude-ide-bridge 1.2.7`.
- The top bar reads "Connected · this Mac" on Linux.
- The login page logs a failed request (401) before anyone has signed in.
- With the bridge built from `main`, `init` prints `✓ governed profile ON` and,
  two lines later, `` `patchwork doctor` will report NOT GOVERNED until this is
  fixed ``, with a fix that means editing `config.json`.
- The README says the first recipe, `daily-status`, needs "no accounts, no
  network". It contains a step that calls the model command-line tool. With no
  such tool the run ends in under a second, the terminal still prints
  `✓ enqueued`, and no file appears.

## Verdict against the lines written beforehand

| Reader | Result | Where |
|---|---|---|
| **T** — technical, new to the product | **Fails** as written: a needed step is not written down (observed). Two reviewers got past it by working out the missing step for themselves; whether newcomers do is not known (inferred; prediction P1 in the test plan). | Step 7 |
| **N** — non-technical | **Fails** at step 1 (inferred from the path, not walked by a person). Every step is a terminal command (observed), and the README says so (read): "It expects a terminal, a Node install, and comfort editing YAML." | Step 1 |

## Baseline, for measuring a later change against

Two runs. The first was on a quiet machine. The second, by an independent
reviewer who had not seen this log, shared the machine with other work.

| Measure | First run | Second run |
|---|---|---|
| Actions from first command to a connected dashboard | 11 (10 written down somewhere, 1 not) | 13 as walked; 8 once the missing step is known |
| Command time | 76 s | about 100 s |
| Points where the next step had to be worked out | 3 (steps 7, 9, 10) | 3 |
| Errors and warnings a reader has to interpret | 5 (advisories, start warning, 503, ignored flag, redirect warning) | 3 errors and 9 kinds of warning, counting build noise |
| Things the reader had to know already | global npm installs, `git clone`, environment files, what a "bridge" is, ports | the same, plus: how to load a `KEY=VALUE` file into a shell, and that a server must be restarted to see it |

A person's minutes are not in this table. Machine time is; reading, typing and
being stuck can only be measured with people.

## Conditions of the audit machine, not raised as findings

- The framework's build telemetry host was refused by the audit proxy.
- The model command-line tool was a stand-in that answers with fixed text
  (`harness/standin-claude.cjs`), so nothing here says how a real model behaves.
- Everything ran as one user in a throwaway home with the npm global prefix
  inside it.

Raw transcript and screenshots: kept outside the repository, which ignores
screenshot files by rule. Every quoted line above is copied from the
transcript, and each finding's check under `findings/` retakes its screenshot.
