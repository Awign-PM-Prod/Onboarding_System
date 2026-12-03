/**
 * Offer letter .docx templates with {{placeholders}}: scan, validate, fill.
 * Spec: docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md §6.1, §7
 */
import { MimeType, TemplateHandler } from 'easy-template-x';
import { OFFER_LETTER_PLACEHOLDERS } from './offerLetterRules.js';

const SIGNATURE_TAG = 'employee_signature';
const SIGNATURE_SIZE = { width: 140, height: 50 };

function createHandler() {
  return new TemplateHandler({
    delimiters: { tagStart: '{{', tagEnd: '}}' }
  });
}

function tagName(tag) {
  return String(tag?.name ?? '').trim();
}

/** Unique placeholder names used in the template, in order of first appearance. */
export async function scanTemplatePlaceholders(docx) {
  const tags = await createHandler().parseTags(docx);
  const seen = new Set();
  const names = [];
  for (const tag of tags) {
    const name = tagName(tag);
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

export function validateTemplatePlaceholders(names) {
  const known = new Set(OFFER_LETTER_PLACEHOLDERS.map((p) => p.name));
  const used = new Set(names ?? []);
  const unknown = [...used].filter((n) => !known.has(n));
  const missingRequired = OFFER_LETTER_PLACEHOLDERS.filter((p) => p.required && !used.has(p.name)).map((p) => p.name);
  return { ok: unknown.length === 0 && missingRequired.length === 0, unknown, missingRequired };
}

/**
 * Fill every placeholder. `employee_signature` becomes an image when `signaturePng` is given,
 * otherwise it is removed. Values are plain text; the library escapes them.
 */
export async function fillTemplate(docx, values, { signaturePng } = {}) {
  const data = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (key === SIGNATURE_TAG) continue;
    data[key] = value === null || value === undefined ? '' : String(value);
  }
  data[SIGNATURE_TAG] = signaturePng
    ? { _type: 'image', source: signaturePng, format: MimeType.Png, ...SIGNATURE_SIZE, altText: 'Employee signature' }
    : '';
  const out = await createHandler().process(docx, data);
  return Buffer.from(out);
}
