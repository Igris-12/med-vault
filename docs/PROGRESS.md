# Milestone 1 • Offline lab timeline

Run from the checkout root with server dependencies installed and Poppler's
`pdftotext` with TSV support on PATH (Debian package `poppler-utils`).
Tested with Node 24.22.3 and Poppler 25.03.0. A fresh dependency install uses
`cd server && npm ci --legacy-peer-deps --replace-registry-host=always`.
The following demo and checks run offline without credentials, AI or MongoDB.

```sh
cd server
npm run --silent labs
npm test
npm run labs:check
npm run build
```

The CLI prints the baseline, timeline, review queue and unsupported pages as JSON.
The four PDFs in `server/test/fixtures` are synthetic. From `server/`,
`npm run labs:fixtures` regenerates only the PDFs using PDFKit. All four SHA-256
digests were unchanged after regeneration. The hand-written `gold.json` is read
only by tests. We selected 2026 and whole blood for the worked example.

## Results

The baseline replays the name grouping and numeric parsing in `getAnomalies`
on the same extracted rows. It produces three groups, Hb [13.2, 134],
Hemoglobin [132] and HGB [13.5]. The only pair includes a missing unit.
This isolates grouping behavior without running legacy inference.

| Collection | Source | Printed | Canonical g/dL | Delta g/dL |
|---|---|---|---|---|
| Jan 03 | jan.pdf p1 | Hb 13.2 g/dL | 13.2 | — |
| Feb 11 | feb.pdf p2 | Hemoglobin 132 g/L | 13.2 | 0 |
| Mar 14 | mar.pdf p1 | HGB 13.5 g/dL | 13.5 | +0.3 |
| Apr 09 | apr.pdf p1 | Hb 134 | Review, missing unit | — |

Three of three accepted tuples matched the labels. All three unambiguous rows
were accepted. One of four went to review. All four source rows matched the
rendered pages on visual inspection. These are regression cases for one layout.
The 60-report benchmark and clinical validation remain outstanding.

To inspect February from `server/`, run
`pdftoppm -f 2 -singlefile -r 100 -x 54 -y 225 -W 710 -H 75 -png test/fixtures/feb.pdf /tmp/feb`.
Open `/tmp/feb.png` and compare the result and unit with the adjacent previous
and reference columns. CLI rectangles use [left, top, right, bottom] in points
from the displayed top-left at 72 dpi. Multiply by render DPI / 72 for pixels.

## Implementation and limits

PDF bytes → positioned words → overlapping lines → header intervals → source rows
→ versioned whole-blood rules → sample reconciliation → ordered deltas.

- `server/src/labs/pdf.ts` runs Poppler synchronously for the CLI only. It
  retains metadata, header and row tokens, digest, page and result highlight.
  The parser expects one five-column layout with fixed anchors and ISO collection
  days. A missing table or unreadable page is unsupported. Page zero denotes
  file-level failure. There is no OCR. Use trusted synthetic inputs only.
- `timeline.ts` compares approved aliases for hemoglobin, hematocrit and platelet
  count. It accepts nonnegative dot decimals up to 12 integer and 8 fractional
  digits and uses integer billionths for conversions and subtraction. Bounds,
  uncertain columns and unknown units require review. No clinical interpretation.
- The caller supplies the owner. Repeated files collapse within that owner.
  Equivalent sample results from distinct reports keep their sources. Conflicting
  values for the same test, specimen, sample and day go to review together.
  Independent same-day draws remain separate and interrupt delta calculation.
  A day is the finest supported collection precision.

## Milestone 1 checks

13 tests passed, none skipped. The server build and lab/test type check passed.
From the repository root, `cd client && npm run build` remains blocked by existing
errors in `src/api/records.ts` (unused getAuthToken and undefined USE_MOCK_DATA)
and `src/main.tsx` (unsupported SocketProvider userId prop).

## Milestones 2–4

The active client and API now use the lab workflow. The build errors above
were resolved while parking the legacy entry points. MongoDB recovery,
private evidence access, review replay and optional mapping are covered by
integration and contract tests. The frozen layout benchmark ran twice with
identical counts. See [results, limitations and commands](RESULTS.md).

Next validation work should use independently supplied layouts and varied
histories, test real sign-in and measure review effort before enabling remote
mapping. Keep the default offline processing path.
