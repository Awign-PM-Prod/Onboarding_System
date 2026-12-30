/**
 * KYC zip — per-client zip of PL-approved employees' onboarding documents and signed offer letters.
 * Spec: docs/superpowers/specs/2026-12-10-kyc-zip-design.md
 *
 * Pure / injectable: the route supplies data, a fetchFile(source) function and a write(chunk) sink.
 */
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { compressBankDocForDownload, isBankPassbookEntry } from './bankDocDownloadCompress.js';
import { OFFER_LETTER_BUCKET } from './offerLetterStorage.js';

/**
 * Uploaded onboarding documents, in zip order. `multi` columns hold a jsonb array of URLs.
 * `bucket` is the only bucket that field's file may come from (matches ONBOARDING_DOCUMENT_FIELD_CONFIG
 * in routes/publicOnboarding.js). Candidates can submit arbitrary URL strings, so this is enforced on fetch.
 */
export const KYC_DOCUMENT_FIELDS = [
  { field: 'kyc_aadhar_front_url', name: 'aadhaar-front', bucket: 'kyc-documents' },
  { field: 'kyc_aadhar_back_url', name: 'aadhaar-back', bucket: 'kyc-documents' },
  { field: 'kyc_pan_card_url', name: 'pan-card', bucket: 'kyc-documents' },
  { field: 'kyc_bank_passbook_url', name: 'bank-passbook', bucket: 'kyc-documents' },
  { field: 'bp_passport_photo_url', name: 'passport-photo', bucket: 'bank-photo-documents' },
  { field: 'pd_driving_license_url', name: 'driving-license', bucket: 'driving-licenses' },
  { field: 'bp_police_verification_url', name: 'police-verification', bucket: 'bank-photo-documents' },
  { field: 'bp_pf_uan_face_auth_screenshot_url', name: 'pf-uan-face-auth', bucket: 'bank-photo-documents' },
  { field: 'qual_highest_qualification_doc_url', name: 'highest-qualification', bucket: 'qualification-certificates' },
  { field: 'qual_education_certificate_url', name: 'education-certificate', bucket: 'qualification-certificates' },
  { field: 'qual_additional_certificates_url', name: 'additional-certificate', bucket: 'qualification-certificates', multi: true }
];

