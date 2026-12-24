import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { unzipSync, strFromU8 } from 'fflate';
import {
  KYC_DOCUMENT_FIELDS,
  sanitizePathPart,
  kycFolderName,
  extFromPath,
  storageObjectFromUrl,
  kycFilesForEmployee,
  writeKycZip,
  createDrainWaiter,
  withTimeout,
  kycZipFilename,
  kycZipContentDisposition
} from '../src/utils/kycZip.js';

function check(name, fn) {
  return Promise.resolve(fn()).then(() => console.log(`ok - ${name}`));
}

const S = 'https://abc.supabase.co';
const pub = (bucket, path) => `${S}/storage/v1/object/public/${bucket}/${path}`;

await check('KYC_DOCUMENT_FIELDS covers the 11 uploaded document columns', () => {
  assert.equal(KYC_DOCUMENT_FIELDS.length, 11);
  assert.deepEqual(KYC_DOCUMENT_FIELDS[0], { field: 'kyc_aadhar_front_url', name: 'aadhaar-front', bucket: 'kyc-documents' });
  assert.ok(KYC_DOCUMENT_FIELDS.every((d) => ['kyc-documents', 'qualification-certificates', 'bank-photo-documents', 'driving-licenses'].includes(d.bucket)));
  assert.ok(KYC_DOCUMENT_FIELDS.some((d) => d.field === 'qual_additional_certificates_url' && d.multi));
});

await check('storageObjectFromUrl: only this project storage URLs', () => {
  assert.deepEqual(storageObjectFromUrl(pub('kyc-documents', 'e1/pan.jpg') + '?t=1', S), {
    bucket: 'kyc-documents',
    path: 'e1/pan.jpg'
  });
  assert.deepEqual(storageObjectFromUrl(pub('kyc-documents', 'e1/my%20pan.jpg'), S), {
    bucket: 'kyc-documents',
    path: 'e1/my pan.jpg'
  });
  assert.equal(storageObjectFromUrl('http://169.254.169.254/x', S), null);
  assert.equal(storageObjectFromUrl('https://evil.com/storage/v1/object/public/a/b', S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'e1/../../secret'), S), null);
  assert.equal(storageObjectFromUrl('', S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'e1/pan.jpg'), ''), null);
});

await check('storageObjectFromUrl: encoded separators / query / escapes are rejected (no traversal)', () => {
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'a%2F..%2F..%2F..%2F..%2Fauth%2Fv1%2Fadmin%2Fusers'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'a%2Fb.jpg'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'rest%3Fselect=*'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'a%5C..%5Cb'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'a%23b'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'a%2525b'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc-documents', 'a%00b'), S), null);
  assert.equal(storageObjectFromUrl(pub('kyc%2Fdocuments', 'a.jpg'), S), null);
});

await check('storageObjectFromUrl: bucket must match the expected bucket when given', () => {
  assert.equal(storageObjectFromUrl(pub('offer-letters', 'e9/l9/offer-letter-signed.pdf'), S, 'kyc-documents'), null);
  assert.deepEqual(storageObjectFromUrl(pub('kyc-documents', 'e1/pan.jpg'), S, 'kyc-documents'), {
    bucket: 'kyc-documents',
    path: 'e1/pan.jpg'
  });
});

