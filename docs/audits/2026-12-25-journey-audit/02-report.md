# Journey audit of Patchwork OS — report

2026-12-25, `main` at `80f9ac6`, published package 1.2.7. Four journeys walked
on running installs against pass/fail lines committed beforehand
([00-preregistration.md](00-preregistration.md)). No product code was changed.

**In one paragraph.** The engine is sound: 13,005 of 13,017 unit tests pass (11
skipped, one fails only because the audit ran as root), and the last 30 CI runs
on `main` are green. The trouble is at the edges a person touches. Following
the README ends at an error page. The dashboard lets someone approve a
permanent deletion without naming the file, says "Approved" whether or not
anything happened, and cannot say who approved it. "Simple mode" is a shorter
side menu, not a simpler product, and it switches itself off. No automated
check builds the dashboard or opens it in a browser, which is why none of this
turns a build red.

Statements are **observed** on a running install unless marked *read* (source
or documents) or *inferred* (a prediction about a person). No person was
watched; the [test plan](03-test-plan.md) is how to find out.

## Who can finish today

"Reader T" is the README's reader, at home in a terminal. "Reader N" is the
non-technical reader Simple mode's source comment describes. Verdicts on
readers are inferred from what the screens showed.

| Journey | Reader T / operator | Reader N |
|---|---|---|
| 1. Install to an open dashboard | **Fails as written**; recoverable | **Fails**: every step is a terminal command |
| 2. Run a first recipe, see its result | Passes | Passes with the right card; the first card is a dead end |
| 3. Decide a waiting request | **Fails**: who decided is not shown (g) | **Fails**: not told what happened (e) |
| 4. Find a run that failed overnight | Passes | Not assigned |

So the product today serves the README's reader. If Simple mode is meant for
someone else, that person needs an install done for them and findings 2, 4, 7
and 10 fixed first.

## Baseline

Shortest on-screen route. Machine seconds only: a person's minutes can only
come from the test sessions.

| Journey | Actions | Machine wait | Errors met | Terms they had to know |
|---|---|---|---|---|
| 1 | 11 (first run), 13 (second) | 76 s, about 100 s | 5 to interpret | npm global install, git clone, environment files, bridge, port |
| 2 | 4 | 4 s, of which 2.5 s is the stand-in model | 0 | recipe, YAML, trigger, cron, connector, inbox (19 in all) |
| 3, Simple menu | 4 by the route that names the file; 1 on Butler, which does not | about 1 s | 0 | deleteFile, blast radius, "Full params", irreversible |
| 3, operator | 4 by mouse; 11 to 56 key presses | 20 to 30 s before the badge appears | 0 | the same |
| 4 | 2 | 1.2 s | 0 | halted, "tool threw", cron, Doctor |

## Ten findings

Ranked by effect on a journey: stops it, slows it, or only looks wrong. All ten
are present with **both** the published bridge and one built from `main`; the
two pairings share one dashboard build, as a newcomer's would. Each survived a
second reviewer who read the evidence before seeing the claim and then tried to
refute it. Checks are in `findings/`; each exits 1 while the problem is present.

### 1. On a phone, the correct password returns to an empty sign-in form — *stops*
- **Where:** journeys 2 and 3 at phone size, through the network address `npm start` prints.
- **What happened:** the password is accepted, the browser discards the session cookie, and the form comes back with no message. A wrong password does get a message. On `localhost` it works.
- **Cause (read):** the cookie is always marked `Secure` in production (`dashboard/src/lib/session.ts:64`) and that address is plain http.
- **Change:** when the page is opened over plain http on a non-local address, say on the sign-in page that it needs HTTPS and link to the guide.
- **Check:** `phone-network-address-cannot-sign-in.cjs`

### 2. A permanent deletion can be approved without seeing what will be deleted — *slows; highest consequence*
- **Where:** journey 3, step (c). Four places take the decision, with four levels of care.
- **What happened:** an agent asked to delete `notes/old-draft.md` for good.

| Place | Names the file | Says it cannot be undone | Between press and deletion |
|---|---|---|---|
| Butler (where later visits in Simple land) | no: "deleteFile" | no | nothing |
| Overview (where a first visit lands) | no | yes | a confirmation, also without the file |
| The request's own page | in raw parameters | no | nothing |
| Approvals queue | yes | yes | a lock, then a confirmation |

