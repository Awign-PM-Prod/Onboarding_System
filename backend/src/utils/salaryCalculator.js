/**
 * Monthly salary breakdown — a port of `Salary Calculator.xlsx` (sheet "Calculator").
 * All amounts are whole rupees; every ROUND in the sheet is round-half-up.
 * Spec: docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md §8.1
 */

const PF_CAP = 3000;
const EDLI_CAP = 125;
const EPF_ADMIN_CAP = 125;
/** Bonus and ESI switch off when Basic exceeds this (mirrors the sheet, which tests Basic). */
const ESI_BONUS_BASIC_THRESHOLD = 21000;

const BP = {
  HALF: 5000, // 50%
  PF: 1200, // 12%
  BONUS: 833, // 8.33%
  EDLI: 50, // 0.5%
  EPF_ADMIN: 50, // 0.5%
  EMPLOYER_ESI: 325, // 3.25%
  EMPLOYEE_ESI: 75, // 0.75%
  GRATUITY: 481 // 4.81%
};

/** Round-half-up of amount × basisPoints / 10000, exact for non-negative integers. */
export function pct(amount, basisPoints) {
  return Math.floor((amount * basisPoints * 2 + 10000) / 20000);
}

function wholeRupees(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/**
 * Forward calculation from "Remuneration" (Gross + Employer PF), exactly as the sheet does.
 * @returns {object} Breakdown; `valid` is false when Gross cannot cover Basic + Bonus.
 */
export function computeSalaryFromRemuneration({
  remuneration,
  minWage,
  gratuityApplicable = false,
  insuranceMonthly = 0
}) {
  const r = wholeRupees(remuneration);
  const floor = wholeRupees(minWage);
  const insurance = Math.max(0, wholeRupees(insuranceMonthly));

  const basic = Math.max(floor, pct(r, BP.HALF));
  const aboveThreshold = basic > ESI_BONUS_BASIC_THRESHOLD;
  const employerPf = Math.min(pct(basic, BP.PF), PF_CAP);
  const gross = r - employerPf;
  const bonus = aboveThreshold ? 0 : pct(basic, BP.BONUS);
  const hra = Math.min(pct(basic, BP.HALF), gross - (basic + bonus));
  const conveyance = gross - (basic + hra + bonus);

  const edli = Math.min(pct(basic, BP.EDLI), EDLI_CAP);
  const epfAdmin = Math.min(pct(basic, BP.EPF_ADMIN), EPF_ADMIN_CAP);
  const employerEsi = aboveThreshold ? 0 : pct(basic, BP.EMPLOYER_ESI);
  const employerLwf = 0;
  const gratuity = gratuityApplicable ? pct(basic, BP.GRATUITY) : 0;
  const ctc = gross + employerPf + edli + epfAdmin + employerEsi + employerLwf + gratuity;

  const employeePf = Math.min(pct(basic, BP.PF), PF_CAP);
  const employeeEsi = aboveThreshold ? 0 : pct(basic, BP.EMPLOYEE_ESI);
  const professionalTax = 0;
  const employeeLwf = 0;
  const totalDeductions = employeePf + employeeEsi + professionalTax + employeeLwf + insurance;
  const netPay = gross - totalDeductions;

  return {
    remuneration: r,
    basic,
    hra,
    conveyance,
    bonus,
    gross,
    employerPf,
    edli,
    epfAdmin,
    employerEsi,
    employerLwf,
    gratuity,
    ctc,
    employeePf,
    employeeEsi,
    professionalTax,
    employeeLwf,
    insurance,
    totalDeductions,
    netPay,
    valid: gross - basic - bonus >= 0
  };
}

/**
 * Find the breakdown whose Net Pay equals `netPay` exactly.
 * Net Pay is only approximately monotonic in Remuneration (per-component rounding can dip it by ₹1–2),
 * so binary-search to the neighbourhood, then scan a small window. Any rounding shortfall goes into Conveyance.
 */
export function solveSalaryFromNetPay({
  netPay,
  minWage,
  gratuityApplicable = false,
  insuranceMonthly = 0
}) {
  const target = Number(netPay);
  if (!Number.isFinite(target) || target <= 0 || !Number.isInteger(target)) {
    return { ok: false, error: 'Net Pay must be a positive whole number' };
  }
  const floor = Number(minWage);
  if (!Number.isFinite(floor) || floor < 0) {
    return { ok: false, error: 'Minimum wage is not configured' };
  }

  const opts = { minWage: floor, gratuityApplicable, insuranceMonthly };
  const at = (r) => computeSalaryFromRemuneration({ ...opts, remuneration: r });
  const hi = 2 * target + 20000;

  // Smallest remuneration that yields a valid (non-negative HRA/Conveyance) breakdown.
  let lo = 0;
  let up = hi;
  if (!at(up).valid) return { ok: false, error: `Net Pay ₹${target} could not be solved` };
  while (lo < up) {
    const mid = Math.floor((lo + up) / 2);
    if (at(mid).valid) up = mid;
    else lo = mid + 1;
  }
  const minValidR = lo;
  if (at(minValidR).netPay > target) {
    return { ok: false, error: `Net Pay ₹${target} is below the minimum possible for this minimum wage` };
  }

  // Largest R in [minValidR, hi] with netPay(R) <= target (binary search, then window scan).
  lo = minValidR;
  up = hi;
  while (lo < up) {
    const mid = Math.ceil((lo + up) / 2);
    if (at(mid).netPay <= target) lo = mid;
    else up = mid - 1;
  }
  let best = null;
  for (let r = Math.max(minValidR, lo - 10); r <= Math.min(hi, lo + 10); r += 1) {
    const b = at(r);
    if (b.valid && b.netPay <= target && (!best || r > best.remuneration)) best = b;
  }
  if (!best) return { ok: false, error: `Net Pay ₹${target} could not be solved` };

  const shortfall = target - best.netPay;
  return {
    ok: true,
    breakdown: {
      ...best,
      conveyance: best.conveyance + shortfall,
      gross: best.gross + shortfall,
      ctc: best.ctc + shortfall,
      netPay: best.netPay + shortfall
    }
  };
}
