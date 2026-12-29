import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extract } from '../src/labs/pdf.js';
import { compare, baseline } from '../src/labs/timeline.js';
import { report, type Report } from './report.js';

const fixture = (name: string) => readFileSync('test/fixtures/' + name);
const files = ['jan.pdf', 'feb.pdf', 'mar.pdf', 'apr.pdf'];
const reports = files.map((name) => extract('a', name, fixture(name)));
const rows = reports.flatMap((r) => r.rows);
const [jan, feb, mar] = rows;
async function parse(input: Partial<Report>) {
  const bytes = await report({
    sample: 'X',
    collected: '2026-03-15',
    rows: [['Hb', '14', 'g/dL']],
    ...input,
  });
  return extract('a', 'extra', bytes);
}

test('independent four-report gold labels including dates, sources and exact deltas', () => {
  assert.deepEqual(
    reports.map((r) => [r.rows.length, r.unsupported.length]),
    files.map(() => [1, 0]),
  );
  const { points, review } = compare([...rows].reverse());
  const actual = [...points, ...review].map((o) => ({
    file: o.row.documentId,
    page: o.row.page,
    sample: o.sampleId,
    collected: o.collected,
    specimen: o.specimen,
    label: o.row.label,
    result: o.row.result,
    unit: o.row.unit,
    range: o.row.reference,
    test: o.testId,
    comparator: o.comparator,
    canonical: o.value,
    canonicalUnit: o.unit,
    delta: o.status === 'accepted' ? o.delta : null,
    status: o.status,
    reasons: o.reasons,
  }));
  assert.deepEqual(actual, JSON.parse(fixture('gold.json').toString()));
  assert.equal(points[1].conversion, 'divide by 10');
  assert.equal(review[0].row.previous, '135');
});

test('source IDs resolve to stable positioned words, header and full row', () => {
  for (const row of rows) {
    assert.deepEqual(extract('a', row.documentId, fixture(row.documentId)).rows[0], row);
    assert.deepEqual(
      row.header.map((t) => t.text),
      ['Test', 'Result', 'Unit', 'Previous', 'Reference'],
    );
    assert.ok(row.box[0] === 48 && row.box[1] === 196 && row.box[2] > 500 && row.box[3] < 210);
    const [left, top, right, bottom] = row.highlight!;
    assert.ok(left === 218 && top === 196 && right < 392 && bottom > top);
    assert.deepEqual(
      row.tokens.filter((t) => t.box[0] >= left && t.box[2] <= right).map((t) => t.text),
      [row.result, row.unit].filter(Boolean),
    );
  }
});

test('legacy grouping splits aliases and admits April', () => {
  assert.deepEqual(baseline(rows), [
    { label: 'Hb', values: [13.2, 134] },
    { label: 'Hemoglobin', values: [132] },
    { label: 'HGB', values: [13.5] },
  ]);
});

test('reject HbA1c, invalid numeric suffixes, bounds and conflicting units', async () => {
  const input = await parse({
    rows: [
      ['HbA1c', '5', '%'],
      ['Hb', '13junk', 'g/dL'],
      ['Hb', '<5', 'g/dL'],
      ['Hb', '12', 'mg/dL'],
      ['Hb', '12', 'g/L g/dL'],
    ],
  });
  for (const [i, reason] of [
    'unknown-test',
    'invalid-result',
    'bounded-result',
    'incompatible-unit',
    'incompatible-unit',
  ].entries()) {
    const { points, review } = compare([input.rows[i]]);
    assert.equal(points.length, 0);
    assert.deepEqual(review[0].reasons, [reason]);
    if (i === 2) assert.equal(review[0].comparator, '<');
  }
});

