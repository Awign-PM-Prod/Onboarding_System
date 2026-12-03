import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import {
  scanTemplatePlaceholders,
  validateTemplatePlaceholders,
  fillTemplate
} from '../src/utils/offerLetterTemplate.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

async function makeDocx(paragraphRuns) {
  const doc = new Document({
    sections: [
      {
        children: paragraphRuns.map(
          (runs) => new Paragraph({ children: (Array.isArray(runs) ? runs : [runs]).map((t) => new TextRun(t)) })
        )
      }
    ]
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

async function documentXml(docx) {
  return (await JSZip.loadAsync(docx)).file('word/document.xml').async('string');
}

async function docxPlainText(docx) {
  const xml = await documentXml(docx);
  return xml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

async function countDocxImages(docx) {
  return ((await documentXml(docx)).match(/<w:drawing>/g) ?? []).length;
}

const good = await makeDocx([
  'Dear {{salutation}} {{employee_name}}',
  'CTC {{annual_ctc}}',
  'Sign: {{employee_signature}}',
  'Again {{employee_signature}}'
]);

// Scan
assert.deepEqual((await scanTemplatePlaceholders(good)).sort(), ['annual_ctc', 'employee_name', 'employee_signature', 'salutation']);

// Validate
assert.deepEqual(validateTemplatePlaceholders(['employee_name', 'annual_ctc', 'employee_signature', 'emp_nme']), {
  ok: false,
  unknown: ['emp_nme'],
  missingRequired: []
});
assert.deepEqual(validateTemplatePlaceholders(['employee_name']).missingRequired.sort(), ['annual_ctc', 'employee_signature']);
assert.equal(validateTemplatePlaceholders(['employee_name', 'annual_ctc', 'employee_signature']).ok, true);

// Review Focus 5: special characters and long values survive
const filled = await fillTemplate(good, {
  salutation: 'Ms.',
  employee_name: 'A & B <"Co">',
  annual_ctc: '254568.00',
  employee_signature: ''
});
const text = await docxPlainText(filled);
assert.match(text, /Dear Ms\. A & B <"Co">/);
assert.match(text, /CTC 254568\.00/);
assert.doesNotMatch(text, /\{\{/);
await JSZip.loadAsync(filled); // still a valid zip
const long = 'X'.repeat(500);
assert.ok((await docxPlainText(await fillTemplate(good, { salutation: '', employee_name: long, annual_ctc: '1.00' }))).includes(long));

// Image signature: both occurrences become images; without one, no images and no leftover tag
const signed = await fillTemplate(good, { salutation: '', employee_name: 'A', annual_ctc: '1.00' }, { signaturePng: TINY_PNG });
assert.equal(await countDocxImages(signed), 2);
assert.equal(await countDocxImages(filled), 0);

// Placeholders split across Word runs are still recognised
const split = await makeDocx([['Hello {{employee_', 'name}} there']]);
assert.deepEqual(await scanTemplatePlaceholders(split), ['employee_name']);
assert.match(await docxPlainText(await fillTemplate(split, { employee_name: 'Amit' })), /Hello Amit there/);

// Not a docx
await assert.rejects(() => scanTemplatePlaceholders(Buffer.from('not a docx')));

console.log('smoke-offer-letter-template: ok');
