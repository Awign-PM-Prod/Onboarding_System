import assert from 'node:assert/strict';
import {
  clientIdsLosingLastPm,
  describePmAllocationChange,
  nextPrimaryProgramManagerId
} from '../src/utils/programManagerAllocationCore.js';
import { planAllocationChange } from '../src/utils/payrollLeadAllocationCore.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('planAllocationChange: one PM can gain and lose several clients', () => {
  assert.deepEqual(
    planAllocationChange({ current: ['a', 'b'], add: ['c', 'd'], remove: ['a'] }),
    { toAdd: ['c', 'd'], toRemove: ['a'] }
  );
});

check('nextPrimaryProgramManagerId: keep current primary when that PM remains', () => {
  assert.equal(
    nextPrimaryProgramManagerId({ currentPrimaryId: 'pm-1', remainingIds: ['pm-1', 'pm-2'] }),
    'pm-1'
  );
});

check('nextPrimaryProgramManagerId: pick another remaining PM when primary is removed', () => {
  assert.equal(
    nextPrimaryProgramManagerId({ currentPrimaryId: 'pm-1', remainingIds: ['pm-2'] }),
    'pm-2'
  );
});

check('nextPrimaryProgramManagerId: null when the last PM is removed', () => {
  assert.equal(nextPrimaryProgramManagerId({ currentPrimaryId: 'pm-1', remainingIds: [] }), null);
});

check('clientIdsLosingLastPm: flags clients whose only PM is being removed', () => {
  const pmsByClient = new Map([
    ['a', [{ id: 'pm-1' }]],
    ['b', [{ id: 'pm-1' }, { id: 'pm-2' }]]
  ]);
  assert.deepEqual(clientIdsLosingLastPm({ removeClientIds: ['a', 'b'], pmId: 'pm-1', pmsByClient }), ['a']);
  assert.deepEqual(clientIdsLosingLastPm({ removeClientIds: ['b'], pmId: 'pm-1', pmsByClient }), []);
});

check('describePmAllocationChange: names the clients, shortens long lists', () => {
  assert.equal(
    describePmAllocationChange('PM One', { added: ['Acme'], removed: ['Beta', 'Gamma'] }),
    'Allocated Acme to Program Manager PM One; removed Beta, Gamma from Program Manager PM One'
  );
  assert.equal(
    describePmAllocationChange('PM One', { added: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], removed: [] }),
    'Allocated A, B, C, D, E and 2 more to Program Manager PM One'
  );
});