await check('kycFolderName: safe, readable folder names', () => {
  const unsafe = kycFolderName({ name: 'Amit / Kumar: "Das"', mobile: '9876543210' });
  assert.equal(unsafe, 'Amit - Kumar- -Das-_9876543210');
  assert.ok(!/[\\/:*?"<>|]/.test(unsafe));
  assert.ok(!kycFolderName({ name: '..', mobile: '1' }).includes('..'));
  assert.equal(kycFolderName({ name: 'राहुल शर्मा', mobile: '9' }), 'राहुल शर्मा_9');
  assert.equal(kycFolderName({ name: '', mobile: '9' }), 'employee_9');
  assert.equal(sanitizePathPart('  a   b  '), 'a b');
});

await check('kycFolderName: Employee ID when there is one, mobile otherwise', () => {
  assert.equal(kycFolderName({ name: 'Ravi', mobile: '9876543210', emp_code: 'AWG/101' }), 'Ravi_AWG-101');
  assert.equal(kycFolderName({ name: 'Ravi', mobile: '9876543210', emp_code: '  ' }), 'Ravi_9876543210');
});

await check('extFromPath', () => {
  assert.equal(extFromPath('a/b/c.PDF'), 'pdf');
  assert.equal(extFromPath('a/b'), 'bin');
  assert.equal(extFromPath('a.b/c'), 'bin');
});

const form = {
  kyc_aadhar_front_url: pub('kyc-documents', 'e1/front.jpg'),
  kyc_pan_card_url: pub('kyc-documents', 'e1/pan.png'),
  qual_additional_certificates_url: [pub('qualification-certificates', 'e1/a.pdf'), pub('qualification-certificates', 'e1/b.jpg')],
  bp_passport_photo_url: '   '
};
const letter = { signed_pdf_path: 'e1/l1/offer-letter-signed-x.pdf' };

await check('kycFilesForEmployee: names, order and offer letter source', () => {
  const files = kycFilesForEmployee(form, letter);
  assert.deepEqual(
    files.map((f) => f.name),
    ['aadhaar-front.jpg', 'pan-card.png', 'additional-certificate-1.pdf', 'additional-certificate-2.jpg', 'offer-letter-signed.pdf']
  );
  assert.deepEqual(files[0].source, { kind: 'url', url: form.kyc_aadhar_front_url, bucket: 'kyc-documents' });
  assert.equal(files[2].source.bucket, 'qualification-certificates');
  assert.deepEqual(files[4].source, { kind: 'storage', bucket: 'offer-letters', path: 'e1/l1/offer-letter-signed-x.pdf' });
  assert.equal(kycFilesForEmployee(form, null).length, 4);
  assert.deepEqual(kycFilesForEmployee(null, null), []);
});

const bytesFor = (name) => new TextEncoder().encode(`content of ${name}`);

async function zipToMemory(entries, fetchFile) {
  const chunks = [];
  const result = await writeKycZip({ entries, fetchFile, write: (c) => (chunks.push(c), true) });
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.length;
  }
  return { result, files: unzipSync(all) };
}

await check('writeKycZip: folders, bytes round-trip, failures listed in missing-files.txt', async () => {
  const amit = kycFolderName({ name: 'Amit Das', mobile: '9876543210' });
  const priya = kycFolderName({ name: 'प्रिया', mobile: '9123456780' });
  const entries = [
    { folder: amit, files: kycFilesForEmployee(form, letter) },
    { folder: priya, files: kycFilesForEmployee({ kyc_pan_card_url: pub('kyc-documents', 'e2/pan.png') }, null) }
  ];
  const { result, files } = await zipToMemory(entries, async (source) => {
    if (source.kind === 'url' && source.url.includes('e2/pan.png')) throw new Error('boom');
    return bytesFor(source.url || source.path);
  });
  assert.deepEqual(Object.keys(files).sort(), [
    `${amit}/aadhaar-front.jpg`,
    `${amit}/additional-certificate-1.pdf`,
    `${amit}/additional-certificate-2.jpg`,
    `${amit}/offer-letter-signed.pdf`,
    `${amit}/pan-card.png`,
    'missing-files.txt'
  ].sort());
  assert.equal(strFromU8(files[`${amit}/offer-letter-signed.pdf`]), 'content of e1/l1/offer-letter-signed-x.pdf');
  assert.ok(strFromU8(files['missing-files.txt']).includes(`${priya}/pan-card.png: boom`));
  assert.equal(result.fileCount, 5);
  assert.equal(result.missing.length, 1);
});

await check('writeKycZip: no missing-files.txt when everything is fetched', async () => {
  const { result, files } = await zipToMemory(
    [{ folder: 'A_1', files: kycFilesForEmployee({ kyc_pan_card_url: pub('kyc-documents', 'x.jpg') }, null) }],
    async () => bytesFor('x')
  );
  assert.deepEqual(Object.keys(files), ['A_1/pan-card.jpg']);
  assert.deepEqual(result, { fileCount: 1, missing: [] });
});

await check('writeKycZip: waits for drain when write signals backpressure', async () => {
  let drains = 0;
  await writeKycZip({
    entries: [{ folder: 'A_1', files: kycFilesForEmployee({ kyc_pan_card_url: pub('kyc-documents', 'x.jpg') }, null) }],
    fetchFile: async () => bytesFor('x'),
    write: () => false,
    waitForDrain: async () => {
      drains += 1;
    }
  });
  assert.ok(drains >= 1);
});

await check('writeKycZip: an employee with no documents is listed, not silently dropped', async () => {
  const { result, files } = await zipToMemory([{ folder: 'Ravi_1', files: [] }], async () => bytesFor('x'));
  assert.deepEqual(Object.keys(files), ['missing-files.txt']);
  assert.ok(strFromU8(files['missing-files.txt']).includes('Ravi_1/: no documents uploaded'));
  assert.equal(result.fileCount, 0);
});

await check('createDrainWaiter: many waits leave no listeners behind', async () => {
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  const waiter = createDrainWaiter(res);
  for (let i = 0; i < 25; i += 1) {
    const p = waiter.wait();
    res.emit('drain');
    await p;
  }
  assert.equal(res.listenerCount('drain'), 0);
  assert.equal(res.listenerCount('close'), 1);
  assert.equal(res.listenerCount('error'), 0);
  waiter.dispose();
  assert.equal(res.listenerCount('close'), 0);
});

await check('createDrainWaiter: a closed connection rejects pending and later waits', async () => {
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  const waiter = createDrainWaiter(res);
  const pending = waiter.wait();
  res.emit('close');
  await assert.rejects(pending, /client disconnected/);
  await assert.rejects(waiter.wait(), /client disconnected/);
  assert.equal(res.listenerCount('drain'), 0);
  waiter.dispose();
});

await check('kycFolderName: mobile is the unique part; employee id if mobile is unusable', () => {
  assert.equal(kycFolderName({ id: 'e-1', name: 'Amit', mobile: '9876543210' }), 'Amit_9876543210');
  assert.equal(kycFolderName({ id: 'e-123', name: 'Amit', mobile: '' }), 'Amit_e-123');
  assert.equal(kycFolderName({ id: 'e-124', name: 'Amit', mobile: '...' }), 'Amit_e-124');
  assert.notEqual(
    kycFolderName({ id: 'a1', name: 'Amit', mobile: null }),
    kycFolderName({ id: 'a2', name: 'Amit', mobile: null })
  );
});

await check('sanitizePathPart: strips bidi controls and invisible characters', () => {
  assert.equal(sanitizePathPart('Ra\u202Ejesh\u200B'), 'Rajesh');
  assert.equal(sanitizePathPart('\uFEFFAmit\u2066 Das\u2069'), 'Amit Das');
  assert.equal(sanitizePathPart('राहुल शर्मा'), 'राहुल शर्मा');
});

await check('writeKycZip: duplicate folder names never overwrite each other', async () => {
  const one = kycFilesForEmployee({ kyc_pan_card_url: pub('kyc-documents', 'a.jpg') }, null);
  const { files } = await zipToMemory(
    [{ folder: 'Amit_1', files: one }, { folder: 'Amit_1', files: one }, { folder: 'Amit_1', files: one }],
    async () => bytesFor('x')
  );
  assert.deepEqual(Object.keys(files), ['Amit_1/pan-card.jpg', 'Amit_1 (2)/pan-card.jpg', 'Amit_1 (3)/pan-card.jpg']);
});

await check('withTimeout: slow fetches fail with a message, fast ones pass through', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 20, 'storage timed out'), /storage timed out/);
  assert.equal(await withTimeout(Promise.resolve(7), 1000, 'x'), 7);
  await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 1000, 'x'), /boom/);
});