- **Cause (read):** `butler/page.tsx:458-482, 752`; `page.tsx:531-532, 1163`; `approvals/[callId]/page.tsx:170`.
- **Change:** one shared decision component, the queue's, used in all four places.
- **Checks:** `j3s-butler-one-word-one-tap.cjs`, `j3s-overview-approve-without-target.cjs`, `j3a-request-page-one-click-approve.cjs`

### 3. The README's dashboard instructions end at an error page — *slows; fails journey 1 as written*
- **Where:** journey 1, step 7.
- **What happened:** `http://localhost:3200` shows one line of plain text, HTTP 503: "Dashboard auth not configured. Set DASHBOARD_PASSWORD and DASHBOARD_SESSION_SECRET…". `init` had already saved both in `~/.patchwork/.env`. Nothing says to load that file. Loading it works.
- **Cause (read):** `dashboard/package.json` starts plain `next start`; only `scripts/start-all.mjs` loads the file.
- **Change:** have the dashboard's start script load `~/.patchwork/.env` when the two values are not set.
- **Check:** `r2-readme-path-corrected.cjs`

### 4. A request whose agent has gone still looks live, and approving it says "Approved" when nothing ran — *slows*
- **Where:** journey 3, step (e).
- **What happened:** more than two minutes after the agent disconnected, the card still showed hours remaining. Approving asked "This cannot be undone", then said "Approved" and "All caught up!". The file was still there. *Read:* the shipped Claude Code hook leaves such a card after about five minutes.
- **Cause (read):** the wait for a decision is given no cancel signal (`src/bridge.ts:488-552`, `src/transport.ts:1623`); the queue can already cancel on one (`src/approvalQueue.ts:583-594`).
- **Change:** pass the call's cancel signal to the approval wait, so the card is withdrawn.
- **Check:** `r2-abandoned-request-corrected.cjs`

### 5. Afterwards, the request's page does not say who decided or which file — *slows; fails (g)*
- **Where:** journey 3, step (g).
- **What happened:** the page shows "allow" and when. The file name is gone, and it adds "this tool is tier unknown — would normally pass through", which is wrong. With a named member signed in, the ledger recorded the name and the page received it, but does not print it. The name can be found only on Traces, by opening the row and then a collapsed line of raw data.
- **Cause (read):** `approvals/[callId]/page.tsx:195-207, 414-430`.
- **Change:** build the decided page from the saved request and decision, with a "Decided by" line that reads "not recorded" when there is no name.
- **Checks:** `r2-approver-shown-nowhere-corrected.cjs`, `approver-recorded-but-shown-nowhere.cjs` (both need a member login, which `run-ten.sh` sets up), `j3a-decision-record-no-who-no-target.cjs`

### 6. On a phone, the request card runs off the screen — *slows*
- **Where:** journey 3 on the Approvals page at 390 px.
- **What happened:** the card is about 620 px wide and cannot be scrolled sideways. The page opens part-way down it, on a title printed one letter per line. The time left is off screen. With a longer path, the line that names the file is cut too.
- **Cause (read):** `dashboard/src/app/globals.css:6028-6033, 6084`.
- **Change:** let the card's header wrap, with the title on its own line.
- **Check:** `r2-phone-card-corrected.cjs`

