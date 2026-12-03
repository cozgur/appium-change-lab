# appium-change-lab

[![ci](https://github.com/cozgur/appium-change-lab/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cozgur/appium-change-lab/actions/workflows/ci.yml)

Explains why a mobile test broke. It runs the same scenario across a 2×2 matrix of
app build (old/new) × automation stack (A/B) and reports where the runs diverge.

See [docs/brief.md](docs/brief.md) for the plan and [docs/facts.md](docs/facts.md) for the
verified Appium 4 facts, which are the source of truth.

## Status

**What exists now:**

- CP0: two pinned automation stacks (Appium 3 and Appium 4 lines), each with its own APPIUM_HOME, lockfile and recorded `stack.json`; an Android emulator job in CI (API 34, x86_64); one smoke scenario (`settings-smoke`) that passes on both stacks.
- CP1: a client-agnostic recording WebDriver proxy that writes one JSONL line per exchange, and trace normalization ([docs/normalization.md](docs/normalization.md)). Before every run, device state is reset outside the trace. On failure, a screenshot, the page source and the server log are captured.

- CP2: trace diff (first request or response divergence, with a cross-stack ignore-rules file in `config/`), the verdict table from [docs/brief.md](docs/brief.md) including "no regression, behaviour change", and a 2×2 matrix runner (4 cells × 5 runs) that writes `verdict.json`.

**Planned (not built yet):**

| Checkpoint | Scope |
|---|---|
| CP3 | Demo app with seeded faults, five scenarios, ground truth and an accuracy table |
| CP4 | Static HTML report; optional AI narration that cites recorded evidence |

There is no demo app and no HTML report yet. CP2 runs use the system Settings app as both the "old" and the "new" build.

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
node src/cli.ts run --scenario settings-smoke --stack all --repeat 2   # through the recording proxy
node src/cli.ts run --scenario settings-smoke --stack all --no-proxy   # direct, no trace
node src/cli.ts check-determinism --dir runs/<timestamp>
node src/cli.ts matrix --scenario firstmatch-empty --repeat 5      # 4 cells x 5 runs -> verdict.json
```

Results go to `runs/<timestamp>/<scenario>/<stack>/<mode>-<n>/`: `result.json` (assertions,
stack versions, environment fingerprint, helper app versions), `server.log`, and for proxied runs
`trace.jsonl` (raw) and `trace.normalized.jsonl`. Failed runs also get `screenshot.png` and `source.xml`.
