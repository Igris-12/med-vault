# Lab timeline engineering report

**Decision: keep deterministic processing as the default.** The 20 held-out
PDFs yielded 14 fully correct automatic results and six appropriate reviews.
The fixture mapper changed no automatic decisions. A live model's effect on
review effort remains unknown.

## From PDF to chart

```mermaid
flowchart TD
  A[Authenticated PDF upload] --> B[Private MongoDB job and bytes]
  B --> C[Worker claims lease]
  C --> D[Poppler words and page rectangles]
  D --> E[Header intervals and source rows]
  E --> F[Atomic publication]
  F --> G[Replay owner revisions]
  G --> H[Resolve aliases, units and dates]
  H --> I[Reconcile samples per owner]
  I --> J[Compatible ordered deltas]
  I --> K[Review with reasons and source crop]
  K -->|Explicit consent| L[Optional token proposal]
  L --> K
  K -->|Verified correction or rejection| G
```

The shared release file `server/src/release.json` selects four views, one
API prefix, the extraction worker and pipeline version. The active entry points
are `client/src/main.tsx` and `server/src/index.ts`. No parked controllers,
reminder jobs, browser bridge, Gemini health probe or embeddings participate.
The server verifies Firebase ID tokens and scopes reads, crops, exports,
suggestions and writes to the verified owner. Never use the parked development
auth fallback with real records.

The unique key is owner, SHA-256 digest and pipeline version. A single document
contains the private file (up to 5 MiB), job and review journal. A child process
claims work for 60 seconds. Only a matching lease can publish. Rows are staged
in memory and published together in one conditional MongoDB update. This
replaces per-row database staging for these small reports. The serialized
extraction has a 4 MiB limit. Workers retry caught processing failures up to
three attempts. A crash leaves an expiring lease. The supervisor replaces a
worker that exits. Unreadable files and unsupported tables retain the original.

The read path applies the latest revision to each immutable source row and
recomputes comparisons. The journal records prior version, actor, timestamp,
reason and field snapshots. A stale write gets HTTP 409. Review cannot accept
missing units or invalid dates. Equal repeats preserve source-specific conversion
rules. Conflicts remain outside deltas. Independent same-day draws interrupt
ordering because only day precision is supported.

Legacy lab rows remain unverified and readable. Owner-authorized reprocessing
of a local PDF under server/uploads creates a separate job. Missing and remote
originals require re-upload. The integration test compares the original MongoDB
record before and after import, allowing the prior reader to use it unchanged.
No production cutover, rollback deployment or data migration was performed.

## Optional mapping

Leave `AI_MODE=disabled` for ordinary operation. To test a compatible endpoint,
set these variables in the server process only.

```dotenv
AI_MODE=openai
AI_BASE_URL=http://127.0.0.1:8000/v1
AI_MODEL=example-model
AI_OUTPUT_MODE=json_text
AI_TIMEOUT_MS=15000
```

Hosted endpoints require HTTPS and a server-side `AI_API_KEY`. Loopback permits
HTTP and an optional key. The adapter appends /chat/completions exactly once.
Use `json_schema` only if the endpoint supports it. Both modes validate the
reply locally. Token IDs must come from the permitted row, cover it in order
and never repeat. A null mapping abstains. This layout gets dates from metadata,
so the date ID list must be empty. A response cut short or malformed is rejected.
The deadline covers at most three attempts, with jitter and Retry-After handling.
No redirects or provider fallback are allowed.

Mapping is offered for extracted review rows after per-request consent. The
payload contains the first three headers and corresponding row tokens with
coordinates. The full file, owner metadata and previous and range columns are
excluded. Text in those cells can still be sensitive. Unsupported pages with
no extracted rows are never sent. Suggestions are ephemeral. Only an explicit
owner edit goes into the journal and the deterministic checks run again.

## Frozen evaluation

