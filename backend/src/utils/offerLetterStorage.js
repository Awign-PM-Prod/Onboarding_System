/** Storage layout for offer letters (private bucket). Spec §9.4 (paths keyed by letter id). */
export const OFFER_LETTER_BUCKET = 'offer-letters';
export const OFFER_LETTER_SIGNED_URL_TTL_SECONDS = 600;
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function templateObjectPath(version) {
  return `templates/v${version}.docx`;
}

/** attemptId: one per signing attempt, so a failed/duplicate attempt never touches another attempt's files. */
export function letterObjectPaths(employeeId, letterId, attemptId = '') {
  const base = `${employeeId}/${letterId}`;
  const suffix = attemptId ? `-${attemptId}` : '';
  return {
    pdf: `${base}/offer-letter.pdf`,
    signature: `${base}/signature${suffix}.png`,
    signedPdf: `${base}/offer-letter-signed${suffix}.pdf`
  };
}