const STORAGE_PREFIX = '/storage/v1/object/';
/** Zero-width, bidi-control and BOM characters: invisible, and U+202E shows names reversed. */
const INVISIBLE_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const STORAGE_ACCESS_KINDS = new Set(['public', 'sign', 'authenticated']);
// eslint-disable-next-line no-control-regex
const UNSAFE_SEGMENT_CHARS = /[\/\\?#%\u0000-\u001f\u007f]/;

/** Make a string safe as one zip path segment (no separators, no dot-dot, readable). */
export function sanitizePathPart(value) {
  return String(value ?? '')
    .replace(INVISIBLE_CHARS, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
}

/**
 * "<Name>_<Mobile>". Mobile is mandatory and unique in the app (employees.mobile NOT NULL + unique index),
 * so it keeps folders apart. If it is ever unusable (blank or nothing left after cleaning), the employee id
 * stands in so two employees never share a folder.
 */
export function kycFolderName(employee) {
  const name = sanitizePathPart(employee?.name) || 'employee';
  // "<name>_<Employee ID>" when the employee has one.
  const code = sanitizePathPart(employee?.emp_code);
  if (/[\p{L}\p{N}]/u.test(code)) return `${name}_${code}`;
  const mobile = sanitizePathPart(employee?.mobile);
  const unique = (/[\p{L}\p{N}]/u.test(mobile) ? mobile : '') || sanitizePathPart(employee?.id) || 'unknown';
  return `${name}_${unique}`;
}

/** "KYC_<Client Name>.zip" (same rule as frontend/src/lib/kycZip.js). */
export function kycZipFilename(clientName) {
  const name = String(clientName ?? '')
    .replace(INVISIBLE_CHARS, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return `KYC_${name || 'client'}.zip`;
}

/** Content-Disposition with an ASCII fallback and the exact UTF-8 name (RFC 6266 / 5987). */
export function kycZipContentDisposition(clientName) {
  const filename = kycZipFilename(clientName);
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Reject with `message` if `promise` has not settled within `ms`. */
export function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function extFromPath(path) {
  const last = String(path ?? '').split('?')[0].split('/').pop() || '';
  const m = /\.([a-z0-9]{1,8})$/i.exec(last);
  return m ? m[1].toLowerCase() : 'bin';
}

/**
 * Parse a Supabase Storage URL of THIS project into { bucket, path }.
 * Anything else → null, so it is never fetched: other hosts, non-storage paths, dot segments,
 * decoded separators / query / escape / control characters (storage-js does not re-encode the path,
 * so a decoded '/' or '?' would let a crafted URL reach other Supabase endpoints), and — when
 * `expectedBucket` is given — any other bucket.
 */
export function storageObjectFromUrl(url, supabaseUrl, expectedBucket) {
  let u;
  let base;
  try {
    u = new URL(String(url ?? '').trim());
    base = new URL(String(supabaseUrl ?? '').trim());
  } catch {
    return null;
  }
  if (u.origin !== base.origin || !u.pathname.startsWith(STORAGE_PREFIX)) return null;

  let segments;
  try {
    segments = u.pathname.slice(STORAGE_PREFIX.length).split('/').map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  const [kind, bucket, ...rest] = segments;
  if (!STORAGE_ACCESS_KINDS.has(kind) || !bucket || rest.length === 0) return null;
  if ([bucket, ...rest].some((s) => s === '' || s === '.' || s === '..' || UNSAFE_SEGMENT_CHARS.test(s))) return null;
  if (expectedBucket && bucket !== expectedBucket) return null;
  return { bucket, path: rest.join('/') };
}

function urlList(value, multi) {
  if (multi) {
    let arr = value;
    if (typeof arr === 'string' && arr.trim().startsWith('[')) {
      try {
        arr = JSON.parse(arr);
      } catch {
        arr = [];
      }
    }
    return (Array.isArray(arr) ? arr : []).map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  const s = String(value ?? '').trim();
  return s ? [s] : [];
}

function urlPathname(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Files for one employee folder: uploaded documents, then the signed offer letter (if any). */
export function kycFilesForEmployee(form, letter) {
  const files = [];
  for (const doc of KYC_DOCUMENT_FIELDS) {
    const urls = urlList(form?.[doc.field], doc.multi);
    urls.forEach((url, i) => {
      const base = doc.multi ? `${doc.name}-${i + 1}` : doc.name;
      files.push({
        name: `${base}.${extFromPath(urlPathname(url))}`,
        source: { kind: 'url', url, bucket: doc.bucket }
      });
    });
  }
  const signedPath = String(letter?.signed_pdf_path ?? '').trim();
  if (signedPath) {
    files.push({
      name: 'offer-letter-signed.pdf',
      source: { kind: 'storage', bucket: OFFER_LETTER_BUCKET, path: signedPath }
    });
  }
  return files;
}

/**
 * Stream a zip of `entries` ([{ folder, files }]) through `write(chunk)`.
 * Up to `concurrency` files are fetched at once (default 1) but written in entry order, so memory stays
 * at about `concurrency` files. Failures (and employees with no files) go to missing-files.txt.
 * `write` returning false means "wait for waitForDrain() before the next file".
 */
export async function writeKycZip({ entries, fetchFile, write, waitForDrain, concurrency = 1 }) {
  let zipError = null;
  let needDrain = false;
  let resolveFinished;
  const finished = new Promise((resolve) => {
    resolveFinished = resolve;
  });

  const zip = new Zip((err, chunk, final) => {
    if (err) {
      zipError = err;
      resolveFinished();
      return;
    }
    if (chunk && chunk.length > 0 && write(chunk) === false) needDrain = true;
    if (final) resolveFinished();
  });

  const drain = async () => {
    if (needDrain && waitForDrain) {
      needDrain = false;
      await waitForDrain();
    }
  };

  // Flatten to an ordered task list: one task per file, or a marker for an employee with no files.
  const tasks = [];
  const folderUses = new Map();
  for (const { folder: wanted, files } of entries || []) {
    // Never let two employees share a folder (files would overwrite each other on extract).
    const uses = (folderUses.get(wanted) || 0) + 1;
    folderUses.set(wanted, uses);
    const folder = uses === 1 ? wanted : `${wanted} (${uses})`;
    if (!files || files.length === 0) {
      tasks.push({ emptyFolder: folder });
      continue;
    }
    for (const file of files) tasks.push({ entryName: `${folder}/${file.name}`, source: file.source });
  }

  // Start fetches ahead (a sliding window), but consume results strictly in task order.
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  const startFetch = (task) =>
    task.source
      ? Promise.resolve()
          .then(() => fetchFile(task.source))
          .then(
            (data) => ({ data }),
            (err) => ({ err })
          )
      : Promise.resolve(null);
  const window = [];
  let nextToStart = 0;
  const fillWindow = () => {
    while (nextToStart < tasks.length && window.length < limit) window.push(startFetch(tasks[nextToStart++]));
  };
  fillWindow();

  const missing = [];
  let fileCount = 0;
  for (const task of tasks) {
    const outcome = await window.shift();
    fillWindow();
    if (task.emptyFolder) {
      missing.push(`${task.emptyFolder}/: no documents uploaded`);
      continue;
    }
    if (outcome.err) {
      missing.push(`${task.entryName}: ${outcome.err?.message || String(outcome.err)}`);
      continue;
    }
    let { data } = outcome;
    if (!(data instanceof Uint8Array) || data.length === 0) {
      missing.push(`${task.entryName}: empty file`);
      continue;
    }
    let entryName = task.entryName;
    if (isBankPassbookEntry(entryName)) {
      try {
        const compressed = await compressBankDocForDownload(data, entryName.split('/').pop());
        if (compressed?.buffer?.length) {
          data = compressed.buffer;
          const folder = entryName.slice(0, entryName.lastIndexOf('/'));
          entryName = folder ? `${folder}/${compressed.fileName}` : compressed.fileName;
        }
      } catch (err) {
        console.warn('[kyc-zip] bank document compression skipped:', err?.message || err);
      }
    }
    const entry = new ZipPassThrough(entryName);
    zip.add(entry);
    entry.push(data, true);
    if (zipError) throw zipError;
    fileCount += 1;
    await drain();
  }

  if (missing.length > 0) {
    const report = new ZipDeflate('missing-files.txt', { level: 6 });
    zip.add(report);
    report.push(
      strToU8(`These files could not be added to the zip:\r\n\r\n${missing.join('\r\n')}\r\n`),
      true
    );
  }

  zip.end();
  await finished;
  if (zipError) throw zipError;
  await drain();
  return { fileCount, missing };
}

/**
 * Backpressure helper for an HTTP response: wait() resolves on the next 'drain' and rejects once the
 * connection has closed. One shared 'close' listener for the whole download, so repeated waits
 * never pile up listeners. Call dispose() when the download is over.
 */
export function createDrainWaiter(stream) {
  let closed = Boolean(stream.destroyed || stream.writableEnded);
  let pending = null;

  const onDrain = () => {
    if (!pending) return;
    const { resolve } = pending;
    pending = null;
    resolve();
  };
  const onClose = () => {
    closed = true;
    stream.off('drain', onDrain);
    if (!pending) return;
    const { reject } = pending;
    pending = null;
    reject(new Error('client disconnected'));
  };
  stream.on('close', onClose);

  return {
    wait() {
      if (closed) return Promise.reject(new Error('client disconnected'));
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        stream.once('drain', onDrain);
      });
    },
    dispose() {
      stream.off('close', onClose);
      stream.off('drain', onDrain);
    }
  };
}
