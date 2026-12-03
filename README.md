# appium-change-lab

[![ci](https://github.com/cozgur/appium-change-lab/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cozgur/appium-change-lab/actions/workflows/ci.yml)

Explains why a mobile test broke. It runs the same scenario across a 2×2 matrix of
app build (old/new) × automation stack (A/B) and reports where the runs diverge.

See [docs/brief.md](docs/brief.md) for the plan and [docs/facts.md](docs/facts.md) for the
verified Appium 4 facts, which are the source of truth.

## Status

**What exists now (CP0):**

- Two pinned automation stacks (Appium 3 and Appium 4 lines), each with its own APPIUM_HOME, lockfile and recorded `stack.json`.
- A CLI that runs one scenario per stack and records assertions, stack versions, the environment fingerprint and the server log.
- One smoke scenario (`settings-smoke`) that passes on both stacks.
- CI: typecheck, unit tests, and an Android emulator job (API 34, x86_64).

**Planned (not built yet):**

| Checkpoint | Scope |
|---|---|
| CP1 | Recording WebDriver proxy and trace normalization |
| CP2 | Trace diff (first divergent step) and rule-based verdicts |
| CP3 | Demo app with seeded faults, five scenarios, ground truth and an accuracy table |
| CP4 | Static HTML report; optional AI narration that cites recorded evidence |

There is no traffic diff, no verdict and no report yet.

## Stacks

| Stack | Appium | uiautomator2 | Node | Client |
|---|---|---|---|---|
| A | 3.9.1 | 8.7.3 | 24.22.2 | webdriverio 10.2.0 |
| B | 4.0.2 | 10.4.2 | 24.22.2 | webdriverio 10.2.0 |

Each stack is an independent APPIUM_HOME with its own lockfile in `stacks/<id>/`. Its
resolved versions are recorded in `stacks/<id>/stack.json`.

## Usage

Requires Node 24.22.2 (`.nvmrc`), `ANDROID_HOME`, and exactly one booted Android device.

```sh
npm ci && npm run stacks:install
npm run typecheck && npm test
node src/cli.ts run --scenario settings-smoke --stack all
```

Results go to `runs/<timestamp>/<scenario>/<stack>/`: `result.json` (assertions,
stack versions, environment fingerprint) and `server.log`.
