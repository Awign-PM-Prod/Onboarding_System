/**
 * PDF helpers for offer letters, pure JavaScript (no LibreOffice, no extra container):
 *   .docx --mammoth--> simple HTML --(this file)--> pdfmake document --> PDF; audit page via pdf-lib.
 * Word content and structure are kept (bold/italic/underline, alignment, tables, images, page breaks,
 * "(i)" clause labels); exact Word spacing, fonts and headers/footers are not — the Awign letterhead
 * (logo + office addresses) is drawn here on every page.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mammoth from 'mammoth';
import { parse as parseHtml } from 'node-html-parser';
import PdfPrinter from 'pdfmake';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const A4 = [595.28, 841.89];
const BODY_FONT_SIZE = 10.5;
const IMAGE_FIT = [150, 52];
const PARAGRAPH_GAP = 5;
const KEEP_TOGETHER_MAX_CHARS = 120;

const FOOTER_LINES = [
  'Registered office: Awign Enterprises Pvt. Ltd. Gopala Krishna Complex, 45/3, Residency Road, MG Road, Bengaluru, Karnataka 560025',
  'Corporate office: Awign Enterprises Pvt. Ltd, 3rd & 4th Floor, HustleHub H1904, 19th Main Rd, 1st Sector, HSR Layout, Bengaluru, Karnataka 560102',
  'Email: info@awign.com     Website: www.awign.com     CIN:U74999UP2016PTC084683'
];

// PDF standard fonts: no font files to ship. They cover Windows-1252 (curly quotes, dashes, accented Latin).
const printer = new PdfPrinter({
  Times: { normal: 'Times-Roman', bold: 'Times-Bold', italics: 'Times-Italic', bolditalics: 'Times-BoldItalic' }
});

let logoDataUrl = null;
function letterheadLogo() {
  if (logoDataUrl === null) {
    try {
      const png = readFileSync(new URL('../templates/offer-letter/awign-logo.png', import.meta.url));
      logoDataUrl = `data:image/png;base64,${png.toString('base64')}`;
    } catch {
      logoDataUrl = '';
    }
  }
  return logoDataUrl;
}

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
/** Keep what the standard PDF fonts can draw; anything else becomes "?". */
function pdfText(value) {
  let out = '';
  for (const ch of String(value ?? '')) {
    const code = ch.codePointAt(0);
    out += (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || CP1252_EXTRA.has(ch) ? ch : ch === '\t' ? '    ' : '?';
  }
  return out;
}

// ---------- Word → HTML (mammoth), carrying alignment and page breaks through as classes ----------

function hasPageBreak(node) {
  if (!node) return false;
  if (node.type === 'break' && node.breakType === 'page') return true;
  return (node.children ?? []).some(hasPageBreak);
}

const ALIGN_STYLE = { center: '__align_center', right: '__align_right', both: '__align_justify' };

const markParagraph = mammoth.transforms.paragraph((paragraph) => {
  if (hasPageBreak(paragraph)) return { ...paragraph, styleName: '__pagebreak' };
  if (!paragraph.styleName && ALIGN_STYLE[paragraph.alignment]) {
    return { ...paragraph, styleName: ALIGN_STYLE[paragraph.alignment] };
  }
  return paragraph;
});

const STYLE_MAP = [
  "p[style-name='__align_center'] => p.align-center:fresh",
  "p[style-name='__align_right'] => p.align-right:fresh",
  "p[style-name='__align_justify'] => p.align-justify:fresh",
  "p[style-name='__pagebreak'] => p.pagebreak:fresh",
  'u => u',
  'strike => s'
];

// ---------- HTML → pdfmake ----------

const CLAUSE_LABEL = /^\s*(\((?:[ivxlcdm]+|[a-z]|\d{1,2})\))\s+/i;

/** Inline content → { runs: pdfmake text runs, images: data URLs }. */
function inline(node, style = {}, acc = { runs: [], images: [] }) {
  if (node.nodeType === 3) {
    const text = pdfText(node.text);
    if (text) acc.runs.push({ text, ...style });
    return acc;
  }
  const tag = String(node.rawTagName ?? '').toLowerCase();
  if (tag === 'img') {
    const src = node.getAttribute('src') ?? '';
    if (/^data:image\/(png|jpe?g);base64,/i.test(src)) acc.images.push(src);
    return acc;
  }
  if (tag === 'br') {
    acc.runs.push({ text: '\n', ...style });
    return acc;
  }
  const next = { ...style };
  if (tag === 'strong' || tag === 'b') next.bold = true;
  if (tag === 'em' || tag === 'i') next.italics = true;
  if (tag === 'u') next.decoration = 'underline';
  if (tag === 's') next.decoration = 'lineThrough';
  if (tag === 'sup') next.sup = true;
  if (tag === 'sub') next.sub = true;
  for (const child of node.childNodes) inline(child, next, acc);
  return acc;
}

function classOf(node) {
  return String(node.getAttribute?.('class') ?? '');
}

function alignmentOf(node) {
  const cls = classOf(node);
  if (cls.includes('align-center')) return 'center';
  if (cls.includes('align-right')) return 'right';
  if (cls.includes('align-justify')) return 'justify';
  return 'left';
}

/** Split a leading "(i)" / "(a)" / "(1)" label off the runs, for a hanging-indent clause. */
function splitClauseLabel(runs) {
  const first = runs.find((r) => r.text.trim());
  if (!first) return null;
  const m = CLAUSE_LABEL.exec(first.text);
  if (!m || runs.indexOf(first) !== runs.findIndex((r) => r.text.trim())) return null;
  const rest = runs.slice();
  const i = rest.indexOf(first);
  rest[i] = { ...first, text: first.text.slice(m[0].length) };
  return { label: { text: m[1], bold: first.bold }, runs: rest.filter((r) => r.text) };
}

function paragraphBlocks(node, { margin = [0, 0, 0, PARAGRAPH_GAP], fontSize } = {}) {
  const { runs, images } = inline(node);
  const alignment = alignmentOf(node);
  const blocks = [];
  const hasText = runs.some((r) => r.text.trim());
  if (hasText) {
    const clause = alignment !== 'center' && alignment !== 'right' ? splitClauseLabel(runs) : null;
    if (clause) {
      blocks.push({
        columns: [
          { width: 26, text: [clause.label] },
          { width: '*', text: clause.runs, alignment }
        ],
        columnGap: 2,
        margin: [14, margin[1], 0, margin[3]]
      });
    } else {
      blocks.push({ text: runs, alignment, margin, ...(fontSize ? { fontSize } : {}) });
    }
  }
  const imageBlocks = images.map((src) => ({
    image: src,
    fit: IMAGE_FIT,
    margin: [0, 2, 0, 2],
    alignment: alignment === 'justify' ? 'left' : alignment
  }));
  const label = runs.map((r) => r.text).join('').trim();
  if (hasText && imageBlocks.length && blocks.length === 1 && blocks[0].text && label.length <= 40) {
    // Short label + image (e.g. "Signature: <image>"): side by side, one unbreakable block.
    const textBlock = blocks.pop();
    blocks.push({
      columns: [{ width: 'auto', text: textBlock.text, margin: [0, 6, 0, 0] }, ...imageBlocks.map((b) => ({ width: 'auto', ...b, alignment: 'left' }))],
      columnGap: 8,
      margin
    });
  } else if (hasText && imageBlocks.length) {
    // Longer text with an image: keep them together across page breaks.
    blocks.splice(0, blocks.length, { stack: [...blocks, ...imageBlocks], unbreakable: true });
  } else {
    blocks.push(...imageBlocks);
  }
  if (classOf(node).includes('pagebreak')) {
    if (blocks.length === 0) blocks.push({ text: '' });
    blocks[0].pageBreak = 'before';
  }
  return blocks;
}

const HEADING_SIZES = { h1: 16, h2: 14, h3: 12.5, h4: 11.5, h5: 11, h6: 11 };

function tableBlock(node) {
  const rows = node.querySelectorAll('tr').filter((tr) => tr.closest('table') === node);
  const body = [];
  let hasImage = false;
  let columns = 0;
  for (const tr of rows) {
    const row = [];
    for (const cell of tr.childNodes.filter((c) => ['td', 'th'].includes(String(c.rawTagName ?? '').toLowerCase()))) {
      const stack = blocksOf(cell.childNodes, { cell: true });
      if (JSON.stringify(stack).includes('"image"')) hasImage = true;
      const span = Math.max(1, Number(cell.getAttribute('colspan')) || 1);
      row.push({ stack: stack.length ? stack : [{ text: '' }], ...(span > 1 ? { colSpan: span } : {}) });
      for (let k = 1; k < span; k += 1) row.push({});
    }
    columns = Math.max(columns, row.length);
    body.push(row);
  }
  if (!body.length || columns === 0) return [];
  for (const row of body) while (row.length < columns) row.push({ text: '' });
  // Word border styles are not available here: tables holding images (signature blocks) are drawn
  // without borders; data tables get thin borders.
  return [
    {
      table: { widths: Array(columns).fill('*'), body },
      layout: hasImage
        ? 'noBorders'
        : { hLineWidth: () => 0.6, vLineWidth: () => 0.6, paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 1, paddingBottom: () => 1 },
      margin: [0, 2, 0, 8]
    }
  ];
}

function listBlock(node, ordered) {
  const items = node.childNodes
    .filter((c) => String(c.rawTagName ?? '').toLowerCase() === 'li')
    .map((li) => {
      const stack = blocksOf(li.childNodes, { cell: true });
      return stack.length ? { stack } : { text: '' };
    });
  return items.length ? [{ [ordered ? 'ol' : 'ul']: items, margin: [14, 0, 0, 6] }] : [];
}

function blocksOf(nodes, { cell = false } = {}) {
  const blocks = [];
  let loose = null; // inline nodes outside a block element (e.g. text directly in <li>)
  const flushLoose = () => {
    if (loose) blocks.push(...paragraphBlocks(loose, { margin: cell ? [0, 0, 0, 2] : [0, 0, 0, PARAGRAPH_GAP] }));
    loose = null;
  };
  for (const node of nodes) {
    const tag = String(node.rawTagName ?? '').toLowerCase();
    if (tag === 'p') {
      flushLoose();
      blocks.push(...paragraphBlocks(node, { margin: cell ? [0, 0, 0, 2] : [0, 0, 0, PARAGRAPH_GAP] }));
    } else if (HEADING_SIZES[tag]) {
      flushLoose();
      const heading = paragraphBlocks(node, { margin: [0, 6, 0, 4], fontSize: HEADING_SIZES[tag] });
      heading.forEach((b) => b.text && (b.text = b.text.map((r) => ({ ...r, bold: true }))));
      blocks.push(...heading);
    } else if (tag === 'table') {
      flushLoose();
      blocks.push(...tableBlock(node));
    } else if (tag === 'ul' || tag === 'ol') {
      flushLoose();
      blocks.push(...listBlock(node, tag === 'ol'));
    } else {
      if (!loose) loose = parseHtml('<p></p>').firstChild;
      loose.appendChild(node.clone());
    }
  }
  flushLoose();
  return blocks;
}

function blockText(block) {
  if (!block) return '';
  if (typeof block.text === 'string') return block.text;
  if (Array.isArray(block.text)) return block.text.map((r) => r?.text ?? '').join('');
  if (block.columns) return block.columns.map(blockText).join('');
  if (block.stack) return block.stack.map(blockText).join('');
  return '';
}

const hasImage = (block) => JSON.stringify(block).includes('"image"');
/** Short lines that belong with a signature: "For AWIGN ...", "Name of Employee: ...", "Date: ...". */
const isShortLine = (block) =>
  !block.table && !block.pageBreak && !block.ul && !block.ol && blockText(block).trim().length <= KEEP_TOGETHER_MAX_CHARS;

/**
 * A signature image never lands on a page apart from the short lines around it (up to 4 before, 3 after):
 * each such run becomes one unbreakable block, so "Signature:" and "Date:" can't be orphaned on a new page.
 */
function keepSignaturesTogether(blocks) {
  const ranges = [];
  blocks.forEach((block, i) => {
    if (!hasImage(block)) return;
    let start = i;
    while (start > 0 && i - start < 4 && isShortLine(blocks[start - 1])) start -= 1;
    let end = i;
    while (end < blocks.length - 1 && end - i < 3 && (isShortLine(blocks[end + 1]) || hasImage(blocks[end + 1]))) end += 1;
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  });
  if (!ranges.length) return blocks;
  const out = [];
  let i = 0;
  for (const { start, end } of ranges) {
    out.push(...blocks.slice(i, start));
    const group = blocks.slice(start, end + 1);
    out.push(group.length === 1 ? group[0] : { stack: group, unbreakable: true });
    i = end + 1;
  }
  out.push(...blocks.slice(i));
  return out;
}

/** pdfmake document definition for a filled .docx (exported for tests). */
export async function docxToPdfDefinition(docx) {
  let html;
  try {
    const result = await mammoth.convertToHtml({ buffer: docx }, { transformDocument: markParagraph, styleMap: STYLE_MAP, ignoreEmptyParagraphs: false });
    html = result.value;
  } catch {
    throw httpError(422, 'Could not read the Word template');
  }
  const root = parseHtml(html);
  const logo = letterheadLogo();
  return {
    pageSize: 'A4',
    pageMargins: [64, 92, 56, 66],
    defaultStyle: { font: 'Times', fontSize: BODY_FONT_SIZE, lineHeight: 1.08 },
    header: () => (logo ? { image: logo, width: 118, margin: [64, 30, 0, 0] } : { text: '' }),
    footer: () => ({
      stack: FOOTER_LINES.map((line) => ({ text: line })),
      alignment: 'center',
      fontSize: 7,
      color: '#333333',
      margin: [40, 14, 40, 0]
    }),
    content: keepSignaturesTogether(blocksOf(root.childNodes))
  };
}

function nodeText(node) {
  const t = node?.text;
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return t.map((r) => (typeof r === 'string' ? r : r?.text ?? '')).join('');
  return '';
}

/** Lay out a definition and report the page of every text node (for tests and layout checks). */
export function layoutPages(definition) {
  const seen = [];
  return new Promise((resolve, reject) => {
    try {
      const doc = printer.createPdfKitDocument({
        ...definition,
        pageBreakBefore: (node) => {
          const text = nodeText(node);
          if (text.trim() && node.startPosition) seen.push({ text, page: node.startPosition.pageNumber });
          return false;
        }
      });
      doc.on('data', () => {});
      doc.on('end', () => resolve(seen));
      doc.on('error', reject);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

/** .docx → PDF, entirely in this process. */
export async function docxToPdf(docx) {
  const definition = await docxToPdfDefinition(docx);
  return new Promise((resolve, reject) => {
    try {
      const doc = printer.createPdfKitDocument(definition);
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(err));
      doc.end();
    } catch (err) {
      reject(httpError(500, `PDF generation failed (${err?.message || err})`));
    }
  });
}

/** Standard PDF fonts only encode WinAnsi; replace anything else so the audit page never fails. */
function winAnsiSafe(value) {
  return String(value ?? '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function wrap(text, font, size, maxWidth) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    // Hard-break words longer than the line.
    let rest = word;
    while (font.widthOfTextAtSize(rest, size) > maxWidth && rest.length > 1) {
      let cut = rest.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > maxWidth) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

export async function appendAuditPage(pdf, audit) {
  const doc = await PDFDocument.load(pdf);
  const page = doc.addPage(A4);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const left = 56;
  const labelWidth = 150;
  const valueWidth = A4[0] - left * 2 - labelWidth;
  let y = A4[1] - 72;

  page.drawText('Electronic Signature Audit Trail', { x: left, y, size: 16, font: bold, color: rgb(0.1, 0.1, 0.1) });
  y -= 18;
  page.drawText('This page records how and when this offer letter was signed electronically.', {
    x: left, y, size: 9, font: regular, color: rgb(0.35, 0.35, 0.35)
  });
  y -= 30;

  const rows = [
    ['Letter ID', audit.letterId],
    ['Letter version', audit.letterVersion],
    ['Template version', audit.templateVersion],
    ['Employee name', audit.employeeName],
    ['Signer mobile', audit.signerMobileMasked],
    ['Signed at', audit.signedAtIst],
    ['IP address', audit.ip],
    ['Device / browser', audit.userAgent],
    ['Signature method', audit.signatureMethod === 'TYPED' ? 'Typed name' : 'Drawn signature'],
    ['Identity check', 'Verified by mobile OTP'],
    ['Document fingerprint (SHA-256)', audit.contentHash]
  ];
  for (const [label, value] of rows) {
    const labelLines = wrap(winAnsiSafe(label), bold, 10, labelWidth - 10);
    const valueLines = wrap(winAnsiSafe(value ?? '-') || '-', regular, 10, valueWidth);
    const lineCount = Math.max(labelLines.length, valueLines.length);
    labelLines.forEach((t, i) => page.drawText(t, { x: left, y: y - i * 14, size: 10, font: bold }));
    valueLines.forEach((t, i) => page.drawText(t, { x: left + labelWidth, y: y - i * 14, size: 10, font: regular }));
    y -= lineCount * 14 + 8;
  }
  return Buffer.from(await doc.save());
}