Commit `b644301` fixed the generator, labels and 60 SHA-256 hashes before parser
expansion. In server/, `npm run --silent benchmark` recreates the PDFs, checks
every hash and runs the three variants. See [raw scores and error IDs](../server/benchmark/results.json).
Each family has its own owner and sample IDs. A–C are development layouts, D
is tuning, and E–F are held out by layout. Ten printed measurement scenarios
repeat across families. This tests layout variation much more than diversity of
patient histories. The developer could see the generator and labels. There was
no independent blinded clinical assessment.

The PDFs vary fonts, column positions, optional columns, range and previous
column order, decimal separators, page breaks and missing units. The core
Test, Result and Unit headers stay in order. Each PDF has one measurement.
Rendered rows from all six families were inspected against the gold labels.
The evaluator checks source identity, page, vertical position, highlighted
words, raw label and cells, sample, date, specimen, test, comparator, canonical
value and unit. Timings use nearest-rank p95 for local extraction and processing,
excluding file generation, storage, network services and human review.

| Locked variant | Correct / accepted | Correct / eligible | Review | Sources resolved | p95 ms |
|---|---:|---:|---:|---:|---:|
| Printed label + parseFloat | 2/18 | 2/14 | 0/20 | 18/18 | 25.73 |
| Rules | 14/14 | 14/14 | 6/20 | 14/14 | 18.18 |
| Rules + fixture | 14/14 | 14/14 | 6/20 | 14/14 | 19.22 |

A second run reproduced all counts and error IDs. Its locked p95 values were
11.51, 11.64 and 14.81 ms respectively. Timing differences on 20 PDFs are
too small a sample for a speed claim. Each layout A through F had seven
correct accepted rows, three correct reviews and zero rules errors. Each
printed baseline family had nine mismatches including a silently skipped
bound. The baseline uses the same positioned parser, lowercases the printed
label and parses the value directly. It measures canonical tuple recovery,
not the extraction accuracy of any previous LLM.

**Example failure.** E2 prints HGB 13,5 g/dL. The baseline reads 13 and
retains the alias. The rules resolve hemoglobin and 13.5. E5 and F5 omit
units, E6 and F6 contain HbA1c, and E7 and F7 contain a bound. The rules
withhold all six. A header with Previous before Result remains unsupported
in a separate regression test. Scans, handwriting, unfamiliar headings,
timestamps and ambiguous thousands separators still need separate evaluation.

On this set, accepted precision and automatic recall both reached 100%, above
the proposed 99% and 80% thresholds. All accepted sources resolved. The
duplicate, conflicting-sample, incompatible-unit and mixed-owner tests observed
zero unsafe merges. These results do not establish clinical accuracy.

The local mapper produced six pending suggestions on the locked set. It uses
positions without a trained model. Neither it nor the baseline incurred provider
charges. No live provider, direct model baseline, human review time, post-review
accuracy or hosted pricing was measured. The single synthetic edit demonstrated
replay only. To repeat the suggestion arm with an explicitly configured server
endpoint, run `npm run --silent benchmark -- --live-synthetic` in server/.
This sends minimized synthetic review cells and can incur provider charges.

## Verification

From the repository root, with local MongoDB on port 27017 and dependencies installed:

```sh
(cd server && npm run build && npm run labs:check && npm test && npm run integration)
(cd client && node_modules/.bin/eslint src/main.tsx src/labs/LabApp.tsx && npm run build)
(cd server && npm run --silent labs && npm run --silent benchmark)
```

Both builds, the lab and benchmark type checks, and targeted client lint passed.
All 16 unit and HTTP contract tests and all three MongoDB integration tests
passed without skips. The two loopback HTTP fixtures used distinct model names,
authentication settings and response modes. Tests covered invalid credentials,
unknown IDs, malformed and truncated replies, timeout, retry limits and zero
disabled calls. A separate process exited after claiming a job. The test
advanced lease expiry, restarted processing and checked identical results on
replay. Six simultaneous uploads produced one job.

A browser smoke check used synthetic authentication and a local test database.
It covered a parked link, four uploads, the March delta, the February crop,
the April correction and its recomputed delta. Live Google sign-in remains
unverified. The release is a development prototype. Larger libraries will need
pagination, bounded revision storage and more testing of PDF resource limits
before handling real records.