await check('kycZipFilename / kycZipContentDisposition: proper name for direct downloads too', () => {
  assert.equal(kycZipFilename('Acme / Ltd'), 'KYC_Acme - Ltd.zip');
  assert.equal(kycZipFilename('  '), 'KYC_client.zip');
  assert.equal(
    kycZipContentDisposition('Acme / Ltd'),
    `attachment; filename="KYC_Acme - Ltd.zip"; filename*=UTF-8''KYC_Acme%20-%20Ltd.zip`
  );
  assert.equal(
    kycZipContentDisposition('टाटा'),
    `attachment; filename="KYC_____.zip"; filename*=UTF-8''KYC_${encodeURIComponent('टाटा')}.zip`
  );
});

await check('writeKycZip: fetches several files at once (capped) and keeps zip order', async () => {
  const entries = [];
  for (let e = 1; e <= 4; e += 1) {
    const form = {
      kyc_aadhar_front_url: pub('kyc-documents', `e${e}/f.jpg`),
      kyc_aadhar_back_url: pub('kyc-documents', `e${e}/b.jpg`),
      kyc_pan_card_url: pub('kyc-documents', `e${e}/p.jpg`)
    };
    entries.push({ folder: `E${e}_${e}`, files: kycFilesForEmployee(form, null) });
  }
  let inFlight = 0;
  let maxInFlight = 0;
  const chunks = [];
  const result = await writeKycZip({
    entries,
    concurrency: 4,
    write: (c) => (chunks.push(c), true),
    fetchFile: async (source) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Later files finish first, to prove output order does not follow finish order.
      const delay = source.url.endsWith('f.jpg') ? 30 : source.url.endsWith('b.jpg') ? 15 : 1;
      await new Promise((r) => setTimeout(r, delay));
      inFlight -= 1;
      if (source.url.includes('e3/b.jpg')) throw new Error('boom');
      return bytesFor(source.url);
    }
  });
  assert.equal(maxInFlight, 4);
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; }
  const names = Object.keys(unzipSync(all));
  assert.deepEqual(names, [
    'E1_1/aadhaar-front.jpg', 'E1_1/aadhaar-back.jpg', 'E1_1/pan-card.jpg',
    'E2_2/aadhaar-front.jpg', 'E2_2/aadhaar-back.jpg', 'E2_2/pan-card.jpg',
    'E3_3/aadhaar-front.jpg', 'E3_3/pan-card.jpg',
    'E4_4/aadhaar-front.jpg', 'E4_4/aadhaar-back.jpg', 'E4_4/pan-card.jpg',
    'missing-files.txt'
  ]);
  assert.equal(result.fileCount, 11);
  assert.deepEqual(result.missing, ['E3_3/aadhaar-back.jpg: boom']);
});

await check('writeKycZip: default is one file at a time', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const files = kycFilesForEmployee({ kyc_aadhar_front_url: pub('kyc-documents', 'a.jpg'), kyc_pan_card_url: pub('kyc-documents', 'b.jpg') }, null);
  await writeKycZip({
    entries: [{ folder: 'A_1', files }],
    write: () => true,
    fetchFile: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return bytesFor('x');
    }
  });
  assert.equal(maxInFlight, 1);
});

console.log('kyc-zip smoke: all passed');
