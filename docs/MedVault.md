# MedVault | A verifiable lab timeline
01 / Product decision

Build one workflow people can check. Upload lab reports, compare the same measurement across time, and open the exact source row behind every point.

## The question for the next demo
“Did this result really change, or did the lab just print it differently?” Answer that question across three synthetic reports, then show what happens when a fourth report is ambiguous. The engineering challenge is deciding which rows belong together, preserving their meaning and explaining every exclusion.

## Cut the active product to four views
| Decision | Scope for the next release |
| Keep | Upload, document library, side-by-side review and a measurement timeline. Keep authentication, private storage and processing status underneath. |
| Replace | Turn the dashboard into a list of reports needing review. Replace generic chat with a test selector and date filter. Use a deterministic comparison with clickable sources. |
| Retire | Remove health scores, AI criticality rankings, generated anomaly warnings and medication advice from the active flow. They add claims the demo cannot substantiate. |
| Park | Diet photos, WhatsApp, voice, support bot, locator, emergency tools, calendar, reminders, prescription automation, graph explorer and doctor portal. Preserve existing records. |
| Defer | Vector search, free-form Q&A, handwriting, image-only scans, clinical interpretation and external integrations. Add a capability only when a measured failure justifies it. |

## The release boundary
Start with text-based PDFs containing a small set of blood count measurements. Support three known table layouts first. Show an explicit unsupported state for unreadable pages. A user can still open the original report when extraction fails.

## How to simplify safely
Use one release configuration for navigation, client routes, server routes and background jobs. Start with the narrow configuration by default. Test direct links and API calls. Remove dead dependencies after checking imports and preserving a rollback path. Avoid a database wipe or a full rewrite.

---
# What the current code misses
02 / Baseline and worked example

The current implementation can store extracted lab rows. It loses information needed to decide whether two values can be compared.

## Four findings from the repository
| Under server/src | Why it matters |
| services/geminiService.ts | One prompt requests lab rows, diagnoses, summaries and a score. JSON.parse followed by a TypeScript cast accepts structurally wrong data. A process-local queue loses pending work on restart. |
| models/Document.ts | Embedded lab values lack page and row coordinates. A document-level date cannot express which sample a row belongs to. |
| controllers/recordsController.ts | getAnomalies uses parseFloat and groups by printed name. It compares numbers without unit conversion. Three rises can trigger a “concerning” message without supporting evidence. |
| services/vectorService.ts | Unequal vector lengths silently score zero. Equal lengths also cannot establish that two models share an embedding space. Exact lab comparisons need no embeddings. |

## A synthetic regression test
| Source | Printed row | Expected decision |
| 03 Jan · p. 1 | Hb   13.2 g/dL | Map the approved alias to hemoglobin. Keep 13.2 g/dL. |
| 11 Feb · p. 2 | Hemoglobin   132 g/L | Apply the approved mass concentration rule. Divide by 10 to get 13.2 g/dL. |
| 14 Mar · p. 1 | HGB   13.5 g/dL | Match the same specimen and test. Show +0.3 g/dL since February. |
| 09 Apr · p. 1 | Hb   134   [unit missing] | Show the original row in review. Never infer the unit from its magnitude. |

## Expected screen
The chart has three points. January and February align. Selecting February opens page 2 with “132 g/L” highlighted and the conversion rule visible. The April row appears separately with a reason. The comparison describes the numbers without assigning clinical meaning.

---
# Build the comparison engine
03 / Extraction and reconciliation

Keep React, Express, TypeScript and MongoDB. Put the logic in a testable server module with no database or AI imports. A worker handles files and persistence.

## 1   Recover the table structure
Extract text tokens with page, rectangle and stable token IDs. Normalize coordinates for page rotation. Group tokens by vertical overlap, detect headers, then assign tokens to column intervals. Preserve the entire row and its header references. Reject uncertain column assignments, especially prior-result and reference-range columns.

## 2   Resolve the measurement
Use a versioned dictionary keyed by normalized label, specimen and measurement type. Begin with hemoglobin, hematocrit and platelet count. Normalize whitespace and case, then require an approved alias. Keep HbA1c distinct from Hb. Use fuzzy matches only to suggest review options.

## 3   Parse and compare deterministically
Parse the complete value into a decimal and optional comparator. Preserve the original precision and printed range. Keep “<5” as a bound outside exact deltas. Convert only through explicit test-specific unit rules. Quarantine conflicting units, ambiguous dates and missing specimen context. Prefer sample collection time. Never substitute upload time.

## 4   Reconcile conflicting reports
Scope exact file digests to the owner. Detect possible repeat observations by sample ID, test and collection time. Preserve both sources. If the same sample has conflicting values, hold both for review. Keep independent same-day draws separate. Compute deltas only between ordered, compatible, accepted observations.

## Persistent records
| Record | Minimum fields |
| Source row | ownerId, documentId, page, tokenIds, bounding box, raw text, parser version |
| Observation | sourceRowId, testId, specimen, sampleId, collection time and precision, comparator, raw and canonical values and units, rule version, status, reason |
| Revision | observationId, prior version, actor, timestamp, original and corrected fields, reason. Recompute the affected series after each accepted change. |

---
# Make the model replaceable
04 / Provider contract

The first three layouts must work with AI disabled. When a layout is unfamiliar, an optional model may propose which existing tokens belong to each column. The server resolves the tokens and validates every candidate.

