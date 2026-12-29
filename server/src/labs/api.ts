import { suggest, disabled, type RowMapper } from '../ai/mapper.js';
import { configured } from '../ai/openai.js';
import express from 'express';
import multer from 'multer';
import cors from 'cors';
import { execFile } from 'node:child_process';
import release from '../release.json' with { type: 'json' };
import { LabStore, Problem } from './store.js';
import type { Row } from './pdf.js';

function crop(bytes: Uint8Array, row: Row) {
  // Render a fixed-width page at bounded resolution. Coordinates are in 72 dpi display points.
  const top = Math.max(0, Math.floor(row.box[1]) - 7);
  return new Promise<Buffer>((resolve, reject) => {
    const process = execFile(
      'pdftoppm',
      [
        '-singlefile',
        '-png',
        '-r',
        '144',
        '-f',
        String(row.page),
        '-x',
        '0',
        '-y',
        String(top * 2),
        '-W',
        '1224',
        '-H',
        String(Math.ceil(row.box[3] - top + 7) * 2),
        '-',
      ],
      { encoding: 'buffer', timeout: 10000, maxBuffer: 2000000 },
      (err, data) => (err ? reject(err) : resolve(data)),
    );
    process.stdin?.on('error', () => {}).end(bytes);
  });
}

export function appFor(
  store: LabStore,
  verify: (token: string) => Promise<string>,
  mapper: RowMapper = configured(),
) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173' }));
  app.get('/api/health', async (_req, res) => {
    await store.db.command({ ping: 1 });
    res.json({ success: true, data: { status: 'ok', dbConnected: true, pipeline: release.pipeline } });
  });
  const api = express.Router();
  app.use(release.api, api);
  api.use(async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const token = req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (token)
      try {
        res.locals.owner = await verify(token);
      } catch {}
    if (!res.locals.owner) return res.sendStatus(401);
    next();
  });
  api.use(express.json({ limit: '12kb' }));
  api.get('/', async (_req, res) =>
    res.json({ ...(await store.view(res.locals.owner)), mapperEnabled: mapper !== disabled }),
  );
  api.post('/:digest/suggest/:index', async (req, res) => {
    if (req.body?.consent !== true || mapper === disabled)
      throw new Problem(403, 'Mapping disabled or consent missing');
    const job = await store.get(res.locals.owner, req.params.digest);
    const row = job.extraction?.rows[Number(req.params.index)];
    if (!row) throw new Problem(404, 'Row unavailable');
    try {
      res.json({ proposal: await suggest(row, mapper) });
    } catch (e) {
      const reason = e instanceof Error ? e.message : '';
      throw new Problem(
        502,
        /^(Mapper (timeout|unavailable|HTTP [0-9]{3})|Invalid token mapping|Incompatible mapper response)$/.test(
          reason,
        )
          ? reason
          : 'Mapping failed',
      );
    }
  });
  api.get('/export', async (_req, res) =>
    res.attachment('labs.json').json(await store.view(res.locals.owner)),
  );
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
  });
  api.post('/', upload.single('file'), async (req, res) => {
    if (!req.file) throw new Problem(400, 'Choose a PDF');
    const result = await store.upload(res.locals.owner, req.file.originalname, req.file.buffer);
    res.status(result.duplicate ? 200 : 202).json(result);
  });
  api.post('/legacy/:id', async (req, res) =>
    res.status(202).json(await store.reprocess(res.locals.owner, req.params.id)),
  );
  api.get('/:digest/file', async (req, res) => {
    const job = await store.get(res.locals.owner, req.params.digest);
    res
      .set({
        'Content-Disposition': 'inline; filename="report.pdf"',
        'X-Content-Type-Options': 'nosniff',
      })
      .type('application/pdf')
      .send(Buffer.from(job.file.buffer));
  });
  api.get('/:digest/crop/:index', async (req, res) => {
    const job = await store.get(res.locals.owner, req.params.digest);
    const row = job.extraction?.rows[Number(req.params.index)];
    if (!row) throw new Problem(404, 'Row unavailable');
    res.type('png').send(await crop(job.file.buffer, row));
  });
  api.post('/:digest/review', async (req, res) => {
    await store.edit(res.locals.owner, req.params.digest, req.body);
    res.sendStatus(204);
  });
  app.use((_req, res) => res.sendStatus(404));
  const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof Problem) res.status(err.status).json({ error: err.message });
    else if (err instanceof multer.MulterError || err instanceof SyntaxError)
      res.status(400).json({ error: 'Invalid request or oversized upload' });
    else res.status(500).json({ error: 'Request failed' });
  };
  app.use(errors);
  return app;
}
