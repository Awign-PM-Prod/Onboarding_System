/** Download name for a client's KYC zip: "KYC_<Client Name>.zip", safe for Windows/macOS file names. */
export function kycZipFilename(clientName) {
  const name = String(clientName ?? '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return `KYC_${name || 'client'}.zip`;
}

/** Banner text for a failed KYC download. A TypeError means the stream broke mid-download (network / server abort). */
export function kycDownloadErrorMessage(err) {
  if (err instanceof TypeError) return 'The KYC download was interrupted before it finished. Please try again.';
  return err?.message || 'Could not download KYC documents.';
}

/** Rows whose KYC zip is downloading (several can run at once; each keeps its own spinner). */
export function withDownloadingId(ids, id) {
  return ids.includes(id) ? ids : [...ids, id];
}

export function withoutDownloadingId(ids, id) {
  return ids.filter((x) => x !== id);
}
