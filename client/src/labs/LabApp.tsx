import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import release from '../../../server/src/release.json';
import { Files, Upload, ListChecks, ChartLine, LogOut } from 'lucide-react';

const icons = [Files, Upload, ListChecks, ChartLine];
const base = (import.meta.env.VITE_API_URL || '') + release.api;
const fields = ['label', 'result', 'unit', 'sampleId', 'collected', 'specimen'] as const;
type Values = Record<(typeof fields)[number], string>;
type Row = Values & {
  sourceRowId: string;
  documentId: string;
  rawText: string;
  page: number;
  reference: string;
  previous: string;
  highlight?: number[];
  box: number[];
};
type Entry = {
  original: Row;
  current: Row;
  rejected: boolean;
  history: {
    action: string;
    reason: string;
    at: string;
    prior: number;
    before: Values;
    after: Values;
  }[];
};
type Report = {
  digest: string;
  name: string;
  state: string;
  revision: number;
  records: Entry[];
  unsupported: { reason: string; page: number }[];
};
type Observation = {
  row: Row;
  testId: string;
  collected: string;
  value: string;
  unit: string;
  conversion: string;
  ruleVersion: string;
  delta: string | null;
  reasons: string[];
  sources?: (Row & { conversion: string | null })[];
};
type Library = {
  mapperEnabled: boolean;
  reports: Report[];
  points: Observation[];
  review: Observation[];
  legacy: { _id: string; filename: string; labValues: unknown[] }[];
};
type Requester = (path: string, options?: RequestInit) => Promise<Response>;
const active = () =>
  release.views.find((v) => '/' + v.toLowerCase() === location.pathname) ??
  (location.pathname === '/' ? 'Library' : 'Unavailable');
const download = (blob: Blob, name: string) => {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
};

