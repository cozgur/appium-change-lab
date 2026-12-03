# appium-change-lab: brief v2 (amended 2026-12-03)

`docs/facts.md` is the source of truth. Where this brief disagrees with it, facts.md wins.

## Goal
A TypeScript CLI that explains why a mobile test broke. It runs the same
scenario across a 2×2 matrix of app build (old/new) × automation stack (A/B).
It records the WebDriver traffic of every run and reports the first point where
the runs diverge, together with a rule-based verdict.

## Principles
1. The matrix axis is "automation stack", not "Appium 3 vs Appium 4".
   A stack is a pinned set of Appium server, driver, plugins, client, Node, and
   emulator image, installed in its own APPIUM_HOME. Appium 4 drivers are a
   separate release line, so server and driver usually change together. The
   report must list every variable that differs between A and B.
2. The core is a recording WebDriver proxy between client and server, not the
   HTML report. Build it first. It must be client-agnostic.
3. Verdicts come from a fixed decision table over repeated runs. AI is never
   used to decide a verdict. AI narration is optional and comes last.
4. Out of scope for v1: MCP integration, iOS, real devices, cloud providers.

## Appium 4 facts
See `docs/facts.md`, where every fact has a source link. Summary of the corrected facts:
- Appium 4 is stable; 4.0.2 was released on 27 Nov 2026.
- It is a modernization release: Node 22.22.2+ / 24.15.0+ / 26+, ESM-only.
- Standard commands and BiDi have behavior changes. They include Set Timeouts
  validation, POST body shape, the `Origin` header, the timeout status code,
  and BiDi subscriptions.
- Session creation: `firstMatch: []` is now rejected. `noReset` + `fullReset`
  was already rejected; only the error changed, to `500` / `session not created`.
- Removed: geolocation, IME and session-info endpoints (use `mobile:`
  extensions), `appium:eventTimings`, `--allow-cors`, `--nodeconfig`.
- Timeout errors return HTTP 500 instead of 408. Set Timeouts rejects
  strings and fractional values.
- `--app-url-rules` sets allow/deny lists for `appium:app` URLs.
- Universal XML is a plugin (`@appium/universal-xml-plugin`). Its execute methods
  toggle translation. It is not a core feature.
- Set Timeouts accepts a new `command` parameter, mapped to
  `appium:newCommandTimeout`. The `type`/`ms` mid-session form is deprecated.
  Separately, the idle timer starts only after session setup completes and stays
  suspended during HTTP/BiDi plugin chains and proxied BiDi commands.

## Stacks (decided)
- A: Appium 3.9.1 (latest 3.x) + uiautomator2 8.7.3.
- B: Appium 4.0.2 + uiautomator2 10.4.2.
- Node 24.22.2 for both, pinned in `.nvmrc` and in CI.
- No plugins in CP0.
- Stack B crosses two uiautomator2 majors (9.0.0, 10.0.0) and two
  appium-android-driver majors. Their breaking changes are listed in facts.md
  as co-varying changes.

## Architecture
- `stacks/`: one lockfile and APPIUM_HOME per stack. `stack.json` records all
  resolved versions.
- `proxy/`: for each command, records method, path, request body, status,
  response body and timing. On failure it captures a screenshot, the page source
  and the server log.
- `normalize/`: replaces session ids, element ids (by first-seen order),
  ports, timestamps and durations so that two traces are comparable.
- `diff/`: aligns two traces and returns the first divergent step (the request
  differs, or the status, error code or response shape differs). It refuses to
  compare traces with different environment fingerprints.
- `verdict/`: the decision table below.
- `report/`: one static HTML file per comparison.
- `scenarios/`: WebdriverIO. Send raw WebDriver requests where the client no
  longer exposes a legacy command.
- `demos/`: stack-B-only features, kept outside the 2×2 matrix and outside
  ground truth: `--app-url-rules`, the Set Timeouts `command` parameter, and
  the Universal XML toggle.

## Verdict table
Each cell runs 5 times. A stable pass is 5/5, a stable fail is 0/5, and anything else is unstable.

| old+A | old+B | new+A | new+B | Verdict |
|---|---|---|---|---|
| pass | pass | fail | fail | app regression |
| pass | fail | pass | fail | stack regression |
| pass | pass | pass | fail | interaction |
| pass | pass | pass | pass, and A/B normalized traces diverge | no regression, **behaviour change** reported |
| pass | pass | pass | pass | no regression |
| fail | any | any | any | invalid baseline |
| any unstable cell | | | | flaky, report the failure rate |
| anything else | | | | inconclusive |

The new finding type is **behaviour change**: every cell passes its assertions, but the
normalized traces of stack A and stack B differ.

## Demo app and ground truth
- A small Android app with a `baseline` build and `fault-<name>` builds. Each
  fault build has one seeded fault: changed accessibility id, removed element,
  slow load, changed text, or crash on tap.
- Five scenarios. At least three must reach a mid-scenario step that differs
  between stacks.
- Candidates for stack-divergence scenarios (CP3; do not build earlier):
  - Set Timeouts with a string or fractional value
  - a POST with a non-object JSON body
  - a request carrying an `Origin` header
  - a removed endpoint
  - the 408 → 500 timeout status
- `noReset` + `fullReset`: both stacks reject it. Model it as a scenario that
  asserts the rejection, so it passes on both, and let the diff surface the
  changed error (a behaviour change).
- `ground-truth.json`: at least 10 cases of (scenario, new build, expected
  verdict). CI publishes expected vs actual as an accuracy table in the README.

## Environment
- CI (GitHub Actions, x86_64) is the canonical environment. Ground truth and
  the accuracy table come from CI only.
- The local AVD `acl_api34` (API 34, google_apis, arm64-v8a) is for local
  development. It matches CI in API level and image flavour.
- Every trace stores an environment fingerprint: ABI, system image and API level.

## Checkpoints (each ends with a gate check, a review and a signed tag)
- CP0: facts verified; two pinned stacks; the emulator boots in GitHub Actions;
  one scenario passes on both stacks. Gate: CI green, docs/facts.md complete.
- CP1: proxy and normalization. Gate: two runs of the same cell produce
  identical normalized traces.
- CP2: diff and verdict. Gate: unit tests cover every row of the verdict table.
- CP3: demo app, five scenarios and ground truth. Gate: accuracy table in CI.
- CP4: HTML report; then optional AI narration that only cites recorded
  evidence.

## Working rules
- All code, comments, identifiers and docs are in English.
- Personal repo: use the personal git identity and signing key (configured
  repo-locally), never the work identity, and never change the global config.
- No scope beyond the current checkpoint. Ask before adding a dependency that
  this brief does not imply.
