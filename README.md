# JoinWitness

**Would the logs you keep still point an investigator to the right session?**

JoinWitness is a local CI test for changes to security logging pipelines. Give it a small labeled replay and the same events after redaction, normalization or enrichment. It runs the investigator’s lookup on both datasets and checks which event IDs actually match.

In the included AWS example, two sessions read two S3 objects. A faulty enrichment exchanges their identifiers. Both reads still match exactly one session. An alert count, field-presence check or join-success metric would look healthy. JoinWitness reports the reversal.

```text
REGRESSION  "Which role session issued the credentials used for each S3 read?"
Baseline  3/3 cases correct
Candidate 1/3 cases correct
  wrong-origin         "Billing export"
    expected "session-finance"  matched ["session-build"]
```

## Run the replay

From this directory, with Node.js 22 or newer, run the following. The CLI uses only Node built-ins.

```sh
node bin/joinwitness.js demo
```

The demo transforms five synthetic CloudTrail-shaped records. Two reads have known issuing sessions. A third read uses credentials issued outside the replay and should match neither session.

| Change applied to the replay | What an investigator sees | Cases correct |
| --- | --- | --- |
| Replace every credential identifier with one mask | Each read points to both sessions, including the outside read | 0/3 |
| Tokenize independently in each service | Both known links disappear | 1/3 |
| Exchange the identifiers on the two known reads | Each read points to the other session | 1/3 |
| Apply consistent tokens across both services | Both links and the outside control survive | 3/3 |

To exercise the CI exit code directly, pipe an example through the checker. This command exits **1**. Change `swapped` to `consistent` for a passing run. Append `--json` to the checker for the structured report.

```sh
node bin/joinwitness.js replay swapped | node bin/joinwitness.js check --contract examples/cloudtrail/contract.json --baseline examples/cloudtrail/baseline.json --candidate -
```

