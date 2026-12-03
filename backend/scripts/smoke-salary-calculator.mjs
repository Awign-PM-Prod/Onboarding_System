import assert from 'node:assert/strict';
import { computeSalaryFromRemuneration, solveSalaryFromNetPay, pct } from '../src/utils/salaryCalculator.js';

// pct is exact round-half-up in integer math
assert.equal(pct(11915, 50), 60);   // 59.575 -> 60
assert.equal(pct(20000, 833), 1666);
assert.equal(pct(11720, 75), 88);   // 87.9 -> 88

// Sheet example (Salary Calculator.xlsx, Calculator sheet)
const a = computeSalaryFromRemuneration({ remuneration: 40000, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
assert.deepEqual(
  [a.basic, a.hra, a.conveyance, a.bonus, a.gross, a.employerPf, a.edli, a.epfAdmin, a.employerEsi, a.gratuity, a.ctc, a.employeePf, a.employeeEsi, a.netPay],
  [20000, 10000, 5934, 1666, 37600, 2400, 100, 100, 650, 962, 41812, 2400, 150, 35050]);
assert.equal(a.valid, true);

// Basic > 21000: bonus/ESI off, PF/EDLI/admin capped
const b = computeSalaryFromRemuneration({ remuneration: 50000, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
assert.deepEqual([b.basic, b.employerPf, b.bonus, b.hra, b.conveyance, b.edli, b.epfAdmin, b.employerEsi, b.gratuity, b.ctc, b.employeeEsi, b.netPay],
  [25000, 3000, 0, 12500, 9500, 125, 125, 0, 1203, 51453, 0, 44000]);

// Min-wage floor + insurance, gratuity off
const c = computeSalaryFromRemuneration({ remuneration: 20000, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 257 });
assert.deepEqual([c.basic, c.employerPf, c.gross, c.bonus, c.hra, c.conveyance, c.edli, c.employerEsi, c.gratuity, c.ctc, c.employeeEsi, c.netPay],
  [11720, 1406, 18594, 976, 5860, 38, 59, 381, 0, 20499, 88, 16843]);

// Solver round-trips exactly
const s = solveSalaryFromNetPay({ netPay: 35050, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
assert.equal(s.ok, true); assert.equal(s.breakdown.ctc, 41812); assert.equal(s.breakdown.netPay, 35050);

// Solver exactness across a range
for (let n = 12000; n <= 60000; n += 137) {
  const r = solveSalaryFromNetPay({ netPay: n, minWage: 11720, gratuityApplicable: true, insuranceMonthly: 257 });
  assert.equal(r.ok, true, `net ${n}: ${r.error}`); assert.equal(r.breakdown.netPay, n);
  assert.ok(r.breakdown.hra >= 0 && r.breakdown.conveyance >= 0, `net ${n} negative component`);
  assert.equal(r.breakdown.ctc, r.breakdown.gross + r.breakdown.employerPf + r.breakdown.edli + r.breakdown.epfAdmin + r.breakdown.employerEsi + r.breakdown.employerLwf + r.breakdown.gratuity);
  assert.equal(r.breakdown.gross, r.breakdown.basic + r.breakdown.hra + r.breakdown.conveyance + r.breakdown.bonus);
}

// Review Focus 1: net below what the minimum wage allows
const low = solveSalaryFromNetPay({ netPay: 5000, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 0 });
assert.equal(low.ok, false); assert.match(low.error, /below the minimum/i);
assert.equal(solveSalaryFromNetPay({ netPay: 0, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 0 }).ok, false);
assert.equal(solveSalaryFromNetPay({ netPay: Number.NaN, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 0 }).ok, false);
console.log('smoke-salary-calculator: ok');
