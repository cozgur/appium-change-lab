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
| N1 | The session id returned by New Session (`value.sessionId`, or a legacy top-level `sessionId`) is replaced with `<session>`. In paths, only whole path segments are replaced. In bodies, headers and proxy errors, it is replaced only at token boundaries (not adjacent to `[A-Za-z0-9_-]`). | The server generates a new UUID per session. | `/session/6106b99c-e10c-48b7-8d3b-6504a9c1ffc2/source` → `/session/<session>/source` |
| N2 | Element references are the string values under `element-6066-11e4-a52e-4f735466cecf` or the legacy `ELEMENT` key in any response. They are replaced with `<el:N>`, numbered by first appearance. Replacement happens at those key positions in any body, in whole path segments, and, for ids of 8 or more characters, at token boundaries inside other strings. | The driver issues element ids per lookup, so they are not stable across runs. First-seen numbering keeps identity: the same element gets the same N. A short id such as `"1"` is never replaced inside unrelated strings (`"3.9.1"` stays). | `/element/00000000-0000-0011-ffff-ffff0000002a/displayed` → `/element/<el:1>/displayed` |
| N3 | The proxy's and the Appium server's `host:port` (from the trace header `endpoints`) are replaced with `<proxy>` and `<server>`. A match is replaced only where it is not preceded by `[A-Za-z0-9.]` and not followed by a digit. This applies in bodies, recorded request headers (e.g. `Origin`) and proxy errors. Other hosts and ports, such as the capability `systemPort: 8200`, are kept. | The proxy listens on an ephemeral port, and the server port is a run-time choice. | `ws://127.0.0.1:4723/bidi` → `ws://<server>/bidi`; `127.0.0.1:47230` is kept |
| N4 | `startTime` and `durationMs` are dropped from exchanges, and `startTime` from `bidi-opened` markers. Lines are ordered by `seq`. | Wall-clock time and latency vary on every run. Exchanges are written when they complete, so file order may differ from `seq` order. | `{"seq":2,…,"startTime":"…","durationMs":512.3}` → `{"seq":2,…}` |
| N5 | In a `200` response to `GET /session/:id/screenshot` or `GET /session/:id/element/:id/screenshot`, the string token of `value` is replaced with `"<screenshot>"`. | Pixel data differs between runs and is too large to compare. The screenshot is saved as a file when an assertion fails. | `{"value":"iVBORw0KGgo…"}` → `{"value":"<screenshot>"}` |
| N6 | In a `200` response to `GET /session/:id/source`, the string token of `value` is replaced with `"<source>"`. | The XML contains clock text, window ids and dynamic content. The source is saved as a file when an assertion fails. | `{"value":"<?xml …>"}` → `{"value":"<source>"}` |
| N7 | In any JSON response whose `value` is an object with a string `stacktrace`, that token is replaced with `"<stacktrace>"`. `error` and `message` are kept. | Stacktraces contain absolute paths, line numbers and internal frames that vary with install location. `error` and `message` carry the meaning. | `{"value":{"error":"invalid argument","message":"…","stacktrace":"Error: …"}}` → `…"stacktrace":"<stacktrace>"}}` |

## Bodies are edited in place, never re-serialized

The normalized trace stores each body as `{"encoding", "text", "json"}`, where:

- `text` is the original body text with only the N1–N3 and N5–N7 token edits applied;
- `json` says whether the text is a valid JSON document;
- non-UTF-8 bodies keep `encoding: "base64"` and are not edited.

JSON bodies are parsed only to locate tokens (`src/json/raw-json.ts`, a lossless parser that keeps
byte spans), and the edits are applied to the original text. Nothing is canonicalized:

- number literals (`5000`, `5000.0`, `5e3`), string escapes (`"\u00e9"` vs `"é"`), whitespace, key order
  (including integer-like keys) and duplicate keys stay exactly as the server sent them;
- a formatting difference between two stacks therefore remains visible in the normalized traces.

Malformed JSON and non-JSON bodies keep their exact text, apart from the boundary-limited N1–N3
replacements.

Error responses on the screenshot and source routes are not masked by N5 or N6; only their
stacktrace (N7) is.

## Known limitation: payload masks and cross-stack differences

N5 and N6 replace whole payloads. In settings-smoke (facts.md M2), the raw page sources of
the two stacks differ only in attributes that also differ between two runs of the same stack
(`window-id`, a storage text), so no cross-stack difference is hidden today. A structural
page-source difference between stacks would, however, be hidden by N6. Detecting that needs
a payload-aware comparison in the diff (CP2), not a narrower mask here.

## Not normalized (intentionally)

- Capability values in requests and responses (e.g. `deviceUDID`, `systemPort`, `platformVersion`).
- Version strings anywhere, including the trace header's `stack` and `environment`.
- HTTP status, `error`, `message`, and the command sequence.
- Recorded request headers (`content-type`, `origin`).