test('approved aliases and conversions are specific to each measurement', async () => {
  const input = await parse({
    rows: [
      ['hCt', '0.430', 'L/L'],
      ['Platelet count', '210', '10^9/L'],
      ['hb', '132.00', 'g/L'],
    ],
  });
  const { points, review } = compare(input.rows);
  assert.deepEqual(review, []);
  assert.deepEqual(
    points.map((p) => [p.testId, p.value, p.unit, p.delta]),
    [
      ['hematocrit', '43', '%', null],
      ['platelets', '210', '10^9/L', null],
      ['hemoglobin', '13.2', 'g/dL', null],
    ],
  );
  assert.equal(points[2].row.result, '132.00');
});

test('owner scoped file deduplication, no cross-owner delta', () => {
  const copy = extract('a', 'copy', fixture('feb.pdf')).rows;
  const other = extract('b', 'other', fixture('feb.pdf')).rows;
  const { points } = compare([jan, feb, ...copy, ...other]);
  assert.equal(points.length, 3);
  assert.equal(points.find((p) => p.row.ownerId === 'b')?.delta, null);
  assert.ok(points.every((p) => p.sources.length === 1));
});

test('same draw with equal converted results retains evidence, conflicts quarantine both', async () => {
  const draw = { sample: 'S02', collected: '2026-02-11' };
  const same = await parse({ ...draw, rows: [['Hb', '13.20', 'g/dL']] });
  const merged = compare([feb, ...same.rows]);
  assert.equal(merged.points.length, 1);
  assert.equal(merged.points[0].sources.length, 2);
  assert.deepEqual(
    merged.points[0].sources.map((s) => s.conversion),
    ['divide by 10', 'identity'],
  );
  const conflict = compare([feb, ...(await parse(draw)).rows]);
  assert.deepEqual(conflict.points, []);
  assert.deepEqual(
    conflict.review.map((o) => o.reasons),
    [['sample-conflict'], ['sample-conflict']],
  );
});

test('independent same-day samples cannot be ordered by sample ID', async () => {
  const other = await parse({ collected: '2026-02-11' });
  const { points } = compare([jan, feb, ...other.rows, mar]);
  assert.deepEqual(
    points.map((p) => p.delta),
    [null, null, null, null],
  );
});

test('ambiguous dates, invalid calendar days, missing specimen or sample require review', async () => {
  for (const input of [
    { collected: '03/04/26' },
    { collected: '2026-02-30' },
    { specimen: '' },
    { sample: '' },
  ]) {
    const { review, points } = compare((await parse(input)).rows);
    assert.equal(points.length, 0);
    assert.ok(review[0].reasons.length);
  }
});

test('never borrow previous values or ranges, or trust shifted cells', async () => {
  const missing = await parse({ rows: [['Hb', '', 'g/dL', '13', '12-16']] });
  assert.deepEqual(compare(missing.rows).review[0].reasons, ['invalid-result']);
  const shifted = await parse({ positions: [48, 265, 300] });
  assert.ok(compare(shifted.rows).review[0].reasons.includes('ambiguous-column'));
});

test('broken PDF and reordered columns return explicit unsupported states', async () => {
  assert.equal(
    extract('a', 'broken', Buffer.from('broken')).unsupported[0].reason,
    'pdf-extraction-failed',
  );
  const reordered = await parse({ headers: ['Test', 'Previous', 'Unit', 'Result', 'Reference'] });
  assert.deepEqual(reordered.rows, []);
  assert.equal(reordered.unsupported[0].reason, 'unsupported-table');
});

test('page rotation yields the same display-space evidence', async () => {
  const normal = (await parse({})).rows[0];
  const rotated = (await parse({ rotated: true })).rows[0];
  assert.deepEqual(rotated.box, normal.box);
  assert.deepEqual(rotated.highlight, normal.highlight);
});

test('exact signed delta at the supported precision limit', async () => {
  const later = await parse({ rows: [['Hb', '134.99999999', 'g/L']] });
  const { points } = compare([mar, ...later.rows]);
  assert.equal(points[1].delta, '-0.000000001');
});
