# Trace normalization rules

`src/normalize/normalize.ts` turns a raw trace (`trace.jsonl`) into a normalized trace
(`trace.normalized.jsonl`). The raw trace is never modified.

Scope: a rule may remove only values that legitimately differ between **two runs of
the same cell** (same scenario, stack, build and environment). No rule may hide a
difference between stacks: version strings, capability values, statuses, error
codes and messages, and the command sequence stay as recorded. Rules for ignoring
differences across stacks belong to CP2 (`diff/`).

If two runs of the same cell still differ after normalization, that is reported as
nondeterminism. A rule is never widened to make the runs match.

Each rule has a unit test in `test/normalize.test.ts` named after its id.

| Id | Rule | Reason | Example (raw → normalized) |
|---|---|---|---|
| N1 | The session id returned by New Session (`value.sessionId`, or a legacy top-level `sessionId`) is replaced with `<session>` everywhere: paths, request and response bodies, proxy errors. | The server generates a new UUID per session. | `/session/6106b99c-e10c-48b7-8d3b-6504a9c1ffc2/source` → `/session/<session>/source` |
| N2 | Element references (values of `element-6066-11e4-a52e-4f735466cecf` and legacy `ELEMENT` in any response) are replaced with `<el:N>`, numbered by first appearance in the trace, everywhere they occur. | The driver issues element ids per lookup, so they are not stable across runs. First-seen numbering keeps the identity relations: the same element gets the same N. | `/element/00000000-0000-0011-ffff-ffff0000002a/displayed` → `/element/<el:1>/displayed` |
| N3 | The proxy's `host:port` and the Appium server's `host:port` (from the trace header `endpoints`) are replaced with `<proxy>` and `<server>`. Other hosts and ports, such as the capability `systemPort: 8200`, are kept. | The proxy listens on an ephemeral port, and the server port is a run-time choice. | `ws://127.0.0.1:4723/bidi` → `ws://<server>/bidi` |
| N4 | `startTime` and `durationMs` are dropped from exchanges, and `startTime` from `bidi-opened` markers. Lines are ordered by `seq`. | Wall-clock time and latency vary on every run. Exchanges are written when their response completes, so file order may differ from `seq` order under concurrency. | `{"seq":2,…,"startTime":"2026-12-03T00:36:45.326Z","durationMs":512.3}` → `{"seq":2,…}` |
| N5 | A successful (`200`) `GET /session/:id/screenshot` or `GET /session/:id/element/:id/screenshot` has its string `value` replaced with `<screenshot>`. | Pixel data differs between runs (clock, cursor, animations) and is too large to compare. The screenshot itself is saved as a file when an assertion fails. | `{"value":"iVBORw0KGgo…"}` → `{"value":"<screenshot>"}` |
| N6 | A successful (`200`) `GET /session/:id/source` has its string `value` replaced with `<source>`. | The XML contains clock text, bounds and dynamic content. The source is saved as a file when an assertion fails. | `{"value":"<?xml …><hierarchy …>"}` → `{"value":"<source>"}` |
| N7 | In any JSON response whose `value` is an object with a string `stacktrace`, the stacktrace is replaced with `<stacktrace>`. `error` and `message` are kept. | Stacktraces contain absolute paths, line numbers and internal frames that vary with install location and timing, while `error` and `message` carry the meaning. | `{"value":{"error":"invalid argument","message":"…","stacktrace":"Error: …\n at …"}}` → `{"value":{"error":"invalid argument","message":"…","stacktrace":"<stacktrace>"}}` |

## Known limitation: payload masks and cross-stack differences

N5 and N6 replace whole payloads. In settings-smoke (facts.md M2), the raw page sources of
the two stacks differ only in attributes that also differ between two runs of the same stack
(`window-id`, a storage text), so no cross-stack difference is hidden today. A structural
page-source difference between stacks would, however, be hidden by N6. Detecting that needs
a payload-aware comparison in the diff (CP2), not a narrower mask here.

## Body representation

The normalized trace stores each body as one of:

- `{"json": …}`: the body parsed as JSON. Rules N1–N3 and N5–N7 apply to string values. Key order is preserved as sent.
- `{"text": "…"}`: the body was UTF-8 but not valid JSON (malformed or non-JSON). It is kept verbatim apart from the N1–N3 substring replacements.
- `{"base64": "…"}`: the body was not valid UTF-8. It is kept verbatim.

Error responses on the screenshot and source routes are not masked by N5 or N6.

## Not normalized (intentionally)

- Capability values in requests and responses (e.g. `deviceUDID`, `systemPort`, `platformVersion`).
- Version strings anywhere, including the trace header's `stack` and `environment`.
- HTTP status, `error`, `message`, and the command sequence.
- Recorded request headers (`content-type`, `origin`).