## One boundary for inference
Define a RowMapper interface in server/src/ai. Its input contains only the permitted header and row tokens. Its output contains token IDs for label, result, unit and date, or an abstention. Keep provider messages, SDK types and credentials inside adapters. Supply disabled, fixture and OpenAI-compatible adapters.

## OpenAI-compatible transport
Configure the server with the following example values. The base URL includes the API version. Append /chat/completions exactly once. Keep the key in server secrets and require it for hosted endpoints.
```
AI_MODE=disabled
AI_BASE_URL=http://127.0.0.1:8000/v1
AI_MODEL=example-model
AI_API_KEY=
AI_OUTPUT_MODE=json_text
AI_TIMEOUT_MS=15000
```
Send model and messages by POST with optional bearer authentication. Read choices[0].message.content. Enable JSON Schema response formatting only for endpoints configured to support it. Validate both modes locally with a strict runtime schema. Reject unknown IDs, reused cells, altered numbers and responses cut short. Keep proposed mappings pending review.

## Failure policy
Set a deadline and cap retries at two for transient failures with jitter and Retry-After handling. Treat invalid credentials, incompatible responses and invalid mappings as explicit errors. Preserve parsed rows and route unresolved rows to review. Never silently resend data to another provider.

## Migration and proof
Replace active imports of aiClient.ts, config/gemini.ts and geminiService.ts, including startup checks in index.ts. Retire ai/server.py and browser sessions once unused. Skip embeddings entirely on this path. If restored, isolate their provider, model, dimension and index version and rebuild on changes.

Run the same contract suite against two local HTTP fixtures with distinct model names and output modes. Verify the request path, authentication, timeouts, malformed replies and zero network calls when disabled. Record live compatibility separately for each tested endpoint.

---
# Make every result reproducible
05 / Reliability and evaluation

A model can propose a mapping. Only a source-backed, validated observation can enter a comparison. Measure both accuracy and how often the system declines to decide.

## Recoverable processing
Persist the uploaded file privately before acknowledging it. Store a MongoDB job keyed by owner, file digest and pipeline version. Claim jobs atomically with an expiring lease. Upsert staged rows by job and source location. Publish one complete revision after validation. A restarted worker must produce the same timeline without duplicates or lost corrections.

## Review and data boundaries
Show the page crop, raw row, proposed mapping and reason together. Let the owner accept, correct or reject. Check ownership on each file, row, revision and export request. Exclude document text and model payloads from logs. Use synthetic data for development. Keep remote processing off by default and require explicit opt-in before sending minimized content.

## Freeze a benchmark before tuning
Create 60 synthetic PDFs across six layout families, ten per family. Use three families for development, one for tuning and two for a locked test. Vary fonts, header order, decimal separators, page breaks, previous-result columns and missing fields. Check expected rows independently against rendered pages. Keep repeated patient histories in one split.

| Proposed release gate | Measurement on held-out data |
| ≥99% accepted precision | Correct accepted tuples / all automatically accepted tuples. Require test, specimen, date, comparator, value, unit and source to match. |
| ≥80% automatic recall | Correct automatically accepted tuples / all unambiguous labelled tuples. Report review rate separately to expose excessive abstention. |
| 100% source resolution | Every displayed point opens the correct page and row. Manually inspect crops against the labels. |
| Zero unsafe merges in suite | Count cross-owner, incompatible-unit, conflicting-sample and duplicate joins. Include worker restart and correction replay tests. |

## Is the model worth keeping?
Compare direct extraction, rules alone and rules plus optional mapping on identical inputs. Report raw counts, errors by layout, review time, p95 latency and cost per report. Separate results before and after human review. These targets are proposed engineering gates. Synthetic performance cannot establish clinical validity.

---
# Implementation order
06 / Delivery and demonstration

Ship each milestone as a working slice. Keep the existing document library readable throughout. Stop expanding scope until the comparison workflow passes its tests.

| Milestone | Work and exit condition |
| 1   Prove the core | Add synthetic PDFs, gold rows and the pure comparison module. Parse a known layout end to end. Reproduce the four-report example from page 2 in an offline test. Record the current grouping baseline. |
| 2   Narrow the app | Disable parked routes and jobs. Add the persistent worker, private source viewer, review queue and timeline. Upload a duplicate and restart a worker during processing. Verify identical results. |
| 3   Remove vendor coupling | Add the optional mapping adapter and contract tests. Remove browser and Google dependencies from the active runtime. Boot and process reports with no AI credentials. Switch endpoints using configuration alone. |
| 4   Measure and decide | Lock the evaluation set. Run all available variants. Publish a failure analysis, measured results and a reproducible demo. Keep model mapping disabled if its benefit does not justify the extra review, cost or latency. |

## Existing data
Treat legacy labValues as unverified. Reprocess from the original file into a separate version when available. If the source is missing, keep the record readable and exclude it from comparisons. Test rollback to the prior read path before enabling the new timeline.

## A three-minute demonstration
1. Disable AI. Upload the January and February reports. Show the apparently different numbers lining up and open the original February row.
2. Add March, then upload March twice. Show the correct delta and a single March point. Add April and show exactly why the system withheld it.
3. Correct a synthetic row, inspect its revision history and rebuild the timeline. Finish with the held-out results, including one failure and what the team learned.

## What to show the judges
Bring the labelled fixtures, one command that reproduces the evaluation, a diagram of the row-to-chart path and a comparison table with AI on and off. The strongest claim is the one the audience can verify by opening a source row and rerunning the test.
