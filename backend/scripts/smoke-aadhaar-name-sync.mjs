import assert from 'node:assert/strict';
import { isDrasticNameChange, planNameUpdate, planRehireName } from '../src/utils/aadhaarNameSync.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const same = (a, b) => {
  assert.equal(isDrasticNameChange(a, b), false, `${a} -> ${b} should update automatically`);
  assert.equal(isDrasticNameChange(b, a), false, `${b} -> ${a} should update automatically`);
};
const drastic = (a, b) => {
  assert.equal(isDrasticNameChange(a, b), true, `${a} -> ${b} should need PM confirmation`);
  assert.equal(isDrasticNameChange(b, a), true, `${b} -> ${a} should need PM confirmation`);
};

check('small differences update automatically', () => {
  same('Rahul Sharma', 'RAHUL  SHARMA');
  same('Rahul', 'RAHUL SHARMA');
  same('Rahul K Sharma', 'Rahul Sharma');
  same('Rahul Kumar', 'Rahul Sharma');
  same('Mohd Imran', 'Mohammed Imran');
  same('Mohd. Khan', 'Mohammed Khan');
  same('Mr. Suresh Yadav', 'Suresh Yadv');
  same('Priya Sharma', 'Priya Verma');
  same('Sharma Rahul', 'Rahul Kumar Sharma');
  same('Reddy Kumar', 'Kumar Reddy');
  same('R Sharma', 'Rahul Sharma');
  same('K Suresh', 'Suresh Kumar');
  same('Ram Kumar', 'Ramkumar');
  same('Sandeep Singh', 'Sandip Singh');
  same('Pooja Devi', 'Puja Kumari');
  same('Aakash Jain', 'Akash Jain');
});

check('a different person needs PM confirmation', () => {
  drastic('Rahul Sharma', 'Priya Verma');
  drastic('Rahul Sharma', 'Amit Sharma');
  drastic('Rahul Deshmukh', 'Amit Deshmukh');
  drastic('Deshmukh Amit', 'Rahul Deshmukh');
  drastic('Mohd Imran', 'Mohammed Irfan');
  drastic('Ramesh Yadav', 'Rakesh Yadav');
  drastic('R Deshmukh', 'Amit Deshmukh');
  drastic('R Sharma', 'Amit Sharma');
  drastic('Sharma', 'Amit Sharma');
  drastic('Singh Rahul', 'Singh Amit');
});

check('names that cannot be compared need PM confirmation', () => {
  drastic('राहुल शर्मा', 'Rahul Sharma');
  same('राहुल शर्मा', 'राहुल शर्मा');
  // Different given name written in another script.
  drastic('राहुल शर्मा', 'अमित शर्मा');
});

check('a blank current name is simply filled in', () => {
  assert.equal(isDrasticNameChange('', 'Rahul Sharma'), false);
  assert.equal(isDrasticNameChange(null, 'Rahul Sharma'), false);
});

const verified = (aad_name) => ({ aadhaar_verified: true, aad_name });

check('planNameUpdate', () => {
  assert.deepEqual(planNameUpdate('Rahul', verified('RAHUL SHARMA')), { action: 'update', name: 'RAHUL SHARMA' });
  // Case-only change still updates: the name is kept exactly as Aadhaar returns it.
  assert.deepEqual(planNameUpdate('Rahul Sharma', verified('RAHUL SHARMA')), { action: 'update', name: 'RAHUL SHARMA' });
  assert.deepEqual(planNameUpdate('RAHUL SHARMA', verified('RAHUL SHARMA')), { action: 'none', name: 'RAHUL SHARMA' });
  assert.deepEqual(planNameUpdate('Rahul Sharma', verified('Priya Verma')), { action: 'confirm', name: 'Priya Verma' });
});

check('unverified or missing Aadhaar details never change the name', () => {
  for (const form of [
    null,
    {},
    { aadhaar_verified: false, aad_name: 'Priya Verma' },
    { aadhaar_verified: true, aad_name: null },
    { aadhaar_verified: true, aad_name: '  ' }
  ]) {
    assert.deepEqual(planNameUpdate('Rahul', form), { action: 'none', name: 'Rahul' });
  }
});

check('planRehireName', () => {
  const form = verified('RAHUL SHARMA');
  // Already on the Aadhaar name: a typed name is ignored.
  assert.equal(planRehireName({ currentName: 'RAHUL SHARMA', typedName: 'Amit Verma', form }), 'RAHUL SHARMA');
  // Not synced yet, small difference: take the Aadhaar name.
  assert.equal(planRehireName({ currentName: 'Rahul', typedName: '', form }), 'RAHUL SHARMA');
  // Drastic and never confirmed: keep what the PM typed, so the review asks.
  assert.equal(planRehireName({ currentName: 'Priya', typedName: 'Priya Verma', form }), 'Priya Verma');
  // No verified Aadhaar: as before.
  assert.equal(planRehireName({ currentName: 'Rahul', typedName: 'Rahul S', form: null }), 'Rahul S');
  assert.equal(planRehireName({ currentName: 'Rahul', typedName: '', form: null }), 'Rahul');
});

console.log('aadhaar name sync: all checks passed');