export default function LabApp({ user, logout }: { user: User; logout: () => void }) {
  const [view, setView] = useState(active);
  const [data, setData] = useState<Library>();
  const [selected, select] = useState<string>(history.state?.rowId ?? '');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const request = useCallback<Requester>(
    async (path, options) => {
      const response = await fetch(base + path, {
        ...options,
        headers: { ...options?.headers, Authorization: 'Bearer ' + (await user.getIdToken()) },
      });
      if (!response.ok)
        throw Error(
          (await response.json().catch(() => null))?.error || 'Could not load private records',
        );
      return response;
    },
    [user],
  );
  const loadId = useRef(0);
  const reload = useCallback(() => {
    const id = ++loadId.current;
    return request('')
      .then((response) => response.json())
      .then((next) => {
        if (id === loadId.current) setData(next);
      });
  }, [request]);
  const reportError = (err: Error) => fail(err.message);
  useEffect(() => {
    const initial = window.setTimeout(() => reload().catch(reportError), 0);
    const back = () => {
      select(history.state?.rowId ?? '');
      setView(active());
    };
    window.addEventListener('popstate', back);
    return () => {
      clearTimeout(initial);
      window.removeEventListener('popstate', back);
    };
  }, [reload]);
  useEffect(() => {
    if (data?.reports.some((r) => ['running', 'queued'].includes(r.state))) {
      const id = setTimeout(() => reload().catch(reportError), 1500);
      return () => clearTimeout(id);
    }
  }, [data, reload]);
  function go(name: string, id = '') {
    history.pushState({ rowId: id }, '', '/' + name.toLowerCase());
    select(id);
    setView(name);
    fail('');
    setNotice('');
  }
  const rows =
    data?.reports.flatMap((report) =>
      report.records.map((entry, index) => ({ report, entry, index })),
    ) ?? [];
  const target = rows.find((r) => r.entry.original.sourceRowId === selected);
  async function upload(files: FileList) {
    setBusy(true);
    fail('');
    let duplicates = 0;
    try {
      for (const file of Array.from(files)) {
        const body = new FormData();
        body.set('file', file);
        const result = await (await request('', { method: 'POST', body })).json();
        if (result.duplicate) duplicates++;
      }
      go('Library');
      setNotice('Received ' + files.length + ' reports · ' + duplicates + ' duplicates');
    } catch (e) {
      reportError(e as Error);
    } finally {
      setBusy(false);
      await reload().catch(reportError);
    }
  }
  return (
    <>
      <header>
        <strong>
          <span className="mark">M</span> MedVault
        </strong>
        <nav>
          {release.views.map((v, i) => {
            const Icon = icons[i];
            return (
              <button className={view === v ? 'active' : ''} key={v} onClick={() => go(v)}>
                <Icon size={17} />
                {v}
                {v === 'Review' && data ? ' (' + data.review.length + ')' : ''}
              </button>
            );
          })}
        </nav>
        <button aria-label="Sign out" onClick={logout}>
          <LogOut size={18} />
        </button>
      </header>
      <main>
        <small>Blood counts / Private workspace</small>
        <h1>{view}</h1>
        {error && (
          <p role="alert">
            {error}{' '}
            <button
              onClick={() => {
                fail('');
                reload().catch(reportError);
              }}
            >
              Refresh
            </button>
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {view === 'Unavailable' && (
          <p>This page is unavailable. Open the library to see your reports.</p>
        )}
        {view === 'Upload' && (
          <section>
            <h2>Import lab reports</h2>
            <p>Text PDFs up to 5 MiB each. Use synthetic reports in this development environment.</p>
            <input
              aria-label="Choose lab reports"
              disabled={busy}
              type="file"
              multiple
              accept="application/pdf"
              onChange={(e) => {
                if (e.target.files?.length) void upload(e.target.files);
              }}
            />
            {busy && ' Uploading…'}
          </section>
        )}
        {!data && !error && <p>Loading reports…</p>}
        {data && view === 'Library' && (
          <>
            <div className="summary">
              <button onClick={() => go('Review')}>
                {data.review.length} {data.review.length === 1 ? 'row needs' : 'rows need'} review
              </button>
              <button
                className="secondary"
                onClick={() =>
                  request('/export')
                    .then((r) => r.blob())
                    .then((b) => download(b, 'labs.json'))
                    .catch(reportError)
                }
              >
                Export JSON
              </button>
            </div>
            {!data.reports.length && (
              <section>
                <h2>Start with a PDF</h2>
                <button onClick={() => go('Upload')}>Add a report</button>
              </section>
            )}
            {data.reports.map((r) => (
              <section key={r.digest}>
                <div className="summary">
                  <h2>{r.name}</h2>
                  <small>{r.state}</small>
                  <button
                    className="secondary"
                    onClick={() =>
                      request('/' + r.digest + '/file')
                        .then((res) => res.blob())
                        .then((b) => download(b, 'report.pdf'))
                        .catch(reportError)
                    }
                  >
                    Download PDF
                  </button>
                </div>
                {r.unsupported.map((u) => (
                  <p key={u.page}>
                    Unsupported {u.page ? 'page ' + u.page : 'file'} · {u.reason}
                  </p>
                ))}
                {r.records.map((e) => (
                  <button
                    className="row"
                    key={e.original.sourceRowId}
                    onClick={() => go('Review', e.original.sourceRowId)}
                  >
                    Page {e.original.page} · {e.original.rawText} {e.rejected ? ' · Rejected' : ''} ↗
                  </button>
                ))}
              </section>
            ))}
            {data.legacy.map((item, i) => (
              <details key={i}>
                <summary>{item.filename} · Legacy, unverified</summary>
                <button
                  onClick={() =>
                    request('/legacy/' + item._id, { method: 'POST' })
                      .then(reload)
                      .catch(reportError)
                  }
                >
                  Reprocess local original
                </button>
                <pre>{JSON.stringify(item.labValues, null, 2)}</pre>
              </details>
            ))}
          </>
        )}
        {data && view === 'Timeline' && (
          <Timeline points={data.points} open={(id) => go('Review', id)} />
        )}
        {data && view === 'Review' && (
          <>
            <div className="queue">
              {data.review.map((o) => (
                <button key={o.row.sourceRowId} onClick={() => go('Review', o.row.sourceRowId)}>
                  {o.row.label} · {o.reasons.join(', ')}
                </button>
              ))}
            </div>
            {target ? (
              <Evidence
                mapperEnabled={data.mapperEnabled}
                key={selected + ':' + target.report.revision}
                {...target}
                request={request}
                reload={reload}
                error={reportError}
                observation={[...data.review, ...data.points].find(
                  (o) =>
                    o.row.sourceRowId === selected || o.sources?.some((s) => s.sourceRowId === selected),
                )}
              />
            ) : (
              <p>
                {data.review.length
                  ? 'Select a row above to compare it with the PDF.'
                  : 'No pending rows. Select any library row to inspect its evidence.'}
              </p>
            )}
          </>
        )}
      </main>
    </>
  );
}

function Timeline({ points, open }: { points: Observation[]; open: (id: string) => void }) {
  const [test, setTest] = useState('hemoglobin');
  const [start, from] = useState(''),
    [end, to] = useState('');
  const shown = points.filter(
    (p) => p.testId === test && p.collected >= start && (!end || p.collected <= end),
  );
  const values = shown.map((p) => Number(p.value));
  const low = Math.min(...values),
    high = Math.max(...values);
  return (
    <section>
      <div className="summary">
        <select aria-label="Measurement" value={test} onChange={(e) => setTest(e.target.value)}>
          {['hemoglobin', 'platelets', 'hematocrit'].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <label>
          From <input type="date" onChange={(e) => from(e.target.value)} />
        </label>
        <label>
          To <input type="date" onChange={(e) => to(e.target.value)} />
        </label>
      </div>
      {!shown.length ? (
        <p>No comparable results for this selection.</p>
      ) : (
        <>
          <p>
            Collected samples · {shown[0].unit} · Changes use the preceding comparable draw in the full
            history.
          </p>
          <div className="plot">
            {shown.map((p, i) => (
              <button
                key={p.row.sourceRowId}
                onClick={() => open(p.row.sourceRowId)}
                style={{ marginTop: high === low ? 50 : (100 * (high - values[i])) / (high - low) }}
              >
                {p.value}
                <br />
                {p.collected}
              </button>
            ))}
          </div>
          {shown.map((p) => (
            <article className="summary" key={p.row.sourceRowId}>
              <span>
                {p.collected} · {p.row.sampleId}
              </span>
              <b>
                {p.value} {p.unit}
              </b>
              <span>Δ {p.delta === null ? '—' : (Number(p.delta) > 0 ? '+' : '') + p.delta}</span>
              {p.sources?.map((s, i) => (
                <button className="secondary" key={s.sourceRowId} onClick={() => open(s.sourceRowId)}>
                  Source {i + 1} · p. {s.page}
                </button>
              ))}
            </article>
          ))}
        </>
      )}
    </section>
  );
}

function Evidence({
  mapperEnabled,
  entry,
  index,
  report,
  observation,
  request,
  reload,
  error,
}: {
  mapperEnabled: boolean;
  entry: Entry;
  index: number;
  report: Report;
  observation?: Observation;
  request: Requester;
  reload: () => Promise<void>;
  error: (err: Error) => void;
}) {
  const [crop, setCrop] = useState(''),
    [file, setFile] = useState('');
  const [busy, pending] = useState(false);
  const [message, note] = useState('');
  const path = '/' + report.digest;
  const row = entry.original;
  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    for (const [suffix, set] of [
      ['/file', setFile],
      ['/crop/' + index, setCrop],
    ] as const) {
      request(path + suffix)
        .then((r) => r.blob())
        .then((b) => {
          if (active) {
            const url = URL.createObjectURL(b);
            urls.push(url);
            set(url);
          }
        })
        .catch((e) => {
          if (active) note(e.message);
        });
    }
    return () => {
      active = false;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [index, path, request]);
  async function submit(form: HTMLFormElement, action: string) {
    const values = new FormData(form);
    pending(true);
    try {
      await request(path + '/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reason: values.get('reason'),
          revision: report.revision,
          sourceRowId: row.sourceRowId,
          changes: Object.fromEntries(fields.map((k) => [k, values.get(k)])),
        }),
      });
      await reload();
    } catch (e) {
      error(e as Error);
    } finally {
      pending(false);
    }
  }
  const box = row.highlight;
  return (
    <div className="side">
      <section>
        <h2>
          {report.name} · page {row.page}
        </h2>
        {message && <p role="alert">{message}</p>}
        {crop && (
          <div className="crop">
            <img src={crop} alt={row.rawText} />
            {box && (
              <span
                style={{
                  left: (100 * box[0]) / 612 + '%',
                  width: (100 * (box[2] - box[0])) / 612 + '%',
                }}
              />
            )}
          </div>
        )}
        <p>{row.rawText}</p>
        <p>
          Previous {row.previous || '—'} · Reference {row.reference || '—'}
        </p>
        {file && (
          <a href={file + '#page=' + row.page} target="_blank" rel="noreferrer">
            Open original PDF ↗
          </a>
        )}
        {observation && (
          <p>
            {observation.reasons.join(', ') || [observation.value, observation.unit].join(' ')} ·{' '}
            {observation.sources?.find((s) => s.sourceRowId === row.sourceRowId)?.conversion ??
              observation.conversion}{' '}
            · {observation.ruleVersion}
          </p>
        )}
        {entry.rejected && <p>Rejected</p>}
        {mapperEnabled && observation?.reasons.length ? (
          <details>
            <summary>Optional mapping suggestion</summary>
            <p>
              This sends the row's label, result, unit and column headings to the configured model. Check
              the suggestion against the original. It cannot change this record.
            </p>
            <button
              disabled={busy}
              onClick={async () => {
                pending(true);
                try {
                  const { proposal } = await (
                    await request(path + '/suggest/' + index, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ consent: true }),
                    })
                  ).json();
                  note(
                    proposal
                      ? 'Pending review · ' + [proposal.label, proposal.result, proposal.unit].join(' ')
                      : 'No suggestion',
                  );
                } catch (e) {
                  error(e as Error);
                } finally {
                  pending(false);
                }
              }}
            >
              Allow once and suggest
            </button>
          </details>
        ) : null}
        <h3>Review history</h3>
        {entry.history.map((h) => (
          <details key={h.prior}>
            <summary>
              {h.action} · {h.reason}
            </summary>
            <time>{h.at}</time>
            <pre>{JSON.stringify({ before: h.before, after: h.after }, null, 2)}</pre>
          </details>
        ))}
      </section>
      <section>
        <h2>Verify transcription</h2>
        <p>Use only documented corrections. Never estimate a missing unit.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
            if (action) void submit(e.currentTarget, action);
          }}
        >
          {fields.map((k) => (
            <label key={k}>
              {k}
              <input name={k} defaultValue={entry.current[k]} maxLength={100} />
            </label>
          ))}
          <label>
            Reason
            <input name="reason" required maxLength={500} />
          </label>
          <fieldset disabled={busy}>
            <button value="correct">Save correction</button>{' '}
            <button className="secondary" value="accept">
              Accept stored values
            </button>{' '}
            <button className="secondary" value="reject">
              Reject
            </button>
          </fieldset>
        </form>
      </section>
    </div>
  );
}
