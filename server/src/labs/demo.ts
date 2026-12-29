import { readFileSync } from 'node:fs';
import { extract, type Row } from './pdf.js';
import { baseline, compare } from './timeline.js';

const reports = ['jan', 'feb', 'mar', 'apr'].map((month) => {
  const file = 'test/fixtures/' + month + '.pdf';
  return extract('demo', file, readFileSync(file));
});
const rows = reports.flatMap((report) => report.rows);
const { points, review } = compare(rows);
const evidence = (row: Row) => ({
  file: row.documentId,
  page: row.page,
  raw: row.rawText,
  box: row.box,
  highlight: row.highlight,
  tokenIds: row.tokens.map((t) => t.id),
});
console.log(
  JSON.stringify(
    {
      baseline: baseline(rows),
      timeline: points.map((p) => ({
        date: p.collected,
        test: p.testId,
        value: p.value,
        unit: p.unit,
        delta: p.delta,
        rule: p.ruleVersion,
        conversion: p.conversion,
        sources: p.sources.map(evidence),
      })),
      review: review.map((o) => ({ date: o.collected, reasons: o.reasons, source: evidence(o.row) })),
      unsupported: reports.flatMap((report) => report.unsupported),
    },
    null,
    2,
  ),
);
