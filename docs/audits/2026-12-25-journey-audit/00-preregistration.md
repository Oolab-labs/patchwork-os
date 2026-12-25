# Journey audit — what counts as passing, written before looking

Written 2026-12-25T04:18Z against `main` at `80f9ac6`, **before** anything was
installed or run. This file is committed on its own, ahead of every observation,
and is not edited afterwards. Its place in the history is the evidence that the
pass/fail lines were not fitted to what was found.

## Scope

Four journeys, walked on a running install. Not a review of every page. No
product code is changed in this pass.

## Kinds of statement

Every statement in the report carries one of three labels:

- **observed** — seen in the running product (a screenshot, a trace, a command's
  output).
- **read** — read in the source or the documentation, not seen running.
- **inferred** — a prediction about a person, drawn from the two above. A
  walkthrough by a reviewer predicts where people will struggle. It cannot
  confirm it.

Existing documents (the project instructions, the README, earlier audits and
plans) are treated as claims to test. They are not cited as evidence.

## Two readers

The repository describes its new user in two ways. Both are walked.

- **Reader T** — the README's reader: a developer or technical operator who is
  comfortable with a terminal, a Node install and YAML, and has never used
  this product.
- **Reader N** — the reader the Simple menu's own source comment names:
  non-technical. Uses a browser and a phone. Does not open a terminal and does
  not edit YAML. Someone else may have installed the product for them.

For journey 1, Reader N is assessed alone. For journeys 2 and 3, Reader N is
assessed with the dashboard already open, as if someone else had installed it.

## The four journeys

### 1. Install, to the dashboard open in a browser

Start: a machine with Node and git and no trace of the product. The README is
open.

**Pass:** following only the README's install instructions and whatever the
product itself prints, the person reaches a dashboard page that shows the state
of their own install, without reading source code or a document the step they
are on did not link.

**Fail:** a step errors with no stated remedy; or a needed step is not written
down; or the dashboard opens but cannot show their install and neither the page
nor the README says what to do next.

### 2. Run a first recipe that needs no connectors, and see its result

Start: journey 1 has passed. A fresh browser profile, so the dashboard chooses
its own default mode.

**Pass:** from the page the dashboard lands on, the person finds a recipe that
needs no account, runs it from the dashboard, is told that it finished, and
opens what it produced, using only what is on screen.

**Fail:** there is no on-screen route from the landing page to running such a
recipe; or the run starts and the screen does not say whether it finished or
where the result is; or a terminal is needed. For Reader T a terminal step is
acceptable only if the screen states the exact command. For Reader N any
terminal step is a fail.

### 3. An action waits for approval: find it, understand it, decide

Start: one approval request is waiting. The newcomer is on the landing page.
The operator is somewhere else in the dashboard.

**Pass**, at phone size and at desktop size, from the screen alone:

- (a) the person notices that something is waiting, on the first screen they
  see;
- (b) they reach the request in two clicks or taps at most;
- (c) they can say what will happen if they approve: which action, on what
  target, and whether it can be undone;
- (d) they approve or reject it;
- (e) they are shown what then happened to the action.

For the operator in the Advanced menu, two more:

- (f) the whole journey can be done with the keyboard alone;
- (g) afterwards they can find the record of who decided, and when.

**Fail:** any of these cannot be done from the screen alone.

### 4. A run failed overnight: find out which, and why

Start: among several scheduled runs that succeeded, one failed. The operator
opens the dashboard fresh.

**Pass:** from the landing page the operator can

- (a) tell that something failed without opening a list and scanning it;
- (b) identify which recipe and which run;
- (c) read the cause: the step that failed and its error message;
- (d) see what to do next;
- (e) and the dashboard's count of failures agrees with the command line's.

**Fail:** the failure is not signalled on landing; or the cause can only be
found in a terminal or a log file.

## Assignments

| Journey | Reader | Menu | Sizes |
|---|---|---|---|
| 1 | T, then N | — | — |
| 2 | T and N | Simple (the default a fresh browser gets) | 390×844 and 1440×900 |
| 3 | T and N | Simple | 390×844 and 1440×900 |
| 3 | daily operator | Advanced | 1440×900, plus keyboard only |
| 4 | daily operator | Advanced | 1440×900 |

## Conditions that are not the product's fault

The audit machine reaches the network through a filtering proxy, and each
install runs under a throwaway home directory with a cleaned environment. A
request refused by that proxy, or a model sign-in that is missing because of
the throwaway home, is a condition of the audit machine. It is recorded and
never raised as a finding.

## What a finding must have

The journey and step; what happened; a screenshot or trace; whether it is
present with the published package, with a bridge built from `main`, or both; a
script that reproduces it; one proposed change. A finding is reported only after
a second reviewer, given the evidence without the conclusion, has tried to
refute it. At most ten are reported, ranked by whether each stops a journey,
slows it, or only looks wrong.
