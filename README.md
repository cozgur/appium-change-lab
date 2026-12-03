# appium-change-lab

Explains why a mobile test broke. It runs the same scenario across a 2×2 matrix of
app build (old/new) × automation stack (A/B) and reports where the runs diverge.

Status: **CP0** (pinned stacks, emulator in CI, one smoke scenario). See
[docs/brief.md](docs/brief.md) for the plan and [docs/facts.md](docs/facts.md) for the
verified Appium 4 facts, which are the source of truth.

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
