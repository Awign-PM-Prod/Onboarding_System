import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { Document, Packer, Paragraph, TextRun, AlignmentType, PageBreak } from 'docx';
import { appendAuditPage, docxToPdf, docxToPdfDefinition, layoutPages, sha256Hex } from '../src/utils/offerLetterPdf.js';
import { fillTemplate } from '../src/utils/offerLetterTemplate.js';
import { SAMPLE_OFFER_LETTER_VALUES } from '../src/utils/offerLetterRules.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// ---------- Audit page ----------
const base = await PDFDocument.create();
base.addPage();
const one = Buffer.from(await base.save());
const audit = {
  letterId: 'L1', letterVersion: 2, templateVersion: 1, employeeName: 'Amit Das', signerMobileMasked: '******3210',
  signedAtIst: '23-November-2026 16:12 IST', ip: '1.2.3.4', userAgent: 'UA', signatureMethod: 'DRAWN', contentHash: 'abc'
};
const out = await appendAuditPage(one, audit);
const loaded = await PDFDocument.load(out);
assert.equal(loaded.getPageCount(), 2);
assert.equal(loaded.getPage(1).getWidth().toFixed(0), '595'); // A4
const odd = await appendAuditPage(one, { ...audit, employeeName: 'अमित दास', userAgent: 'Mozilla/5.0 (😀)' });
assert.equal((await PDFDocument.load(odd)).getPageCount(), 2);
assert.equal(sha256Hex(Buffer.from('a')), 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');

// ---------- Word → PDF in pure JavaScript (no LibreOffice / no extra container) ----------
const flat = (node) => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flat).join('');
  if (node.text !== undefined) return flat(node.text);
  if (node.columns) return node.columns.map(flat).join('');
  if (node.table) return node.table.body.flat().map(flat).join(' ');
  if (node.stack) return node.stack.map(flat).join('');
  return '';
};
const findBlock = (content, pred) => content.find((b) => pred(b));
// Blocks at any depth (signature groups are wrapped in unbreakable stacks).
const allBlocks = (content) => content.flatMap((b) => (b.stack ? [b, ...allBlocks(b.stack)] : [b]));

// Small synthetic document: alignment, bold/underline, page break, hanging "(i)" item, special characters
const small = Buffer.from(
  await Packer.toBuffer(
    new Document({
      sections: [
        {
          children: [
            new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun('Date: 01-January-2027')] }),
            new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'OFFER LETTER', bold: true, underline: {} })] }),
            new Paragraph({ children: [new TextRun('Dear A & B <"Co"> — you’re in')] }),
            new Paragraph({ children: [new PageBreak()] }),
            new Paragraph({ alignment: AlignmentType.JUSTIFIED, children: [new TextRun('(ii) Second clause text')] })
          ]
        }
      ]
    })
  )
);
const def = await docxToPdfDefinition(small);
assert.equal(def.pageSize, 'A4');
assert.equal(typeof def.header, 'function');
assert.equal(typeof def.footer, 'function');
const date = findBlock(def.content, (b) => flat(b).startsWith('Date:'));
assert.equal(date.alignment, 'right');
const title = findBlock(def.content, (b) => flat(b) === 'OFFER LETTER');
assert.equal(title.alignment, 'center');
const titleRun = title.text.find((r) => typeof r === 'object');
assert.equal(titleRun.bold, true);
assert.equal(titleRun.decoration, 'underline');
assert.ok(findBlock(def.content, (b) => flat(b) === 'Dear A & B <"Co"> — you’re in'), 'entities decoded');
assert.ok(def.content.some((b) => b.pageBreak === 'after' || b.pageBreak === 'before'), 'page break kept');
const clause = findBlock(def.content, (b) => b.columns && flat(b.columns[0]) === '(ii)');
assert.ok(clause, 'hanging clause label');
assert.equal(flat(clause.columns[1]), 'Second clause text');
assert.equal(clause.columns[1].alignment, 'justify');

// Seed template: details table bordered, signature table borderless, images kept
const seed = await readFile('src/templates/offer-letter/offer-letter-v1.docx');
const filled = await fillTemplate(seed, SAMPLE_OFFER_LETTER_VALUES, { signaturePng: TINY_PNG });
const seedDef = await docxToPdfDefinition(filled);
const tables = allBlocks(seedDef.content).filter((b) => b.table);
assert.equal(tables.length, 2);
const details = tables.find((t) => flat(t).includes('Full Name'));
assert.equal(details.table.body.length, 12);
assert.notEqual(details.layout, 'noBorders');
assert.ok(flat(details).includes('Mr. Amit Das'));
const sigTable = tables.find((t) => flat(t).includes('Muhammed Rafi A P'));
assert.equal(sigTable.layout, 'noBorders');
const images = JSON.stringify(seedDef.content).match(/"image":"data:image\/png;base64,/g) ?? [];
assert.ok(images.length >= 3, `expected HR signature x2 + employee signature images, got ${images.length}`);
assert.ok(!flat(seedDef.content).includes('{{'), 'no unfilled placeholders');

// A text + image paragraph ("Signature: <image>") stays one block, so a page break can't split them
const sigLine = allBlocks(seedDef.content).find((b) => b.columns && flat(b.columns[0]).startsWith('Signature:'));
assert.ok(sigLine, 'Signature label and image in one block');
assert.ok(sigLine.columns.some((c) => c.image), 'image beside the label');

const pdf = await docxToPdf(filled);
assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
const pages = (await PDFDocument.load(pdf)).getPageCount();
assert.ok(pages >= 5 && pages <= 10, `page count ${pages}`);
console.log('seed letter pages:', pages);

// The employee signing block stays on one page, like the source letter (no orphaned "Date:" page)
const pagesOf = await layoutPages(seedDef);
const pageOfText = (needle) => {
  const hits = pagesOf.filter((n) => n.text.includes(needle));
  return hits.length ? hits[hits.length - 1].page : null;
};
const lastPage = Math.max(...pagesOf.map((n) => n.page));
const namePage = pageOfText('Name of Employee');
assert.ok(namePage, 'found Name of Employee');
assert.equal(pageOfText('Signature:'), namePage, 'Signature on the Name of Employee page');
assert.equal(pageOfText('Date:'), namePage, 'Date on the Name of Employee page');
assert.equal(lastPage, namePage, 'nothing after the signing block');
assert.equal(pageOfText('Survival:'), namePage, 'signing section shares the page with the last clause, as in the source letter');
assert.ok(pagesOf.filter((n) => n.page === lastPage).length > 3, 'last page is not just the signature and date');

// Not a docx → 422-style error, not a crash
await assert.rejects(() => docxToPdf(Buffer.from('not a docx')), (err) => err.statusCode === 422);

console.log('smoke-offer-letter-pdf: ok');
