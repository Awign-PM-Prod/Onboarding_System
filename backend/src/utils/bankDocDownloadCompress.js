/**
 * Compress bank documents when they are added to a KYC zip download.
 * Images are capped at 200 KB. PDFs stay PDFs: embedded JPEG images are recompressed.
 * Failures return the original bytes so a download is never blocked by compression.
 */
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { compressKycImageBuffer } from './kycImageCompress.js';

export const BANK_DOC_IMAGE_MAX_BYTES = 200 * 1024;
const BANK_PDF_IMAGE_MAX_DIMENSION = 1600;
const BANK_PDF_JPEG_QUALITY = 62;

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif']);

export function isBankPassbookEntry(entryName) {
  const base = String(entryName ?? '').split('/').pop() || '';
  return /^bank-passbook\.[a-z0-9]{1,8}$/i.test(base);
}

function asBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  return Buffer.from(input || []);
}

function extOf(fileName) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(fileName ?? ''));
  return m ? m[1].toLowerCase() : '';
}

function looksLikePdf(buffer) {
  return buffer.length >= 4 && buffer.subarray(0, 4).toString() === '%PDF';
}

function looksLikeImage(buffer, ext) {
  if (IMAGE_EXTS.has(ext)) return true;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return true;
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') {
    return true;
  }
  return false;
}

function replaceExt(fileName, ext) {
  return String(fileName ?? 'bank-passbook').replace(/\.[a-z0-9]{1,8}$/i, '') + `.${ext}`;
}

async function compressBankImage(buffer, fileName) {
  if (buffer.length <= BANK_DOC_IMAGE_MAX_BYTES) {
    return { buffer, fileName };
  }
  const compressed = await compressKycImageBuffer(buffer, BANK_DOC_IMAGE_MAX_BYTES);
  return {
    buffer: compressed.buffer,
    fileName: replaceExt(fileName, compressed.ext === 'jpeg' ? 'jpg' : compressed.ext)
  };
}

function imageFilterName(dict) {
  const filter = dict.lookup(PDFName.of('Filter'));
  return filter ? filter.toString() : '';
}

async function compressPdfJpegImages(pdfDoc) {
  const context = pdfDoc.context;
  let changed = false;
  for (const [ref, pdfObject] of context.enumerateIndirectObjects()) {
    if (!(pdfObject instanceof PDFRawStream)) continue;
    const subtype = pdfObject.dict.lookup(PDFName.of('Subtype'));
    if (!subtype || subtype.toString() !== '/Image') continue;
    if (!imageFilterName(pdfObject.dict).includes('DCTDecode')) continue;

    const original = Buffer.from(pdfObject.contents);
    if (original.length < 8 * 1024) continue;

    let pipeline = sharp(original, { failOn: 'none' }).rotate();
    const meta = await pipeline.metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (width > BANK_PDF_IMAGE_MAX_DIMENSION || height > BANK_PDF_IMAGE_MAX_DIMENSION) {
      pipeline = pipeline.resize({
        width: BANK_PDF_IMAGE_MAX_DIMENSION,
        height: BANK_PDF_IMAGE_MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true
      });
    }
    const jpeg = await pipeline.jpeg({ quality: BANK_PDF_JPEG_QUALITY, mozjpeg: true }).toBuffer();
    if (jpeg.length >= original.length) continue;

    const nextMeta = await sharp(jpeg).metadata();
    const newStream = context.stream(jpeg, {
      Type: 'XObject',
      Subtype: 'Image',
      BitsPerComponent: 8,
      ColorSpace: 'DeviceRGB',
      Filter: 'DCTDecode',
      Width: nextMeta.width || width,
      Height: nextMeta.height || height
    });
    context.assign(ref, newStream);
    changed = true;
  }
  return changed;
}

async function compressBankPdf(buffer, fileName) {
  const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
  await compressPdfJpegImages(pdfDoc);
  const saved = Buffer.from(await pdfDoc.save({ useObjectStreams: true }));
  if (saved.length > 0 && saved.length < buffer.length) {
    return { buffer: saved, fileName: replaceExt(fileName, 'pdf') };
  }
  return { buffer, fileName: replaceExt(fileName, 'pdf') };
}

/**
 * @param {Buffer|Uint8Array} input
 * @param {string} fileName zip entry base name, e.g. bank-passbook.jpg
 * @returns {Promise<{ buffer: Buffer, fileName: string }>}
 */
export async function compressBankDocForDownload(input, fileName) {
  const buffer = asBuffer(input);
  const name = String(fileName ?? 'bank-passbook.bin');
  if (!buffer.length) return { buffer, fileName: name };

  const base = name.split('/').pop() || name;
  if (!/^bank-passbook\./i.test(base) && !isBankPassbookEntry(name)) {
    return { buffer, fileName: base };
  }

  try {
    if (looksLikePdf(buffer) || extOf(base) === 'pdf') {
      return await compressBankPdf(buffer, base);
    }
    if (looksLikeImage(buffer, extOf(base))) {
      return await compressBankImage(buffer, base);
    }
  } catch (err) {
    console.warn('[bank-doc-download] compression skipped:', err?.message || err);
  }
  return { buffer, fileName: base };
}
