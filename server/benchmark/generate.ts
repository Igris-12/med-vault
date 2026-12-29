import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { mkdir,writeFile,readFile } from 'node:fs/promises';

const layouts = [
 ['Test Result Unit Previous Reference', [48,218,300,392,488],'Helvetica'],
 ['Test Result Unit Reference',[35,211,327,450],'Times-Roman'],
 ['Test Result Unit Previous',[55,242,368,472],'Courier'],
 ['Test Result Unit Reference Previous',[56,207,295,384,490],'Helvetica'],
 ['Test Result Unit',[60,262,405],'Times-Roman'],
 ['Test Result Unit Previous Reference',[27,186,264,347,460],'Courier'],
] as const;
// Printed content only. The evaluator never reads these fields.
const printed = [
 ['Hb','13.2','g/dL','12-16'],['Hemoglobin','132','g/L','120-160'],
 ['HGB','13,5','g/dL','12-16'],['Hct','0.42','L/L','0.36-0.46'],
 ['Platelet count','205','10^9/L','150-450'],['Hb','134','','120-160'],
 ['HbA1c','5.4','%','4-6'],['Hb','<5','g/dL','12-16'],
 ['PLT','214','10^9/L','150-450'],['Hematocrit','43','%','36-46']
];
await mkdir('benchmark/pdfs',{recursive:true});
const hashes: string[]=[];
for(const [family,[columns,x,font]] of layouts.entries()){
 for(const [i,[Test,Result,Unit,Reference]] of printed.entries()){
  const id='ABCDEF'[family]+String(i);
  const pdf=new PDFDocument({size:'LETTER',info:{CreationDate:new Date(0)}});
  const chunks: Buffer[]=[];
  const done=new Promise<Buffer>((resolve,reject)=>{
    pdf.on('data',b=>chunks.push(b)); pdf.on('error',reject);
    pdf.on('end',()=>resolve(Buffer.concat(chunks)));
  });
  if(i%3===1){pdf.text('Synthetic report cover');pdf.addPage()}
  const y=160+family*8;
  pdf.font(font).fontSize(11).text('Synthetic blood count',44,40)
    .text('Sample: '+id,44,70).text('Collected: 2026-'+String(i+1).padStart(2,'0')+'-03',44,90)
    .text('Specimen: Whole blood',44,110);
  const fields:Record<string,string>={Test,Result,Unit,Reference,Previous:'99'};
  columns.split(' ').forEach((name,col)=>{
    pdf.text(name,x[col],y,{lineBreak:false});
    pdf.text(fields[name],x[col],y+26,{lineBreak:false});
  });
  pdf.end();
  const bytes=await done;
  await writeFile('benchmark/pdfs/'+id+'.pdf',bytes);
  hashes.push(createHash('sha256').update(bytes).digest('hex')+'  '+id+'.pdf');
 }
}
const manifest=hashes.join('\n')+'\n';
if(process.argv.includes('--freeze')) await writeFile('benchmark/SHA256SUMS',manifest,{flag:'wx'});
if(await readFile('benchmark/SHA256SUMS','utf8')!==manifest) throw Error('Fixture drift');
