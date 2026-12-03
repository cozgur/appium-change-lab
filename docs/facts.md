# Verified facts (CP0)

Verified on 2026-12-03 against primary sources. Doc links are pinned to the
**`appium@4.0.2` release tag** (tag object `9e0285a`, commit
`19b5d082d57bad563511d5120ef7fd8da63788b3`) so line anchors stay valid and match the
release under test.

**Source pinning check (2026-12-03).** The facts were first verified against master
commit `3e503e18b0ed89bf417b87ba8d7b8a23415b4213`, which is 26 commits ahead of the
`appium@4.0.2` tag commit (GitHub compare: ahead_by 26, behind_by 0). The three cited
documents are **byte-identical** at both commits (`diff` of the raw files gave no
output):
`guides/migrating-3-to-4.md` (649 lines), `guides/security.md`, and
`reference/api/plugins.md`. No fact needed re-verification. The links were then
re-pinned from `3e503e1` to `19b5d08`, and every line number is unchanged.

Status legend:

- **VERIFIED**: the source says this.
- **CORRECTED**: the source supports part of the claim; the correct wording is given.
- **CONTRADICTED**: the source says otherwise. Do not build on the brief's wording.
- **NOT IN SOURCE**: the source does not say this; treat as a hypothesis until measured.

[MG]: https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md
[SEC]: https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/security.md
[PLG]: https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/reference/api/plugins.md

The rendered guide is at https://appium.io/docs/en/latest/guides/migrating-3-to-4/.

## 1. Brief facts vs. the migration guide

