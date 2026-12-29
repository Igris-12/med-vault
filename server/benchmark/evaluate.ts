import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extract, type Row } from '../src/labs/pdf.js';
import { compare } from '../src/labs/timeline.js';
import { fixture, suggest } from '../src/ai/mapper.js';
import { configured } from '../src/ai/openai.js';
import gold from './gold.json' with { type: 'json' };

const hashes = new Map(
  readFileSync('benchmark/SHA256SUMS', 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [hash, file] = line.split('  ');
      return [file, hash];
    }),
);
assert.equal(hashes.size, 60);
assert.equal(gold.rows.length, 10);
assert.equal(Object.values(gold.splits).join(''), 'ABCDEF');
// A local mapping stub exercises the proposal path without a model or gold access.
const stub = fixture(({ header, row }) => {
  const label = row.filter((t) => t.box[0] < header[1].box[0] - 5).map((t) => t.id);
  const result = row.filter((t) => Math.abs(t.box[0] - header[1].box[0]) < 5).map((t) => t.id);
  const unit = row.filter((t) => t.box[0] >= header[2].box[0] - 5).map((t) => t.id);
  return { label, result, unit, date: [] };
});
const live = process.argv.includes('--live-synthetic');
if (live) assert.equal(process.env.AI_MODE, 'openai');
const mapper = live ? configured() : stub;
const variants = ['printed', 'rules', live ? 'rules+endpoint' : 'rules+fixture'];
const p95 = (values: number[]) =>
  Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1].toFixed(2));
const results = [];
for (const variant of variants) {
  for (const [split, families] of Object.entries(gold.splits)) {
    const times: number[] = [];
    const metrics = {
      reports: 0,
      eligible: 0,
      accepted: 0,
      correct: 0,
      review: 0,
      unsupported: 0,
      sourceMatches: 0,
      proposals: 0,
      mapperErrors: 0,
    };
    const errors: string[] = [];
    for (const family of families) {
      const history: Row[] = [];
      for (const [index, expected] of gold.rows.entries()) {
        const [day, page, label, result, unit, testOrReason, comparator, value, canonicalUnit] =
          expected;
        const eligible = expected.length === 9;
        const id = family + index,
          file = id + '.pdf';
        const bytes = readFileSync('benchmark/pdfs/' + file);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), hashes.get(file));
        metrics.reports++;
        if (eligible) metrics.eligible++;
        const start = performance.now();
        const { rows, unsupported } = extract(family, file, bytes);
        history.push(...rows);
        const direct = variant === 'printed';
        const { points, review } = direct ? { points: [], review: [] } : compare(rows);
        if (variant.startsWith('rules+')) {
          for (const o of review) {
            try {
              if (await suggest(o.row, mapper)) metrics.proposals++;
            } catch {
              metrics.mapperErrors++;
            }
          }
        }
        const row = rows[0];
        const printed = direct && row ? parseFloat(row.result) : NaN;
        const accepted = direct ? Number(Number.isFinite(printed)) : points.length;
        times.push(performance.now() - start);
        metrics.accepted += accepted;
        metrics.review += review.length;
        metrics.unsupported += Number(unsupported.length > 0);
        const source =
          rows.length === 1 &&
          row.documentId === file &&
          row.ownerId === family &&
          row.digest === hashes.get(file) &&
          row.page === page &&
          row.sampleId === id &&
          row.collected === '2026-' + day &&
          row.specimen.toLowerCase() === gold.specimen &&
          row.label === label &&
          row.result === result &&
          row.unit === unit &&
          Math.abs(row.box[1] - (186 + 8 * 'ABCDEF'.indexOf(family))) < 2 &&
          row.highlight &&
          row.highlight[0] > row.box[0] &&
          row.highlight[2] <= row.box[2] &&
          row.tokens
            .filter((t) => t.box[0] >= row.highlight![0] && t.box[2] <= row.highlight![2])
            .map((t) => t.text)
            .join(' ') === [result, unit].filter(Boolean).join(' ');
        if (source && accepted) metrics.sourceMatches++;
        const actual =
          direct && row
            ? {
                testId: row.label.toLowerCase(),
                comparator: '=',
                value: String(printed),
                unit: row.unit,
              }
            : points[0];
        if (
          eligible &&
          source &&
          accepted === 1 &&
          actual?.testId === testOrReason &&
          actual.comparator === comparator &&
          actual.value === value &&
          actual.unit === canonicalUnit
        )
          metrics.correct++;
        else if (eligible || accepted || !source || !review[0]?.reasons.includes(String(testOrReason)))
          errors.push(id);
      }
      if (variant !== 'printed') {
        const combined = compare(history);
        assert.equal(
          combined.points.length,
          history.flatMap((r) => compare([r]).points).length,
          'Unexpected merge',
        );
      }
    }
    const precision = metrics.correct / (metrics.accepted || 1),
      recall = metrics.correct / metrics.eligible;
    results.push({
      variant,
      split,
      ...metrics,
      precision,
      recall,
      reviewRate: metrics.review / metrics.reports,
      p95ms: p95(times),
      errors,
    });
    if (
      split === 'locked' &&
      !variant.startsWith('printed') &&
      (precision < 0.99 ||
        recall < 0.8 ||
        metrics.sourceMatches !== metrics.accepted ||
        metrics.mapperErrors)
    )
      process.exitCode = 1;
  }
}
console.log(JSON.stringify(results, null, 2));
