import type { Row, Token } from '../labs/pdf.js';

export type Input = { header: Token[]; row: Token[] };
export const keys = ['label', 'result', 'unit', 'date'] as const;
export type Mapping = Record<(typeof keys)[number], string[]>;
export interface RowMapper {
  map(input: Input): Promise<Mapping | null>;
}

export const disabled: RowMapper = {
  async map() {
    return null;
  },
};
export function fixture(propose: (input: Input) => unknown): RowMapper {
  return {
    async map(input) {
      return validate(input, propose(input));
    },
  };
}

// Never send the file, file ID, patient, metadata, ranges or historical values.
export function permitted(row: Row): Input {
  const header = row.header.slice(0, 3);
  const end = (row.header[3]?.box[0] ?? 600) - 5;
  return { header, row: row.tokens.filter((t) => t.box[2] <= end) };
}
export function validate(input: Input, value: unknown): Mapping | null {
  if (value === null) return null;
  const invalid = () => {
    throw Error('Invalid token mapping');
  };
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length
  )
    return invalid();
  const fields = value as Mapping;
  const seen = new Set<string>();
  for (const key of keys) {
    const ids = fields[key];
    if (!Array.isArray(ids)) return invalid();
    let last = -1;
    for (const id of ids) {
      const index = input.row.findIndex((t) => t.id === id);
      if (typeof id !== 'string' || index <= last || seen.has(id)) return invalid();
      seen.add(id);
      last = index;
    }
  }
  // The supported tables supply dates outside the row. No date may be synthesized.
  if (
    fields.date.length ||
    !fields.label.length ||
    !fields.result.length ||
    seen.size !== input.row.length
  )
    return invalid();
  if (keys.flatMap((k) => fields[k]).some((id, i) => id !== input.row[i].id)) return invalid();
  return fields;
}

export async function suggest(row: Row, mapper: RowMapper) {
  const input = permitted(row);
  if (input.row.length > 16 || input.row.some((t) => t.text.length > 64))
    throw Error('Row too large for mapping');
  const ids = validate(input, await mapper.map(structuredClone(input)));
  if (!ids) return null;
  const text = (list: string[]) => list.map((id) => input.row.find((t) => t.id === id)!.text).join(' ');
  const result = text(ids.result);
  if (!/^(?:[<>]=?|[≤≥=])?\s*\d+(?:[.,]\d+)?$/.test(result)) throw Error('Invalid mapped result');
  // A proposal must preserve the entire printed result, including a separate bound.
  if ((row.result && result !== row.result) || /[<>≤≥=]$/.test(text(ids.label)))
    throw Error('Invalid mapped result');
  return { status: 'review', ids, label: text(ids.label), result, unit: text(ids.unit) };
}
