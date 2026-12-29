import type { Row } from './pdf.js';

const identity = { description: 'identity', apply: (v: bigint) => v };
const perDeciliter = { description: 'divide by 10', apply: (v: bigint) => v / 10n };
const percent = { description: 'multiply by 100', apply: (v: bigint) => v * 100n };

const rules = [
  {
    testId: 'hemoglobin',
    type: 'mass-concentration',
    aliases: ['hb', 'hgb', 'hemoglobin'],
    unit: 'g/dL',
    conversions: new Map([
      ['g/dL', identity],
      ['g/L', perDeciliter],
    ]),
  },
  {
    testId: 'hematocrit',
    type: 'volume-fraction',
    aliases: ['hct', 'hematocrit'],
    unit: '%',
    conversions: new Map([
      ['%', identity],
      ['L/L', percent],
    ]),
  },
  {
    testId: 'platelets',
    type: 'number-concentration',
    aliases: ['plt', 'platelets', 'platelet count'],
    unit: '10^9/L',
    conversions: new Map([['10^9/L', identity]]),
  },
];

const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

// Use integer billionths throughout. At most eight printed decimal places plus one division by ten.
const scale = 1_000_000_000n;
function decimal(n: bigint) {
  const magnitude = n < 0n ? -n : n;
  const fraction = (magnitude % scale).toString().padStart(9, '0').replace(/0+$/, '');
  return (n < 0n ? '-' : '') + String(magnitude / scale) + (fraction ? '.' + fraction : '');
}
function scaled(value: string) {
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer + fraction.padEnd(9, '0'));
}

function observe(row: Row) {
  const reasons = [...row.issues];
  const rule = rules.find((r) => r.aliases.includes(normalize(row.label)));
  const specimen = normalize(row.specimen);
  if (!rule) reasons.push('unknown-test');
  if (specimen !== 'whole blood') reasons.push(specimen ? 'unsupported-specimen' : 'missing-specimen');
  if (!/^[A-Za-z0-9_-]+$/.test(row.sampleId)) reasons.push('invalid-sample');
  if (
    !/^\d{4}-\d\d-\d\d$/.test(row.collected) ||
    !Number.isFinite(Date.parse(row.collected)) ||
    new Date(row.collected).toISOString().slice(0, 10) !== row.collected
  )
    reasons.push('invalid-collection-date');

  const match = /^(<=|>=|<|>|=|≤|≥)?\s*(\d{1,12}(?:\.\d{1,8})?)$/.exec(
    // A comma with three trailing digits could be a thousands separator.
    row.result.trim().replace(/^(\d+),(\d{1,2})$/, '$1.$2'),
  );
  const comparator = match ? match[1] || '=' : null;
  if (!match) reasons.push('invalid-result');
  else if (comparator !== '=') reasons.push('bounded-result');
  const conversion = rule?.conversions.get(row.unit);
  if (!row.unit) reasons.push('missing-unit');
  else if (rule && !conversion) reasons.push('incompatible-unit');
  const value = match && conversion ? decimal(conversion.apply(scaled(match[2]))) : null;
  return {
    row,
    reasons,
    testId: rule?.testId,
    measurementType: rule?.type,
    specimen,
    sampleId: row.sampleId,
    collected: row.collected,
    precision: 'day' as const,
    comparator,
    value,
    unit: value === null ? null : rule?.unit,
    ruleVersion: 'whole-blood-v1',
    conversion: conversion?.description ?? null,
  };
}
type Observation = ReturnType<typeof observe>;
type Point = Observation & {
  status: 'accepted';
  sources: (Row & { conversion: string | null })[];
  delta: string | null;
};

function group<T>(rows: T[], key: (r: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(row);
  }
  return groups.values();
}

export function compare(rows: Row[]) {
  // A source ID includes owner, exact file digest and row location.
  const distinct = new Map<string, Row>();
  for (const row of rows) {
    const key = JSON.stringify([row.ownerId, row.sourceRowId]);
    const existing = distinct.get(key);
    if (!existing || row.documentId < existing.documentId) distinct.set(key, row);
  }
  const observations = [...distinct.values()].map(observe);
  const review: (Observation & { status: 'review' })[] = [];
  const points: Point[] = [];
  const seriesKey = (o: Observation) =>
    JSON.stringify([o.row.ownerId, o.testId, o.specimen, o.measurementType]);
  const samples = group(observations, (o) => JSON.stringify([seriesKey(o), o.sampleId, o.collected]));
  for (const sample of samples) {
    const first = sample[0];
    const conflict = sample.some((o) => o.value !== first.value || o.comparator !== first.comparator);
    if (sample.some((o) => o.reasons.length) || conflict) {
      for (const o of sample) {
        const reasons = [...o.reasons];
        if (conflict) reasons.push('sample-conflict');
        else if (!reasons.length) reasons.push('unresolved-repeat');
        review.push({ ...o, reasons, status: 'review' });
      }
    } else {
      points.push({
        ...first,
        status: 'accepted',
        sources: sample.map((o) => ({ ...o.row, conversion: o.conversion })),
        delta: null,
      });
    }
  }
  points.sort((a, b) => a.collected.localeCompare(b.collected) || a.sampleId.localeCompare(b.sampleId));
  for (const series of group(points, seriesKey)) {
    // Date-only draws on the same day have no reliable sequence, even for the next delta.
    let previous: Point | undefined;
    for (const day of group(series, (p) => p.collected)) {
      const current = day.length === 1 ? day[0] : undefined;
      if (previous && current) current.delta = decimal(scaled(current.value!) - scaled(previous.value!));
      previous = current;
    }
  }
  return { points, review };
}

// Replay only the grouping and numeric parsing in recordsController.getAnomalies.
export function baseline(rows: Row[]) {
  return [...group(rows, (r) => r.label)]
    .map((bucket) => ({
      label: bucket[0].label,
      values: bucket.map((r) => parseFloat(r.result)).filter((n) => !Number.isNaN(n)),
    }))
    .filter((bucket) => bucket.values.length);
}
