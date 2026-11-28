# Dolocal Partner API — conformance suite

`@dolocal/partner-api-conformance` checks an app built on the Dolocal Partner API against the
Dolocal **sandbox**, with the app's sandbox credentials. Every app needs a green report of this
suite before review, including the first one.

```bash
export DOLOCAL_SANDBOX_CLIENT_SECRET=…        # never on the command line
npx @dolocal/partner-api-conformance run --client-id app-xxxxxxxxxxxx --capabilities availability,bookings
```

It writes `conformance-report/<report id>.dolocal-conformance.json` (the signed report: upload this
file on the **Conformance** page of the developer portal) and a readable `.html` copy next to it.

## How it works

The suite cannot look into your system: you call us, we never call into you. So it **provokes
events in the sandbox and the sandbox watches what your integration does next**, in its own
request log. The sandbox computes the result and signs the report. What the suite itself reports
is never what decides it.

1. **Contract coverage** (part 1). Every public operation, with valid calls and edge cases: paging
   and an out-of-range `pageSize`, the 92-day window, days of a clock change, 200 entries per push,
   season revisions and 409, missing scopes (403 `INSUFFICIENT_SCOPE`), a revoked token (401), a
   body that is not JSON (415). Answers are checked against the OpenAPI document shipped in
   `openapi/`. This part tests **our** API: its results are in the report, but they do not decide
   it. It runs on **one** fake supplier (the last one, or `--contract-supplier`), and it changes
   that supplier's connection while it runs: keep your integration on the other suppliers.
2. **Your integration** (part 2, `--suite full`, the default). Your integration must be running
   against the sandbox with the same app. The suite triggers scenarios (a 429, then 503s, a booking
   request, a new booking) and waits (`--behaviour-seconds`, at least 300, the default). During this phase the
   suite calls only `/sandbox/v1/*`: every `/v1/*` request of your app is your integration's.

| capability | what the sandbox checks (mandatory in bold) |
| --- | --- |
| always | **after a 429, wait for `Retry-After`**; **after a 503, wait at least `Retry-After` before retrying** (waiting exactly `Retry-After` is right; longer, growing waits are right too; retrying sooner, or in a burst, is not); an identifying `User-Agent` |
| `bookings` | **a periodic read with `updatedSince`**; booking requests confirmed or rejected |
| `pricing` | **`GET` the seasons before a `PUT`**; **after a 409, read again** |
| `availability` | **after a booking, the next push of that departure does not offer more seats than are left**; **a rejected entry is not pushed again in a loop** |
| `webhooks` | **a 2xx within 10 s**; **a 4xx to a wrong signature**; **each supplier's booking read with that supplier's token** |
| `bookings` with webhooks | **after a booking webhook, a read of that booking** |
| always (OAuth) | **PKCE S256 and `state`**; **each code exchanged once**; **after a 401, refresh and go on**; **after a revocation, stop calling** |

Checks that cannot be observed from outside (ignoring duplicate deliveries, ordering by
`entityVersion`, erasing personal data) are recorded as **declared by you**
(`--declare declarations.json`, `{ "personal_data.erasure": true }`), never as verified.

A check the sandbox could not observe (no scenario, a run too short, a source that did not answer)
is "not observed", never passed: a report with a mandatory check not observed is `incomplete`, and
an incomplete report is never green. For the OAuth checks, connect one fake supplier through your
app's own OAuth flow while the suite runs.

## Commands

```text
dolocal-conformance run      --client-id … [--suite full|contract] [--capabilities …] [--declare file] [--out dir]
dolocal-conformance verify   <report.json> --public-key <x> [--app-id app_…]
dolocal-conformance show     <report.json>
dolocal-conformance submit   <report.json> --app-id app_…      (DOLOCAL_DEVELOPER_TOKEN)
```

Exit codes of `run`: 0 passed, 1 failed, 2 incomplete, 3 the run could not complete. With
`--suite contract`: 0 when no contract check failed. You can put the suite in your own CI.

The suite only runs against `https://ext-sandbox.dolocal.dev`, refuses any other host, never prints
your secret, sends `User-Agent: dolocal-conformance/<version>`, and spaces its own requests.

## The report

A JSON file `{ "format": "dolocal-conformance-report/1", "jws": "…" }`: a compact JWS signed by the
sandbox with Ed25519 (`alg: EdDSA`). It carries the app, the run, the declared capabilities, the
outcome of every check with the request ids that prove it, and the verdict. Any change to the file
breaks the signature. `verify` checks it with the sandbox public key. The developer portal accepts a
report for **90 days** from the moment the sandbox issued it: after that, run the suite again.

Requires Node.js 20.11 or later. No dependencies.

## License

MIT. See [LICENSE](LICENSE).
