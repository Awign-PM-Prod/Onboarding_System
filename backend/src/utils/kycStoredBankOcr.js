import { supabaseAdmin } from '../supabase.js';

const KYC_DOCUMENTS_BUCKET = 'kyc-documents';
const KYC_DOC_VALIDATE_EDGE_FUNCTION =
  process.env.KYC_DOC_VALIDATE_EDGE_FUNCTION || 'kyc-document-validate';

function storagePathFromPublicUrl(fileUrl, bucket) {
  const rawUrl = String(fileUrl ?? '').trim();
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const marker = `/storage/v1/object/public/${bucket}/`;
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return null;
    const pathPart = parsed.pathname.slice(idx + marker.length);
    const normalized = decodeURIComponent(pathPart).replace(/^\/+/, '').trim();
    return normalized || null;
  } catch {
    return null;
  }
}

async function invokeKycDocValidateEdge({ kind, mimeType, imageBase64 }) {
  const supabaseUrl = String(process.env.SUPABASE_URL ?? '').trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to invoke edge functions.');
  }

  const endpoint = `${supabaseUrl}/functions/v1/${encodeURIComponent(KYC_DOC_VALIDATE_EDGE_FUNCTION)}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      kind,
      mime_type: mimeType,
      image_base64: imageBase64,
      expected_aadhaar_number: null,
      expected_pan_number: null,
      expected_uan_number: null,
    }),
  });

  const raw = await resp.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  if (!resp.ok) {
    const msg = body?.error || body?.message || `Edge function failed (${resp.status})`;
    throw new Error(msg);
  }
  return body;
}

/** OCR a stored bank passbook / cheque image. Returns extracted fields or null. */
export async function ocrStoredBankPassbook(url) {
  const path = storagePathFromPublicUrl(url, KYC_DOCUMENTS_BUCKET);
  if (!path) return null;
  const { data: blob, error } = await supabaseAdmin.storage.from(KYC_DOCUMENTS_BUCKET).download(path);
  if (error || !blob) throw error || new Error('Could not download stored bank document');
  const buffer = Buffer.from(await blob.arrayBuffer());
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  const mimeType = String(blob.type || '').startsWith('image/')
    ? blob.type
    : ext === 'png'
      ? 'image/png'
      : ext === 'webp'
        ? 'image/webp'
        : 'image/jpeg';
  const edgeResult = await invokeKycDocValidateEdge({
    kind: 'bank_passbook',
    mimeType,
    imageBase64: buffer.toString('base64'),
  });
  return edgeResult?.result?.extracted ?? edgeResult?.result ?? null;
}
