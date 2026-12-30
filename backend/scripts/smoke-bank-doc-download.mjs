import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { compressBankDocForDownload, isBankPassbookEntry } from '../src/utils/bankDocDownloadCompress.js';
import { kycFilesForEmployee, writeKycZip } from '../src/utils/kycZip.js';

function check(name, fn) {
  return Promise.resolve(fn()).then(() => console.log(`ok - ${name}`));
}

async function largeJpeg(width = 2400, height = 1800) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = (i * 37 + (i % 251)) & 255;
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function pdfWithJpeg(jpegBytes) {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedJpg(jpegBytes);
  const page = pdf.addPage([image.width, image.height]);
  page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  return Buffer.from(await pdf.save());
}

await check('isBankPassbookEntry matches zip names only', () => {
  assert.equal(isBankPassbookEntry('Amit_987/bank-passbook.webp'), true);
  assert.equal(isBankPassbookEntry('Amit_987/bank-passbook.pdf'), true);
  assert.equal(isBankPassbookEntry('Amit_987/pan-card.jpg'), false);
  assert.equal(isBankPassbookEntry('Amit_987/offer-letter-signed.pdf'), false);
});

await check('bank image already under 200KB is left unchanged', async () => {
  const small = await sharp({
    create: { width: 200, height: 120, channels: 3, background: { r: 10, g: 10, b: 10 } }
  })
    .jpeg({ quality: 70 })
    .toBuffer();
  assert.ok(small.length <= 200 * 1024);
  const out = await compressBankDocForDownload(small, 'bank-passbook.jpg');
  assert.equal(out.buffer.length, small.length);
  assert.equal(out.fileName, 'bank-passbook.jpg');
});

await check('bank image over 200KB is compressed to at most 200KB', async () => {
  const large = await largeJpeg();
  assert.ok(large.length > 200 * 1024, `fixture too small: ${large.length}`);
  const out = await compressBankDocForDownload(large, 'bank-passbook.jpg');
  assert.ok(out.buffer.length <= 200 * 1024, `compressed image still ${out.buffer.length} bytes`);
  assert.match(out.fileName, /^bank-passbook\.(jpg|webp)$/);
});

await check('bank PDF with a large embedded image is compressed and stays a PDF', async () => {
  const large = await largeJpeg();
  const pdf = await pdfWithJpeg(large);
  assert.ok(pdf.length > 200 * 1024, `pdf fixture too small: ${pdf.length}`);
  const out = await compressBankDocForDownload(pdf, 'bank-passbook.pdf');
  assert.equal(out.fileName, 'bank-passbook.pdf');
  assert.equal(out.buffer.subarray(0, 4).toString(), '%PDF');
  assert.ok(out.buffer.length < pdf.length, `pdf was not reduced: ${pdf.length} -> ${out.buffer.length}`);
});

await check('non-bank files are not compressed by this helper', async () => {
  const large = await largeJpeg();
  const out = await compressBankDocForDownload(large, 'pan-card.jpg');
  assert.equal(out.buffer.length, large.length);
  assert.equal(out.fileName, 'pan-card.jpg');
});

await check('writeKycZip compresses bank-passbook images and leaves PAN images alone', async () => {
  const large = await largeJpeg();
  const pan = Buffer.from(large);
  const form = {
    kyc_bank_passbook_url: 'https://abc.supabase.co/storage/v1/object/public/kyc-documents/e1/bank.jpg',
    kyc_pan_card_url: 'https://abc.supabase.co/storage/v1/object/public/kyc-documents/e1/pan.jpg'
  };
  const chunks = [];
  await writeKycZip({
    entries: [{ folder: 'Emp_1', files: kycFilesForEmployee(form, null) }],
    fetchFile: async (source) => (source.url.includes('bank.jpg') ? large : pan),
    write: (c) => (chunks.push(c), true)
  });
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.length;
  }
  const files = unzipSync(all);
  const bankName = Object.keys(files).find((n) => n.includes('bank-passbook.'));
  assert.ok(bankName, 'bank file missing from zip');
  assert.ok(files[bankName].length <= 200 * 1024, `zip bank image is ${files[bankName].length} bytes`);
  assert.equal(files['Emp_1/pan-card.jpg'].length, pan.length);
});

console.log('smoke-bank-doc-download: all checks passed');
