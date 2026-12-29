import PDFDocument from 'pdfkit';

export interface Report {
  sample: string;
  collected: string;
  specimen?: string;
  cover?: boolean;
  rotated?: boolean;
  rows: string[][];
  headers?: string[];
  positions?: number[];
}

export function report(input: Report): Promise<Buffer> {
  const pdf = new PDFDocument({ size: 'LETTER', info: { CreationDate: new Date(0) } });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    pdf.on('data', (chunk) => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
  });
  if (input.cover) {
    pdf.text('Synthetic report cover');
    pdf.addPage();
  }
  if (input.rotated) {
    Object.assign(pdf.page.dictionary.data, { Rotate: 180 });
    pdf.translate(612, 792).rotate(180);
  }
  pdf.fontSize(16).text('Synthetic blood count', 48, 48);
  pdf
    .fontSize(12)
    .text('Sample: ' + input.sample, 48, 84)
    .text('Collected: ' + input.collected, 48, 104)
    .text('Specimen: ' + (input.specimen ?? 'Whole blood'), 48, 124);
  const positions = [48, 218, 300, 392, 488];
  const headers = input.headers ?? ['Test', 'Result', 'Unit', 'Previous', 'Reference'];
  [headers, ...input.rows].forEach((cells, row) => {
    pdf.font(row ? 'Helvetica' : 'Helvetica-Bold');
    cells.forEach((cell, i) =>
      pdf.text(cell, ((row && input.positions) || positions)[i], 168 + 28 * row, { lineBreak: false }),
    );
  });
  pdf.end();
  return result;
}