The example joins the temporary access key ID returned by STS `AssumeRole` to the access key ID recorded under the later event’s `userIdentity`. The fixtures contain invented identifiers. [AWS STS events in CloudTrail](https://docs.aws.amazon.com/IAM/latest/UserGuide/cloudtrail-integration.html) · [CloudTrail identity fields](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-user-identity.html)

The [AWS workload identity example](examples/aws-workload-identity/README.md) applies the same checker to GitHub Actions OIDC session issuance, successful S3 reads, and a denied read. It includes an offline replay and Terraform for a dedicated sandbox.

## Run the OpenTelemetry Collector replay

With Node.js 22 or newer, download the **OpenTelemetry Collector Contrib 0.143.0** archive for your OS and architecture and compare its SHA-256 digest with the release checksum file. Extract `otelcol-contrib` (`otelcol-contrib.exe` on Windows) and put it on your PATH. The runner checks the version. Both demos run without Docker. [Collector Contrib 0.143.0 release and checksums](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.143.0)

```sh
node examples/otel-collector/demo.js
```

For an extracted binary outside your PATH, add `--collector /path/to/otelcol-contrib` to the command. The runner starts a fresh local Collector for each [configuration](examples/otel-collector/config/). It sends the same [synthetic fixtures](examples/otel-collector/fixtures/) as two OTLP/HTTP requests, one for session starts and one for resource access. The receiver listens on a temporary loopback port and the file exporter writes OTLP JSONL in a fresh temporary directory.

The runner scans the complete export for the five fixture markers and checks the exported event IDs and sources against the input. It then projects the event ID, source and join field into JSON and sends that to the existing `joinwitness check` command with the hand-labeled contract. See the [sample report from a live run](examples/otel-collector/sample-report.json).

| Configuration | Exported events | Synthetic markers in export | Attribution |
| --- | ---: | --- | --- |
| `passthrough` | 5 | 5 of 5 detected | 3/3 correct, including the outside control |
| `broken-redaction` | 5 | 0 of 5 detected | 1/3 correct. The ledger read points to the build session, the build read has no usable key, and the outside control remains unlinked. |
| `preserving-redaction` | 5 | 0 of 5 detected | 3/3 correct. Both reads point to their issuing sessions and the outside control remains unlinked. |

Both redacting configurations hash the retained credential join field, remove the legacy field and test email, and replace the access note. The broken configuration first substitutes a stale or absent legacy credential on resource reads. The record count stays at five even though two of the three attribution checks change.

The JSON report lists the exposure and attribution outcomes independently. JoinWitness reports a unique incorrect match as `wrong-origin`, multiple matches as `ambiguous`, an unusable activity key as `activity-key-missing`, and zero matches for a usable positive key as `no-match`. A usable negative control with zero matches is `correctly-unlinked`.

The demo exits **0** when all three configurations reproduce their expected outcomes, **1** when a completed run gives different results, or **2** on a technical failure. Collector errors, partial acknowledgements, empty or incomplete exports, duplicate IDs, changed sources and parsing failures take the technical failure path. The default `node --test` suite exercises the adapter and failure paths without installing the Collector.

### Collector replay limitations

The exposure check covers literal fixture markers in this file export, including JSON-escaped strings. Its conclusions apply to those five markers. The unkeyed SHA-256 transform preserves joins and permits guessing low-entropy inputs. The fixture, export and report are intended for a bounded synthetic replay. The runner holds the export in memory and removes its temporary files after the run.

## Test a pipeline change

1. Capture a bounded replay with known relationships. Include distinct sessions and, where possible, an activity whose origin is outside the replay. Keep a stable, unique event ID through both pipeline versions.
2. Write the expected links from an independent source such as a test harness that knows which session performed each action. Inferring the labels from the lookup under test can bake an attribution error into the baseline.
3. Run the same input through the current and proposed pipelines. Save their outputs as UTF-8 JSONL, a JSON array or a CloudTrail `Records` envelope. Gzip input is detected automatically. The CLI also accepts one input from standard input as `-`.
4. Run the two commands below in CI. Substitute your contract and exported file paths.

```sh
node bin/joinwitness.js challenge --contract contract.json --baseline before.jsonl
node bin/joinwitness.js check --contract contract.json --baseline before.jsonl --candidate after.jsonl --json
```

`challenge` checks whether your labels would catch two deliberate changes. It collapses every usable join key to one value, then independently tries exchanging the keys of two distinct origins. A replay with one session and one positive read would accept the constant mask. The command identifies the surviving change and suggests a control to add.

`check` first verifies the baseline against the labels. It compares each candidate activity to **every eligible origin**, including unlabeled distractors and newly added origins. A positive case passes with exactly the expected match. A negative case passes with a usable activity key and zero matches. Removing a baseline origin or invalidating an origin key also fails the overall gate, even if every labeled read still gives the expected answer.

| Exit | Meaning |
| --- | --- |
| 0 | All checks for the selected command passed |
| 1 | Candidate regression or weak fixture |
| 2 | Invalid input, invocation or labeled baseline |

The JSON report includes fixture labels, event IDs, field paths and observed matches. Raw event bodies and join values stay out of the report. Use opaque event IDs and case labels suitable for your CI logs.

## Write a contract

Start with the [CloudTrail contract](examples/cloudtrail/contract.json) and [input replay](examples/cloudtrail/baseline.json). The contract has six fields.

| Field | Meaning |
| --- | --- |
| `version` | Contract format version, currently `1` |
| `question` | Investigation question displayed in the report |
| `eventId` | JSON Pointer to the stable string ID used for scoring |
| `origin` | Selector and ordered join fields for possible issuers |
| `activity` | Selector and corresponding join fields for observed actions |
| `cases` | One label, activity ID and expected origin ID per assertion. Use `null` for an outside origin |

Each side has a `where` object of JSON Pointer/value pairs that must all match, and a `keys` array of JSON Pointers. Pair keys by position. For a tenant-scoped session ID, use both tenant and session fields on each side. A join requires exact equality on every component. Strings and safe integers retain their types. Missing fields, whitespace-only strings, nulls, objects, arrays and booleans are unusable as join values. Duplicate selected event IDs or overlapping selectors make an input invalid.

The file defines the lookup window. Scope it to the time and population you want to test. Version 1 evaluates equality joins in memory. Each result applies to the supplied records and labels. A pipeline that changes the event IDs themselves needs a stable replay identifier added before comparison.

## Related work

Vector tests assertions on transform outputs. Panther tests correlation detections. LogTotal Sanitizer can produce consistent HMAC tokens for correlation. JoinWitness checks exported data against independent labels for each action’s origin. That lets it catch a unique match to the wrong session. [Vector unit tests](https://vector.dev/docs/reference/configuration/unit-tests/) · [Panther correlation rules](https://docs.panther.com/detections/correlation-rules) · [LogTotal Sanitizer](https://github.com/socprime/logtotal-sanitizer)

## Run the tests

```sh
node --test
```