| # | Brief claim | Status | Evidence |
|---|---|---|---|
| 1 | Appium 4 is stable; 4.0.2 released 27 Nov 2026 | VERIFIED | npm `dist-tags.latest = 4.0.2`; npm publish time `2026-11-27T07:35:18Z`; GitHub release `appium@4.0.2` published `2026-11-27T07:31:48Z`. 4.0.0 was published `2026-11-15`. |
| 2 | Modernization release | VERIFIED | [MG#L9](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L9): "closer alignment to W3C WebDriver protocol requirements, removal of deprecated items not limited to endpoints, and general modernizing of the codebase". |
| 3 | Node 22.22.2+ / 24.15.0+ / 26+ | VERIFIED | [MG#L27](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L27): `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0`. npm `appium@4.0.2` `engines.node` is the same. |
| 4 | ESM-only | VERIFIED | [MG#L37](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L37): "Every package in the Appium monorepo ... is now published as ESM-only". |
| 5 | Wire protocol for standard WebDriver commands, `mobile:` extensions and BiDi is unchanged; breakage clusters at startup and session creation | **CONTRADICTED** (standard commands and BiDi); NOT IN SOURCE (`mobile:`) | The guide lists behavior changes to standard commands: Set Timeouts rejects strings and fractions ([MG#L356](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L356)), POST bodies must be JSON objects ([MG#L326](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L326)), timeout errors 408→500 ([MG#L340](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L340)), `Origin` header → 403 ([MG#L597](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L597)). It also lists BiDi changes: subscription matching ([MG#L373](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L373)), `userContexts` rejected ([MG#L377](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L377)), `sessionId`/`id` params validated ([MG#L382](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L382)). Many changes are at session creation, but not only there. The guide says nothing about `mobile:` extension semantics. |
| 6 | `firstMatch: []` is rejected | VERIFIED for Appium 4; **guide wording about Appium 3 contradicted by measurement** | Guide ([MG#L298](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L298)): Appium 4 returns HTTP `400` / `invalid argument` "instead of being silently replaced with a single empty entry". Measured on 2026-12-03 (see M1 below): Appium 3.9.1 does not silently accept it; it rejects with HTTP `500` / `session not created`. The real change is the error, 500 → 400, the same pattern as #7. |
| 7 | `noReset` + `fullReset` together is rejected | **CORRECTED** | [MG#L285](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L285): it was already rejected in Appium 3, but with a generic error. Appium 4 changes the error to HTTP `500` / `session not created` and leaves no partial session state. Expect a different error, not a new rejection. |
| 8 | Removed: geolocation, IME and session-info endpoints (use `mobile:` extensions) | VERIFIED | [MG#L95](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L95)–[MG#L125](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L125): 12 endpoints removed. `GET /session/:id` → `GET /session/:id/appium/capabilities` and `/appium/events`. IME → "moved to UiAutomator2/Espresso drivers". Location → `mobile: getGeolocation`/`setGeolocation`. `network_connection` → `mobile: getConnectivity`/`setConnectivity`. Also removed: `receive_async_response`, `GET /session/:id/element/:id`. 7 JSONWP/MJSONWP endpoints remain. |
| 9 | Removed `appium:eventTimings` | VERIFIED | [MG#L217](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L217) |
| 10 | Removed `--allow-cors` | VERIFIED | [MG#L145](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L145): replaced by `--allow-insecure=*:cors` or `--relaxed-security`. |
| 11 | Removed `--nodeconfig` | VERIFIED | [MG#L192](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L192): Selenium Grid 3 support removed. |
| 12 | Timeout errors return HTTP 500 instead of 408 | VERIFIED | [MG#L340](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L340): `TimeoutError` and `ScriptTimeoutError`. |
| 13 | Fractional timeouts rejected | VERIFIED (scoped) | [MG#L356](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L356): Set Timeouts `script`, `pageLoad`, `implicit` accept only null or integers. Strings **and** fractions → `400` / `invalid argument`. The standard `timeouts` capability uses the same checks at session creation ([MG#L282](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L282), [MG#L312](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L312)). |
| 14 | `--app-url-rules` sets allow/deny lists for `appium:app` URLs | VERIFIED | [MG#L606](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L606), [SEC#L93](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/security.md#L93). Also supports `httpsOnly`, `allowCredentials`, `maxRedirects`. Applies only to the standard app download helper. A denied URL fails session creation with a generic error, and the matched rule is not logged. |
| 15 | Universal XML is a plugin with execute methods to toggle translation; not a core feature | VERIFIED | [MG#L647](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L647), [PLG#L266](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/reference/api/plugins.md#L266): `universalXml: setEnabled` / `universalXml: isEnabled` in the `@appium/universal-xml-plugin` package. |
| 16 | There is no "change command timeout mid-session" feature | **CONTRADICTED** | [MG#L637](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L637)–[MG#L643](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L643) ("New Set Timeouts Parameter"): Set Timeouts now accepts an Appium-specific `command` parameter mapped to `appium:newCommandTimeout`. The non-standard `type`/`ms` parameters, "previously the only way to change this timeout mid-session", are deprecated. Mid-session change existed in Appium 3 through `type`/`ms`; Appium 4 adds a standard-shaped way. |
| 17 | The real change: the newCommandTimeout timer is suspended during BiDi commands and until session setup completes | VERIFIED (with nuance) | Until setup completes: [MG#L258](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L258), the timer "only starts after finishing the setup of initial settings and BiDi responses". During BiDi: [MG#L499](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L499) (developer-facing section), it "stays suspended through HTTP/BiDi plugin chains ... and while proxied BiDi commands await a response". Also related: the idle timer resets only once no commands are executing ([MG#L633](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L633)). The 3 timer changes are in addition to #16, not instead of it. |

### Measurements

Measured facts take precedence over documentation. Each one gives the exact request and the observed responses.

- **M1 (2026-12-03, local, no device needed).** `POST /session` with body
  `{"capabilities":{"alwaysMatch":{"platformName":"Android","appium:automationName":"UiAutomator2"},"firstMatch":[]}}`,
  sent through the recording proxy to each stack's own server.
  - Stack A (Appium 3.9.1): HTTP `500`, `error: "session not created"`, message
    "A new session could not be created. Details: Session capabilities format must comply to the W3C standard. ..."
  - Stack B (Appium 4.0.2): HTTP `400`, `error: "invalid argument"`, message
    "Session capabilities format must comply to the W3C standard. ..."
  - For the same run, a malformed JSON body (`{"capabilities": `) returned HTTP `400` / `invalid argument` on both stacks.

- **M2 (2026-12-03, CI run 47008541581, settings-smoke, proxied run 1 of each stack).** Normalized traces of stack A and stack B compared line by line.
  - The only differing line is **line 1, the trace's own metadata header** (`type: "header"`). It is not an HTTP header on any request or response. Its `stack` object differs as expected:
    - `id` `"a"` / `"b"`; `appiumHome` `"stacks/a"` / `"stacks/b"`
    - `packages`: appium `3.9.1` / `4.0.2`; uiautomator2 `8.7.3` / `10.4.2`; android-driver `14.2.5` / `16.1.11`; uiautomator2-server, io.appium.settings, appium-adb and appium-chromedriver also differ
    - `lockfileSha256` `ddb710fb…` / `51a19185…`
  - All 6 exchanges are identical between stacks after normalization: method, path, recorded HTTP request headers (`content-type`), request body, status and response body.
  - What N1–N7 replaced, checked on the raw traces:
    - N1: both stacks issue random v4-style UUID session ids.
    - N2: both return `00000000-0000-00xx-ffff-ffff000000yy` element ids under both the W3C key and the legacy `ELEMENT` key. The value changes per run in both stacks.
    - N3: the server is `127.0.0.1:4723` in both; the proxy port is ephemeral.
    - N5, N7: no screenshot and no stacktrace in this scenario.
    - N6: the raw page sources have the same length (44159) and the same 1859 attributes in the same order. They differ only in 64 `window-id` values and one storage text ("33% used - 5.38 GB free"). Exactly the same attributes also differ between two runs of the same stack, so N6 hides no cross-stack difference here.
  - **Caveat.** N5 and N6 replace whole payloads by design. If a stack ever returned a structurally different page source or screenshot, N5/N6 would hide it. Cross-stack payload comparison is a separate concern for CP2 (see docs/normalization.md).

- **M3 (2026-12-03, local, no device needed).** `POST /session` with `Content-Type: application/json` and **no body** (no Content-Length, no Transfer-Encoding), sent over a raw socket both directly to the server and through the recording proxy. The results match between the two paths.
  - Stack A (Appium 3.9.1): HTTP `500`, `error: "unknown error"`, message "Cannot read properties of undefined (reading 'capabilities')".
  - Stack B (Appium 4.0.2): HTTP `400`, `error: "invalid argument"`, message "HTTP request body must be a JSON object".
  - This matches the guide's "POST body must be a JSON object" change ([MG#L326](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L326)). Before the byte-level proxy, Node's HTTP client added `Transfer-Encoding: chunked` to such a request, and stack B answered 200 through the proxy (found in the CP1 pre-tag review).

- **M4 (2026-12-03, CI run 47012659519, settings-smoke).** Response to `POST /session/:id/elements`: both stacks return each element reference under both keys, but in a different key order.
  - Stack A: `{"element-6066-11e4-a52e-4f735466cecf": …, "ELEMENT": …}`
  - Stack B: `{"ELEMENT": …, "element-6066-11e4-a52e-4f735466cecf": …}`
  - The order is stable across runs of each stack.
  - It shows up in the normalized traces, since bodies are not re-serialized. It is not a divergence for the diff, which compares object values by shape with keys sorted.

### Additional guide facts relevant to scenario design (not in the brief)

- Standard capability names are case-sensitive: `PlatformName` ≠ `platformName` ([MG#L270](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L270)).
- Malformed capability containers return `400` / `invalid argument` instead of `500` / `session not created` ([MG#L274](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L274)).
- `GET /` returns `404` / `unknown command`, and `HEAD` on GET routes returns `405` (HTTP Responses section).
- Default server log level is now `info` (was `debug`). The proxy must not depend on debug-only log lines, or must pass `--log-level debug` to both stacks so this is not a hidden variable.

## 2. UiAutomator2 driver vs. Appium 4

Source: the npm registry document for `appium-uiautomator2-driver`, which has `peerDependencies.appium`
for all 474 published versions. Fetched 2026-12-03; checked with `semver.satisfies(..., {includePrerelease: true})`.

| Driver versions | Declared `peerDependencies.appium` | Accepts 3.9.1 | Accepts 4.0.2 |
|---|---|---|---|
| 3.9.2 – 4.2.9 | `^2.4.1 \|\| ^3.0.0-beta.0` | yes | no |
| 5.0.0-rc.1 – **8.7.3** | `^3.0.0-rc.2` | yes | no |
| **9.0.0** – 9.0.2 | `^4.0.0-beta.6` | no | yes |
| 9.0.3 – **10.4.2** (latest) | `^4.0.0-beta.8` | no | yes |

- **The driver line that targets Appium 4 starts at 9.0.0** (published 2026-11-01). The latest is 10.4.2 (published 2026-12-02).
- **The newest driver for Appium 3 is 8.7.3** (published 2026-10-28).
- **No driver version declares support for both Appium 3 and Appium 4.** So the driver is a co-varying variable whenever the server changes major version. The report must show this as forced, not chosen.
- This is based on declared peer ranges only. Cross-loading a driver on the other server major is out of scope (decision 2026-12-03) and will not be tested.

### Co-varying driver changes in stack B (8.7.3 → 10.4.2)

Stack B crosses two uiautomator2 majors. It also crosses two majors of the transitive `appium-android-driver`, where most of the Android command logic lives: stack A resolves `14.2.5` and stack B resolves `16.1.11` (both read from the installed lockfiles). These are the breaking changes, quoted from the release notes:

| Package / version | Date | Breaking change (verbatim) | Source |
|---|---|---|---|
| uiautomator2 9.0.0 | 2026-11-01 | "requires Appium >=4.0.0-beta.0 and drops Node 20 support (minimum is now ^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0), matching Appium 4's own minimum supported Node engine. Also requires appium-android-driver" (the sentence is truncated in both the release note and CHANGELOG.md) | https://github.com/appium/appium-uiautomator2-driver/releases/tag/v9.0.0 |
| uiautomator2 10.0.0 | 2026-11-22 | "ChromeDriver and Microsoft Edge WebDriver executables are verified against a SHA-256 allowlist before they are run. Custom or unlisted executables are rejected unless the chromedriver_allow_any_executable server feature is enabled." | https://github.com/appium/appium-uiautomator2-driver/releases/tag/v10.0.0 |
| android-driver 15.0.0 | 2026-10-31 | "Remove the deprecated autoLaunch constraint." and "requires Appium >=4.0.0-beta.0 and drops Node 20 support" | https://github.com/appium/appium-android-driver/releases/tag/v15.0.0 |
| android-driver 16.0.0 | 2026-11-22 | "custom or unlisted Chromedriver executables are rejected unless chromedriver_allow_any_executable is enabled." | https://github.com/appium/appium-android/releases/tag/appium-android-driver%4016.0.0 |

Notes:

- uiautomator2 9.0.0 also lists a fix, "Bring back autoLaunch cap (#1053)". uiautomator2 brings `appium:autoLaunch` back after android-driver 15.0.0 removed it, and the migration guide stops validating it in core ([MG#L506](https://github.com/appium/appium/blob/19b5d082d57bad563511d5120ef7fd8da63788b3/packages/appium/docs/en/guides/migrating-3-to-4.md#L506), developer-facing section). Do not assume its behavior; measure it if a scenario uses it.
- The ChromeDriver allowlist matters only for WebView or Chrome sessions. CP0 does not use them.
- `appium-android-driver` moved to the `appium/appium-android` monorepo starting with 16.x.
- The full resolved dependency set of each stack, including the device-side `appium-uiautomator2-server` and `io.appium.settings`, is recorded in `stacks/<id>/stack.json`.

## 3. Universal XML plugin

Source: npm registry `@appium/universal-xml-plugin`.

- `2.1.7`: `peerDependencies.appium = ^3.0.0-beta.0` (Appium 3 line). `4.0.2`: `peerDependencies.appium = ^4.0.0-beta.0` (Appium 4 line).
- Decision (2026-12-03): no plugins in CP0. The toggle is a stack-B-only feature and belongs in `demos/`, outside the 2×2 matrix.

## 4. One Node version for both stacks

- Appium 3.9.1 `engines.node`: `^20.19.0 || ^22.12.0 || >=24.0.0`
- Appium 4.0.2 `engines.node`: `^22.22.2 || ^24.15.0 || >=26.0.0`
- uiautomator2 8.7.3 `engines.node`: same as Appium 3. uiautomator2 10.4.2: same as Appium 4.
- Checked with `semver`: **22.22.2 and 24.22.2 satisfy all four ranges.**
- **Decision: pin Node 24.22.2 for both stacks** (already installed locally through nvm). Node is held constant and is not a co-varying variable.
- The system Node on this machine is 22.14.0. It satisfies Appium 3 but **not** Appium 4, so the stack runner must never fall back to it.

## 5. Environment decisions (2026-12-03)

- **CI (GitHub Actions, x86_64) is the canonical environment.** Ground truth and the accuracy table come from CI only.
- CI system image: `system-images;android-34;google_apis;x86_64`.
- The local AVD `acl_api34` is `system-images;android-34;google_apis;arm64-v8a`. API level (34) and flavour (`google_apis`) match CI; only the ABI differs, which is unavoidable on an arm64 host. The AVD is kept for local development.
- Every trace stores an environment fingerprint (ABI, system image, API level). The diff refuses to compare cells whose fingerprints differ.
- Git: a repo-local identity and SSH signing key are configured (`gpg.format ssh`, `commit.gpgsign`, `tag.gpgsign`). The global config is not changed.
