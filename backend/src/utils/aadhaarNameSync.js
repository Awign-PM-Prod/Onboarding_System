import { WEAK_SINGLE_NAME_TOKENS, normalizeForNameMatch } from './nameMatch.js';

/**
 * Employee name follows the verified Aadhaar name.
 *
 * Small differences are applied automatically. A drastic change (possibly a
 * different person's Aadhaar) waits for the PM to confirm it during review.
 * "Waiting" is derived from the two names, so nothing extra is stored.
 */

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'sri', 'smt']);

/** Shared by many people, so matching on these alone says nothing. */
const MOHAMMED_VARIANTS = new Set([
  'md',
  'mohd',
  'mohammad',
  'mohammed',
  'mohamad',
  'mohamed',
  'muhammad',
  'muhammed',
]);
const COMMON_TOKENS = new Set([...WEAK_SINGLE_NAME_TOKENS, 'kumar', 'kumari', 'kaur', 'bibi', 'syed', 'sayed', 'sk']);

/** Same key for usual spelling variants: Sandeep/Sandip, Pooja/Puja, Aakash/Akash. */
function spellingKey(token) {
  if (MOHAMMED_VARIANTS.has(token)) return 'mohammed';
  return token
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/([bcdgjkpt])h/g, '$1')
    .replace(/ee/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/w/g, 'v')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
}

function parseName(name) {
  const tokens = normalizeForNameMatch(name)
    .split(' ')
    .filter((t) => t && !TITLES.has(t))
    .map((t) => ({
      key: spellingKey(t),
      initial: t.length === 1,
      common: COMMON_TOKENS.has(t) || MOHAMMED_VARIANTS.has(t),
    }));
  return {
    tokens,
    given: tokens.find((t) => !t.initial && !t.common)?.key ?? null,
  };
}

/** Every word of `part` appears in `whole`, on more than a common surname. */
function isContainedIn(part, whole) {
  const remaining = [...whole];
  const take = (matches) => {
    const i = remaining.findIndex(matches);
    return i === -1 ? null : remaining.splice(i, 1)[0];
  };
  let fullWordMatched = false;
  let distinctive = false;
  // Full words first, so an initial cannot use up a word that has an exact match.
  for (const token of [...part].sort((a, b) => Number(a.initial) - Number(b.initial))) {
    const match =
      take((t) => t.key === token.key) ??
      (token.initial ? take((t) => !t.common && t.key[0] === token.key[0]) : null);
    if (!match) return false;
    if (!token.initial) fullWordMatched = true;
    if (!match.common) distinctive = true;
  }
  return fullWordMatched && distinctive;
}

const rawKey = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** True when the two names may belong to different people. */
export function isDrasticNameChange(oldName, newName) {
  const oldRaw = rawKey(oldName);
  const newRaw = rawKey(newName);
  if (!oldRaw || oldRaw === newRaw) return false;

  const a = parseName(oldName);
  const b = parseName(newName);
  // Nothing comparable is left (for example a name in another script).
  if (a.tokens.length === 0 || b.tokens.length === 0) return true;

  const keys = (n) => n.tokens.map((t) => t.key);
  if (keys(a).join('') === keys(b).join('')) return false;
  if (keys(a).sort().join(' ') === keys(b).sort().join(' ')) return false;

  if (a.given && a.given === b.given) return false;
  return !isContainedIn(a.tokens, b.tokens) && !isContainedIn(b.tokens, a.tokens);
}

/** Name returned by Aadhaar for this form, or '' when Aadhaar is not verified. */
function verifiedAadhaarName(form) {
  if (form?.aadhaar_verified !== true) return '';
  return String(form.aad_name ?? '').trim();
}

/**
 * What to do with an employee's name given their job_app_form.
 * 'update'  – apply `name` now.
 * 'confirm' – drastic change: apply `name` only after the PM confirms.
 * 'none'    – nothing to do.
 */
export function planNameUpdate(currentName, form) {
  const current = String(currentName ?? '').trim();
  const aadhaarName = verifiedAadhaarName(form);
  if (!aadhaarName || aadhaarName === current) return { action: 'none', name: current };
  return {
    action: isDrasticNameChange(current, aadhaarName) ? 'confirm' : 'update',
    name: aadhaarName,
  };
}

/** Rehire keeps the verified details, so an accepted Aadhaar name wins over a typed one. */
export function planRehireName({ currentName, typedName, form }) {
  const current = String(currentName ?? '').trim();
  const aadhaarName = verifiedAadhaarName(form);
  if (aadhaarName && aadhaarName === current) return aadhaarName;
  const wanted = String(typedName ?? '').trim() || current;
  const plan = planNameUpdate(wanted, form);
  return plan.action === 'update' ? plan.name : wanted;
}
