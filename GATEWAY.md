# Council text gateway

**The gateway starts disabled.** Run the offline tests before provisioning. Keep real cases out of the system until the operator has verified the deployed service, model IDs, invoices, data handling and recovery procedure.

T3 Code remains the interface. Council builds the case on a trusted controller. The controller authenticates to a separate broker over mutual TLS. Each approved turn creates one direct HTTPS request to a provider. The broker signs the outcome and keeps an independent record. The controller checks the signature, records the result and obtains an archive seal at completion.

The text gateway supports OpenAI, Anthropic, Google and xAI. It uses dedicated API credentials and separate billing. Existing T3 sign-ins do not provide these credentials. No model receives shell, filesystem, search, connectors, payment, ad-management or other action tools. The gateway cannot run an X campaign.

## Validate without a bill

From a trusted checkout on macOS or Linux with Node.js 22.18 or later and `openssl` on the path, run the following commands. Use `node bin/council.ts` in place of `council` if the launcher is not installed.

```sh
npm ci
npm run test:gateway
node bin/council-gateway.ts help
```

The tests generate disposable identities and exercise the real CLI, HTTPS, certificate pins, SQLite, the production launcher and signed evidence. Provider replies are synthetic. The tests include concurrent reservations, incorrect revisions, unauthorized papers, a missing judge profile, failed output, a lost response, a crash, duplicate IDs and altered evidence. See [the validation record](./audits/2026-12-27/gateway-validation.json).

## Establish the trust boundary

- **Controller.** Keep the checkout, approved case inputs and controller identity on a trusted machine. Access to the controller key authorizes spending within policy. A full-access host agent can read files available to its OS account. Keep untrusted tools, private reference answers and grading keys out of that account. T3 conversations have their own privacy boundary.
- **Broker.** Use a dedicated unprivileged service account and private host, with a read-only release, local persistent storage and no project, home or controller mounts. Allow inbound access only from the controller. Restrict outbound network access to approved provider hosts and required infrastructure. Supply narrowly scoped provider credentials through the service environment. Keep provider-side budgets and independent billing alerts.
- **Custodian.** Keep the approved build, deployment identity, public signing key, policy digest, ledger heads, receipts and run digests under separate control on append-only storage. Record a head before and after each experiment. Local signatures detect changed records. They cannot by themselves detect restoration of an older complete database or a dishonest administrator controlling the signing key.
- **Participant.** Each turn includes the assignment, output schema, staged case, index, risk declaration, extracted text and explicitly assigned papers. A continuation can include earlier assignments and submissions for the same seat, model, options, run and contender. Handles are single-use. The broker encrypts that history at rest. Check the text for sensitive data and the extraction against the originals. Files and generated answers can contain misleading instructions. Model agreement and a valid receipt cannot establish correctness.

The controller sends no original binaries, evaluation programs or case directory mounts. An operator who puts secrets into the approved brief or sources can still disclose them. Follow the [security and retention policy](./SECURITY.md). Require a qualified human decision for consequential work.

## Provision identities and approve the policy

Use a private provisioning machine, a trusted parent directory and a **new** directory outside the checkout. The example uses a private DNS name. Substitute the actual address the controller will use. The default address `127.0.0.1` is suitable for a same-machine commissioning test.

```sh
umask 077
node bin/council-gateway.ts init /private/council-new gateway.internal 9443
```

This creates `broker/`, `controller/` and `endpoint.json`. The two identities have different keys. The temporary issuing key is removed. The leaf certificates last 365 days. Record expiry and schedule rotation before it. Protect the provisioning machine until both identities are transferred and remove unnecessary copies under the retention policy.

Edit `/private/council-new/broker/policy.json` offline. Preserve the generated `version` and unique `ledgerId`. Replace the zero limits and empty `profiles` array. All limits are positive integers. The following values are illustrative.

| Field | Example | Scope |
| --- | ---: | --- |
| `maxTurns` | 100 | All provider requests across this ledger, including probes and attempts |
| `maxTokens` | 2000000 | Input plus output across the ledger, including open reservations |
| `maxCostMicroUsd` | 5000000 | Lifetime ceiling of USD 5 at approved rates |
| `maxWallSec` | 3600 | Maximum window per run, including interruptions |
| `timeoutMs` | 120000 | Request timeout in milliseconds, at most 3600000 |
| `maxActive` | 4 | Concurrent upstream requests, at most 128 |

Each entry in `profiles` authorizes exactly one combination of `instance`, `model` and `options`. Include each requested tier and effort, any enabled backup, selector, arbiter and judge. Use `council plan` or `council benchmark ... --dry-run` to inspect the selected roles. Use an operator-reviewed roster via `--seats-file` when the T3 display aliases in a roster differ from supported API IDs. Omit unapproved tiers. The controller checks the selected lineup before spending and rejects an unmatched or unaffordable profile.

