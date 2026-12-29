import release from '../release.json' with { type: 'json' };
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export type Box = [left: number, top: number, right: number, bottom: number];
export type Token = { id: string; text: string; box: Box };
export interface Source {
  ownerId: string;
  documentId: string;
  digest: string;
  page: number;
  parserVersion: string;
}
export interface Row extends Source {
  sourceRowId: string;
  box: Box;
  highlight?: Box;
  rawText: string;
  tokens: Token[];
  header: Token[];
  context: Token[];
  sampleId: string;
  collected: string;
  specimen: string;
  label: string;
  result: string;
  unit: string;
  previous: string;
  reference: string;
  issues: string[];
}
export interface Extraction {
  rows: Row[];
  unsupported: (Source & { reason: string })[];
}

function bounds(tokens: Token[]): Box {
  return [
    Math.min(...tokens.map((t) => t.box[0])),
    Math.min(...tokens.map((t) => t.box[1])),
    Math.max(...tokens.map((t) => t.box[2])),
    Math.max(...tokens.map((t) => t.box[3])),
  ];
}
const join = (tokens: Token[]) => tokens.map((t) => t.text).join(' ');

function lines(tokens: Token[]) {
  const groups: Token[][] = [];
  for (const token of tokens.sort((a, b) => a.box[1] - b.box[1])) {
    const last = groups.at(-1);
    const [, top, , bottom] = token.box;
    // Require at least half of both vertical spans to overlap the line anchor.
    const anchor = last?.[0].box;
    if (
      last &&
      anchor &&
      Math.min(bottom, anchor[3]) - top >= Math.max(bottom - top, anchor[3] - anchor[1]) / 2
    )
      last.push(token);
    else groups.push([token]);
  }
  return groups.map((group) => group.sort((a, b) => a.box[0] - b.box[0]));
}

function table(source: Source, tokens: Token[], out: Extraction) {
  const groups = lines(tokens);
  if (groups.length === 1 && join(groups[0]) === 'Synthetic report cover') return;
  // Require the current result first. Optional prior and range columns are named, never inferred.
  const headers = groups.filter((g) => g[0].text === 'Test');
  const header = headers[0];

  if (
    headers.length !== 1 ||
    !/^Test Result Unit( (Previous|Reference)){0,2}$/.test(join(header)) ||
    new Set(header.map((t) => t.text)).size !== header.length ||
    header.some((t, i) => i > 0 && t.box[0] - header[i - 1].box[2] < 10) ||
    groups.at(-1) === header
  ) {
    out.unsupported.push({ ...source, reason: tokens.length ? 'unsupported-table' : 'no-text' });
    return;
  }
  const start = groups.indexOf(header);
  if (groups.length > 250 || start > 20 || tokens.length > 2500) {
    out.unsupported.push({ ...source, reason: 'table-too-large' });
    return;
  }
  const metadata = groups.slice(0, start);
  function field(key: string) {
    const matches = metadata.filter((g) => g[0].text === key);
    return matches.length === 1 ? join(matches[0].slice(1)) : '';
  }
  for (const line of groups.slice(start + 1)) {
    const issues = new Set<string>();
    const cells = header.map(() => [] as Token[]);
    for (const token of line) {
      const [x, , right] = token.box;
      const col = header.filter((h) => x >= h.box[0] - 5).length - 1;
      if (
        col < 0 ||
        right > (header[col + 1]?.box[0] ?? 600) - 5 ||
        (!cells[col].length && Math.abs(x - header[col].box[0]) > 5)
      ) {
        issues.add('ambiguous-column');
        continue;
      }
      cells[col].push(token);
    }
    const [label, result, unit] = cells.map(join);
    const optional = (name: string) => join(cells[header.findIndex((t) => t.text === name)] ?? []);
    const previous = optional('Previous'),
      reference = optional('Reference');
    out.rows.push({
      ...source,
      sourceRowId: JSON.stringify([source.ownerId, source.digest, line[0].id]),
      tokens: line,
      header,
      context: metadata.flat(),
      box: bounds(line),
      rawText: join(line),
      highlight: cells[1].length ? bounds([...cells[1], ...cells[2]]) : undefined,
      sampleId: field('Sample:'),
      collected: field('Collected:'),
      specimen: field('Specimen:'),
      label,
      result,
      unit,
      previous,
      reference,
      issues: [...issues],
    });
  }
}

// Synchronous extraction runs in the isolated worker or offline CLI. Poppler applies page rotation and returns top-left display coordinates.
export function extract(ownerId: string, documentId: string, bytes: Buffer): Extraction {
  if (!ownerId.trim() || !documentId.trim()) throw new Error('Missing source identity');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const source = { ownerId, documentId, digest, parserVersion: release.pipeline };
  const out: Extraction = { rows: [], unsupported: [] };
  const pdf = spawnSync('pdftotext', ['-tsv', '-r', '72', '-enc', 'UTF-8', '-', '-'], {
    input: bytes,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (pdf.error?.message.includes('ENOENT'))
    throw new Error('Install Poppler pdftotext with TSV support');
  if (pdf.status !== 0 || pdf.error) {
    out.unsupported.push({ ...source, page: 0, reason: 'pdf-extraction-failed' });
    return out;
  }
  const pages = new Map<number, Token[]>();
  for (const line of pdf.stdout?.split('\n') ?? []) {
    const fields = line.split('\t');
    const page = Number(fields[1]);
    if (fields[0] === '1') pages.set(page, []);
    if (fields[0] !== '5') continue;
    const [x, y, w, h] = fields.slice(6, 10).map(Number);
    const tokens = pages.get(page)!;
    tokens.push({
      id: page + ':' + tokens.length,
      text: fields.slice(11).join(' '),
      box: [x, y, x + w, y + h].map((v) => Number(v.toFixed(2))) as Box,
    });
  }
  if (!pages.size) {
    out.unsupported.push({ ...source, page: 0, reason: 'pdf-extraction-failed' });
    return out;
  }
  for (const [page, tokens] of pages) {
    if (
      tokens.length > 2500 ||
      tokens.some(
        (t) => t.text.length > 256 || t.box.some((v) => !Number.isFinite(v) || v < 0 || v > 2000),
      )
    )
      out.unsupported.push({ ...source, page, reason: 'unsupported-geometry' });
    else table({ ...source, page }, tokens, out);
  }
  if (!out.rows.length && !out.unsupported.length)
    out.unsupported.push({ ...source, page: 1, reason: 'no-table' });
  return out;
}
