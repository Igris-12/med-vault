import { writeFile } from 'node:fs/promises';
import { report, type Report } from './report.js';

const reports: Record<string, Report> = {
  jan: { sample: 'S01', collected: '2026-01-03', rows: [['Hb', '13.2', 'g/dL', '', '12-16']] },
  feb: {
    sample: 'S02',
    collected: '2026-02-11',
    cover: true,
    rows: [['Hemoglobin', '132', 'g/L', '132', '120-160']],
  },
  mar: { sample: 'S03', collected: '2026-03-14', rows: [['HGB', '13.5', 'g/dL', '13.2', '12-16']] },
  apr: { sample: 'S04', collected: '2026-04-09', rows: [['Hb', '134', '', '135', '120-160']] },
};
for (const [month, input] of Object.entries(reports)) {
  await writeFile(new URL('./fixtures/' + month + '.pdf', import.meta.url), await report(input));
}