**Illustrative profile only.** The model, revision, rate card, expiry and prices below are placeholders. Confirm the request model, returned revision, supported options and pricing with the provider first. The production service rejects substitutions.

```json
{
  "provider": "openai",
  "instance": "codex",
  "model": "gpt-example",
  "options": { "reasoningEffort": "high" },
  "revision": "gpt-example-2026-01-01",
  "rateCard": "example-2026-01",
  "expiresAt": "2027-01-31T00:00:00Z",
  "inputLimit": 64000,
  "outputLimit": 8000,
  "maxOutputTokens": 8000,
  "inputMicroUsdPerMillion": 2000000,
  "cachedMicroUsdPerMillion": 1000000,
  "outputMicroUsdPerMillion": 6000000
}
```

| Provider | Broker environment | Fixed destination | Optional effort setting |
| --- | --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | `api.openai.com/v1/responses` | `reasoningEffort` |
| `anthropic` | `ANTHROPIC_API_KEY` | `api.anthropic.com/v1/messages` | `effort` |
| `google` | `GEMINI_API_KEY` | `generativelanguage.googleapis.com/v1beta/models/…:generateContent` | `thought_level` |
| `xai` | `XAI_API_KEY` | `api.x.ai/v1/responses` | `reasoningEffort` |

Use `{}` for no options. Each provider uses a single credential per deployment. Different instance names alone do not establish separate billing accounts. The broker has no arbitrary URL, redirect, tool or pass-through options. Check the current provider contracts for [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create), [Anthropic Messages](https://platform.claude.com/docs/en/api/http/messages/create), [Gemini generation](https://ai.google.dev/api/generate-content) and [xAI Responses](https://docs.x.ai/developers/rest-api-reference/inference/responses).

### What the budget covers

One USD equals 1,000,000 micro-USD. Rates are integer **micro-USD per million tokens**. Before a request leaves the broker it reserves the entire input allowance at the uncached rate plus the entire output allowance. The example reserves 72,000 tokens and 176,000 micro-USD (USD 0.176). The caller's turn and remaining run limits and the broker's shared balance must each cover that amount. Set limits large enough for concurrent reservations.

`inputLimit` must cover the maximum chargeable input including provider overhead. `maxOutputTokens` is sent to the API. `outputLimit` must cover all chargeable output, including reasoning. The local size check requires serialized UTF-8 bytes plus 1,024 to fit the input allowance. This is a conservative admission filter with no tokenizer guarantee. The broker also limits the request to 12 MiB and the upstream reply to 4 MiB. Validate token accounting with the provider's own tools, such as [OpenAI token counting](https://developers.openai.com/api/docs/guides/token-counting) and [Anthropic token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting).

After a confirmed response Council multiplies uncached input, cached input and total output by their respective rates, sums the products and rounds up once per request. Cached and reasoning tokens are subsets. An unavailable reasoning breakdown stays null. A malformed answer with valid usage still counts. The reported `rate_card` cost is calculated from provider usage. Verify it against the invoice. Do not approve profiles with unrepresented charges such as tiered surcharges, separate fees or unbounded reasoning. An upstream service can continue billing after a disconnect. The broker cannot guarantee an invoice ceiling if the rates, bounds or upstream behavior are wrong.

## Activate and start the broker

After independent approval, activate exactly once on the provisioning machine.

```sh
node bin/council-gateway.ts activate /private/council-new
```

Retain the returned policy digest and server fingerprint independently. Activation initializes the pinned client configuration and private SQLite ledger. Transfer only `broker/` to the broker host and only `controller/` to the controller. Preserve private permissions and set ownership for each recipient. Protect key files with mode `0600` and directories with `0700`.

Install the reviewed release and a supported Node runtime on the broker. Give the service account access only to its own state, approved release and required runtime files. Inject only the API variables for enabled providers using the host's secret manager. Never paste keys into T3, shell arguments, the repository or a case. Start a **single** supervised service with `bin/serve-gateway`. For example, if `gateway.internal` resolves to the broker's private address `10.0.0.8`, run the following on that host.

```sh
/opt/council/bin/serve-gateway /var/lib/council-broker 10.0.0.8 9443
```

The launcher restricts Node filesystem permissions, clears runtime overrides and starts the HTTPS listener. Set host-level network and filesystem controls separately. Keep the service clock synchronized. The service uses [Node TLS](https://nodejs.org/api/tls.html) and [Node SQLite](https://nodejs.org/api/sqlite.html). Test the exact runtime and storage on the destination host before commissioning. Use persistent local storage for the database and journal. Never load-balance multiple writers or clone a funded ledger.

## Connect the controller

Provide the absolute path of the transferred `client.json` and six approved limits. These examples allow up to USD 2 per run and USD 0.20 per turn.

```sh
export COUNCIL_GATEWAY=/private/council/controller/client.json
export COUNCIL_MAX_TURNS=40 COUNCIL_MAX_WALL_SEC=3600
export COUNCIL_MAX_COST_MICRO_USD=2000000 COUNCIL_TURN_MICRO_USD=200000
export COUNCIL_MAX_TOKENS=1000000 COUNCIL_TURN_TOKENS=80000
council gateway-check
```

Compare the policy digest, ledger head, profile index, revision, expiry and maximum costs with the approved record. This authenticates the broker and checks its ledger. It makes zero provider requests. It cannot establish provider credentials, availability, quota or pricing.

### Optional paid commissioning

**This command authorizes one billable synthetic request.** Use it only with explicit spending approval, a confirmed profile index and an approved maximum in micro-USD. The probe uses its own one-turn budget within the shared broker limits. It writes its synthetic case, response, usage receipt and archive under `controller/probes/`. The example uses index 0 with a ceiling of USD 0.176.

```sh
node bin/council-gateway.ts probe "$COUNCIL_GATEWAY" 0 176000
```

Require `passed: true` and one provider request. Match the request ID, revision, token categories, rate and received charge against provider records. Compare the local archive digest with the independent seal. Commission each authorized profile separately. Stop on any discrepancy. This command never runs during startup, health checks, setup or tests against a live provider.

### Make the connection available to T3

With approval and the same environment, run `council gateway-connect` once. This saves the absolute path, identity and six numeric limits in a private file under `~/.council/profiles/` keyed by the checkout's real path. It prints the exact file path. No provider keys enter this file. A new shell, T3 Code and the scheduled worker can now use the same limits for this checkout. Conflicting overrides and repeat enrollment fail. Keep the same service identity and home directory for the controller and its worker.

In T3 use `$council gateway-check`, then follow the [synthetic case and risk declaration](./OPERATIONS.md#declare-consequences-first). For the first trial, preview the exact roster, use a low-exposure synthetic case with `--no-auto-resume`, and compare all receipts before increasing access. A gateway run needs `risk.json` even for an ordinary request. Web-enabled tasks are refused. Supply current, reviewed source text. Do not expect provider threads in the T3 sidebar.

Worker enrollment does not persist study registration, private grading locations or repeat indices. Restore those separately for registered work. Before changing deployment, pause scheduled work, finish or reconcile open runs, preserve the old profile and client privately, then move the enrollment file aside and explicitly enroll the new approved client. An existing run cannot switch brokers.

## Monitor and reconcile

On the controller, inspect the per-turn receipts and the seal. Set or enroll the approved broker identity first to check an archive against an external pin. An unconfigured offline check only verifies consistency with the key inside the archive.

```sh
council usage /private/trial
council verify-archive /private/trial
```

On the broker, with dispatch paused and no active requests, verify the chain and save a protected copy under independent custody.

```sh
umask 077
node bin/council-gateway.ts audit /var/lib/council-broker
node bin/council-gateway.ts export /var/lib/council-broker > /private/evidence/events.jsonl
```

The export includes signed events, filenames, hashes, identifiers and metering metadata. Conversation bodies stay out of the export. Keep metadata private. Compare the sequence, head, policy, unresolved IDs, request IDs and archive digests with prior independently retained records. Preserve the original database, policy, storage key, public certificates and approvals under the retention plan. A blocked audit exits with status 2.

| Incident | Response |
| --- | --- |
| Lost archive acknowledgment | Run `council attest-archive /private/trial` with the original broker. Only the same verified manifest and full receipt set can be acknowledged again. No model call is repeated. |
| Lost controller reply | Preserve the open reservation. Check the broker and provider records. A valid remote outcome may exist even if the controller cannot safely resume. Never edit a receipt or charge it as zero. |
| Timeout, provider error without trusted usage, duplicate response ID, model drift or broker crash mid-turn | New paid requests stop on an unresolved broker reservation. The maximum remains reserved across restarts. Reconcile every ambiguous request, including rate-limit responses. No automatic replay. |
| Expiry, lost ledger or unresolved broker hold | Preserve the old deployment. Resolve the exposure independently. If continuation is approved, provision a new identity and ledger with only the remaining authorized budget and start a new trial. No reset endpoint exists. |
| Compromised key, unexpected ledger head or unexplained discrepancy | Stop dispatch, disable service access, retain evidence and follow the [incident procedure](./SECURITY.md). |

Only results independently reconciled with the provider and graded against private references can support a performance or spending claim. Retain failures, missing data and human review costs.
