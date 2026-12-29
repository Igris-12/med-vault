import { createHash, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ObjectId, Binary, type Db } from 'mongodb';
import release from '../release.json' with { type: 'json' };
import { extract, type Extraction, type Row } from './pdf.js';
import { compare } from './timeline.js';

const version = release.pipeline;
export const fields = ['label', 'result', 'unit', 'sampleId', 'collected', 'specimen'] as const;
type Values = Pick<Row, (typeof fields)[number]>;
const snapshot = (row: Row) => Object.fromEntries(fields.map((key) => [key, row[key]])) as Values;
interface Revision {
  actor: string;
  at: Date;
  prior: number;
  sourceRowId: string;
  action: 'accept' | 'correct' | 'reject';
  before: Values;
  after: Values;
  reason: string;
}
interface Job {
  ownerId: string;
  version: string;
  digest: string;
  file: Binary;
  name: string;
  created: Date;
  state: 'queued' | 'running' | 'done' | 'failed';
  lease?: string;
  expires?: Date;
  extraction?: Extraction;
  revision: number;
  history: Revision[];
  attempts: number;
}

export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export class LabStore {
  readonly jobs;
  constructor(readonly db: Db) {
    this.jobs = db.collection<Job>('lab_jobs');
  }
  async init() {
    await this.jobs.createIndex({ ownerId: 1, version: 1, digest: 1 }, { unique: true });
    await this.jobs.createIndex({ version: 1, state: 1, expires: 1 });
  }
  async upload(ownerId: string, name: string, data: Buffer) {
    if (data.length > 5 * 1024 * 1024 || !data.subarray(0, 5).equals(Buffer.from('%PDF-')))
      throw new Problem(400, 'Expected a PDF up to 5 MiB');
    const digest = createHash('sha256').update(data).digest('hex');
    const key = { ownerId, version, digest };
    const inserted = await this.jobs.updateOne(
      key,
      {
        $setOnInsert: {
          ...key,
          file: new Binary(data),
          name: name.slice(0, 160),
          created: new Date(),
          state: 'queued',
          attempts: 0,
          revision: 0,
          history: [],
        },
      },
      { upsert: true },
    );
    return { digest, duplicate: !inserted.upsertedCount };
  }

  async claim(now = new Date()) {
    return this.jobs.findOneAndUpdate(
      { version, $or: [{ state: 'queued' }, { state: 'running', expires: { $lte: now } }] },
      {
        $set: { state: 'running', lease: randomUUID(), expires: new Date(now.getTime() + 60000) },
        $inc: { attempts: 1 },
      },
      { sort: { created: 1 }, returnDocument: 'after' },
    );
  }
  async runOne() {
    const job = await this.claim();
    if (!job) return false;
    const guard = { _id: job._id, state: 'running' as const, lease: job.lease };
    try {
      const extraction = extract(job.ownerId, job.digest, Buffer.from(job.file.buffer));
      if (Buffer.byteLength(JSON.stringify(extraction)) > 4 * 1024 * 1024)
        throw Error('Extraction limit');
      // One bounded document is the publication boundary. No partial rows are visible.
      await this.jobs.updateOne(guard, {
        $set: { state: 'done', extraction },
        $unset: { expires: 1, lease: 1 },
      });
    } catch {
      await this.jobs.updateOne(guard, {
        $set: { state: job.attempts >= 3 ? 'failed' : 'queued' },
        $unset: { expires: 1, lease: 1 },
      });
    }
    return true;
  }

  async reprocess(ownerId: string, id: string) {
    if (!ObjectId.isValid(id)) throw new Problem(404, 'Record unavailable');
    const original = await this.db
      .collection('documents')
      .findOne({ _id: new ObjectId(id), userId: ownerId });
    if (!original) throw new Problem(404, 'Record unavailable');
    const missing = new Problem(422, 'Local PDF unavailable. Upload the original PDF to reprocess.');
    if (
      typeof original.filePath !== 'string' ||
      dirname(resolve(original.filePath)) !== resolve('uploads')
    )
      throw missing;
    const file = await open(
      original.filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch(() => {
      throw missing;
    });
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw missing;
      return await this.upload(ownerId, original.filename, await file.readFile());
    } finally {
      await file.close();
    }
  }

  async get(ownerId: string, digest: string) {
    const job = await this.jobs.findOne({ ownerId, version, digest });
    if (!job) throw new Problem(404, 'Report unavailable');
    return job;
  }
  async view(ownerId: string) {
    const jobs = await this.jobs
      .find({ ownerId, version }, { projection: { file: 0 } })
      .sort({ created: -1 })
      .toArray();
    const rows: Row[] = [];
    const reports = jobs.map((job) => {
      const records = (job.state === 'done' ? (job.extraction?.rows ?? []) : []).map((original) => {
        const history = job.history.filter((h) => h.sourceRowId === original.sourceRowId);
        const edit = history.at(-1);
        const current = edit ? { ...original, ...edit.after, issues: [] } : original;
        if (edit?.action !== 'reject') rows.push(current);
        return { original, current, history, rejected: edit?.action === 'reject' };
      });
      return {
        digest: job.digest,
        name: job.name,
        state: job.state,
        revision: job.revision,
        records,
        unsupported: job.extraction?.unsupported ?? [],
      };
    });
    // Old AI rows have no evidence. Preserve the read path without feeding them to compare().
    const legacy = await this.db
      .collection('documents')
      .find(
        { userId: ownerId },
        { projection: { filename: 1, documentDate: 1, labValues: 1, documentType: 1 } },
      )
      .toArray();
    return { reports, legacy, ...compare(rows) };
  }

  async edit(ownerId: string, digest: string, input: unknown) {
    if (!input || typeof input !== 'object') throw new Problem(400, 'Invalid review');
    const { sourceRowId, revision, action, changes, reason } = input as Record<string, unknown>;
    if (
      (action !== 'correct' && action !== 'reject' && action !== 'accept') ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      reason.length > 500
    )
      throw new Problem(400, 'Choose an action and supply a reason');
    const job = await this.get(ownerId, digest);
    const row = job.extraction?.rows.find((r) => r.sourceRowId === sourceRowId);
    if (!row || job.state !== 'done') throw new Problem(404, 'Row unavailable');
    if (job.revision !== revision) throw new Problem(409, 'Reload to see a newer review');
    const prev = job.history.filter((h) => h.sourceRowId === sourceRowId).at(-1);
    const before = prev?.after ?? snapshot(row);
    const after = { ...before };
    if (action === 'correct') {
      if (!changes || typeof changes !== 'object' || Array.isArray(changes))
        throw new Problem(400, 'Missing changes');
      for (const [key, v] of Object.entries(changes)) {
        if (!fields.some((k) => k === key) || typeof v !== 'string' || v.length > 100)
          throw new Problem(400, 'Invalid field');
        after[key as keyof Values] = v.trim();
      }
    }
    if (action !== 'reject') {
      const checked = compare([{ ...row, ...after, issues: [] }]);
      if (checked.review.length) throw new Problem(422, checked.review[0].reasons.join(', '));
    }
    const update = await this.jobs.updateOne(
      { _id: job._id, ownerId, revision, state: 'done' },
      {
        $inc: { revision: 1 },
        $push: {
          history: {
            actor: ownerId,
            prior: revision,
            at: new Date(),
            before,
            after,
            action,
            reason,
            sourceRowId: row.sourceRowId,
          },
        },
      },
    );
    if (!update.modifiedCount) throw new Problem(409, 'Concurrent update');
  }
}