### 7. The first Run button on the page says "Done" and leaves nothing to open — *slows*
- **Where:** journey 2. "Get started" says "Hit Run on any recipe".
- **What happened:** the first card, Ambient Journal (the only Run on a phone's first screen), is meant to run on a git commit. Pressed by hand it says "Done", writes an empty line to a journal file no result screen names, and the Inbox says "Run your first recipe to see an output." The next card works.
- **Cause (read):** `FirstRunChecklist.tsx:126`; cards are in name order.
- **Change:** have "Get started" name one recipe that delivers a note, Daily Status, and link straight to it.
- **Check:** `run-on-event-recipe-reports-done.cjs` (exits 0 once Run is no longer offered on event cards; for the change above, check that the list names a recipe)

### 8. The landing page says "You're clear — check back tomorrow" when it is not — *slows*
- **Where:** journey 4, landing; also journey 1 with no bridge.
- **What happened:** the green line sits directly above "HALTED Report Check" and beside "1 err". It also shows under "Bridge offline", when the page cannot know.
- **Cause (read):** `dashboard/src/app/page.tsx:424-441`.
- **Change:** show the line only when the bridge has answered and the attention list is empty.
- **Check:** `r2-all-clear-corrected.cjs`

### 9. A recipe's own page cannot run it, and its side links are dead — *slows*
- **Where:** journeys 2 and 4 ("Doctor" opens this page).
- **What happened:** there is no Run button, though the page says "Use Run now in the rail to start one." Nine links on Daily Status's page open "Not found".
- **Cause (read):** `recipes/[...name]/layout.tsx:89-108, 130, 233-239` (controls read data set further down the page; links lack the `/dashboard` prefix).
- **Change:** move that data up to the layout and use the framework's link component in the rail.
- **Checks:** `recipe-page-has-no-run-control.cjs`, `r2-recipe-page-links-corrected.cjs`

### 10. Simple mode is a shorter side menu, and it turns itself off — *slows*
- **Where:** every journey a newcomer walks.
- **What happened:** the nine Simple pages are identical in both modes. Opening Activity, or pressing the colour-theme control, makes the next page load show the 20-item Advanced menu with no message. On a phone the bottom bar and its "More" sheet always offer all 20 pages, under different names, and the switch is hidden.
- **Cause (read):** `useNavMode.ts:45-53, 96-103` (the default is never stored, so any other saved preference reads as "returning user"); `MobileBottomNav.tsx:41-58`.
- **Change:** store the mode the first time it is worked out, and build the phone menu from the same list.
- **Checks:** `sp-default-simple-is-lost.cjs`, `sp-phone-menu-is-the-advanced-one.cjs`

## Is Simple mode simpler?

No. It changes the side menu, three labels and where some visits land.

- Five of the nine Simple pages link straight to pages the menu leaves out: 20 links on desktop.
- "Automations" opens "Recipes", "Browse & install" opens "Marketplace", and "Jump to anything" finds neither menu name.
- Signing in lands on Overview; a later visit lands on Butler, which has no link to "Get started".
- Overview's first screen has 22 terms a non-technical reader could not be expected to know (*inferred* list).
- There is no breadcrumb in the top bar. The long menu is painted first, for up to 0.13 s.

Butler is the one page that is truly simpler, and the most honest when the
bridge is down ("I could not find out whether anything is waiting for you").
It is the right place to build from, once finding 2 is fixed.

## The Advanced view as an instrument

It answers the main question well: a failed run is visible on landing, and the
step and error are two clicks away.

| Question | From the dashboard alone | Agrees with the command line? |
|---|---|---|
| Why did this run halt? | 1 to 2 clicks, about 1 s | Yes. The on-page assistant denies there was a halt |
| Who approved this? | Not answered in ordinary words | The command line does not say either |
| Is the bridge healthy? | On landing | Yes, but `doctor`'s "NOT GOVERNED" and build freshness appear nowhere |
| What changed since yesterday? | 2 steps, as a list of runs | Yes with `patchwork halts`; no page compares two days |

Of 44 numbers on the Overview and sidebar, 33 agree across screen, bridge and
command line, 6 disagree and 5 have nothing to compare. More disagree in
ordinary conditions; the two that matter are first in the next list.

## Confirmed, below the cut of ten

Each also survived the second reviewer on both pairings.

- **Kill switch shown as "released" while engaged**, about 5 s in every 30, and throughout while the bridge is down. No journey depends on it, so the ranking rule leaves it here. **I would fix it alongside the ten**: it is the emergency control. `numbers-kill-switch-shown-released-while-engaged.cjs`
- **"Coming up" times are wrong unless the browser is on the schedule's time zone** (UTC by default). `numbers-coming-up-times-wrong-outside-utc.cjs`
- **On Overview, Enter on any focused link or button also jumps to a filtered Runs page.** `j3a-overview-enter-hijack.cjs`
- **The dashboard says the zero-connector recipe needs Google Calendar**, because its description contains the word "calendar". `recipe-says-it-needs-google-calendar.cjs`
- **Butler, left open, keeps saying nothing is waiting**; elsewhere the badge is up to 30 s late. `j3s-butler-says-nothing-waiting.cjs`
- **The landing page gives no reason for a halt**, and keeps saying HALTED after a successful rerun. `j4-landing-cannot-say-why.cjs`, `j4-halted-after-successful-rerun.cjs`
- **"Open in recipe YAML" cannot find the failed step.** `j4-step-name-not-in-yaml.cjs`
- **`patchwork start --port` is ignored**, though the banner and the bridge both recommend it; `patchwork start-all --help` starts a stack. `start-port-flag-ignored.cjs`, `j1r-start-all-help-starts-stack.cjs`
- **Six dashboard tabs in one browser freeze it** until one is closed. `st-six-tabs-and-nothing-loads.cjs`
- **`npm start` prints a warning whose advice leads to a broken sign-in page.** `j1r-npm-start-warning-dead-end.cjs`
- **A fresh governed install is reported NOT GOVERNED**, and the published package says nothing about how to fix it. `gates-fresh-init-not-governed-after-advice.cjs`
- **Looks wrong only:** agent steps counted as successful runs; a mocked replay counted as a failed run; an agent's opening lines dropped from the delivered note; "New recipe" squeezed to nothing in the Advanced menu.

**Seen by one reviewer only, not put through refutation:** most of the
accessibility, page-state and project-check candidates. Their checks are kept
under `a11y-`, `st-`, `gates-` and `numbers-`.

## Examined and not raised

- **Screens in five states** (11 screens, two sizes; "bridge error" simulated in the browser). Butler, Inbox and the automations list say honestly when they cannot load. Overview, the queue ("0 waiting") and a recipe's page ("Recipe not found") do not. Kept as `st-` checks because they need a fault to appear.
- **Accessibility** (88 axe scans, WCAG 2.2 AA). The scanner could not judge contrast over the decorated background, so it was measured from pixels: the "treated as irreversible" badge is 3.99:1 where 4.5:1 is required. Every keyboard stop tested has a name and a visible focus mark, though three sit under the top bar. No screen reader was run. Lighthouse accessibility: 95 to 98.
- **Speed.** Lighthouse performance on desktop: 98 to 100, except Overview at 82, whose layout jumps while loading. Not a journey problem on a local install.
- **Critical advisories on `npm install`** in the dashboard. All five clear with a non-breaking update; none that is critical or high ships to users.
- **The first-run list ticks "Connect a service"** when none is connected. True and quick to fix, but stops nobody.
- **Approving soon after an agent drops still deletes the file.** That is the two-minute reconnect allowance, not a separate fault.
- **Creating a file is not held for approval.** By design: below the default threshold.
- **A 0.2 to 1 s flash of "Bridge offline"** on first paint. Too brief to act on.

## The June audit

Of its 106 high-priority items, 47 sit on these journeys. On the running
dashboard **31 are still present**, 9 are fixed and 7 no longer apply. None of
the 31 stops or slows a journey on a healthy install. That list was made by
reading source; the ten above came from using the product.

## The project's own checks

| Check | Result |
|---|---|
| Build, type checks, lint, repository audits, smoke suite | Pass |
| Unit tests | 13,005 pass, 11 skipped, 1 fails only when run as root |
| Coverage | 80% lines, 71% branches, 80% functions; thresholds 71/62/70 |
| Dashboard: type check, lint, tokens, font sizes, vocabulary, 1,514 tests | Pass |
| `doctor acceptance`, `recipe doctor` | 7 of 7; all five starter recipes healthy |
| `doctor` | Exit 0, prints NOT GOVERNED on a fresh install |
| `npm audit` | 2 at the root (low, moderate); 5 in the dashboard (2 critical, development only) |
| CI on `main` | Last 30 runs all succeeded |

**The gap:** nothing in CI builds the dashboard or opens it in a browser. One
job running `findings/run-ten.sh` would cover the ten.

## What to run on your own machine

These print counts only: no names, no file names, no ids.

```bash
python3 docs/audits/2026-12-25-journey-audit/owner/approvals-counts.py   # includes "expired with nobody deciding"
python3 docs/audits/2026-12-25-journey-audit/owner/runs-counts.py        # failures, and how long each stood
```

Nothing in the product records which runs a person opened, so "failed runs
nobody opened" cannot be counted. How long a failure stood before the recipe
next succeeded is the closest measure.

## Limits

- No person was observed. Every statement about what someone would do is a prediction.
- Agent steps were answered by a stand-in that returns fixed text, so nothing here shows how a real model behaves.
- "Phone" means Chromium at 390×844. No Safari and no real device.
- One `patchwork start` early in the first run briefly launched the audit machine's real model tool before it was taken off the path. It exited with an error, having done no work.
- Second reviewers were other instances of the same assistant, not people. Later ones ran on a different model after a usage limit.
- Two method passes were cut short by that limit. Their measurements were complete; the write-up of the page states is mine.

## Reproducing this

`harness/instance.sh up <name> <published|main> <port>` creates an isolated
install (needs `AUDIT_ROOT`, a built dashboard at `$AUDIT_ROOT/dashboard-shared`,
and for `main` a packed tarball). `harness/seed.sh` puts it in a starting state.
`findings/run-ten.sh <name> <dashboard-url>` runs the checks behind the ten.
Screenshots are not committed; the scripts retake them.
