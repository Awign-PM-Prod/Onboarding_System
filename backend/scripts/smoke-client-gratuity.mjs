import assert from 'node:assert/strict';
import { diffClientCoreFields } from '../src/utils/clientPolicyDiff.js';
import { CLIENT_CSV_HEADERS, csvRowToClientPayload, clientToExportRow } from '../src/utils/clientCsv.js';

// Activity log records a gratuity toggle.
const changes = diffClientCoreFields({ gratuity_applicable: false }, { gratuity_applicable: true });
assert.ok(changes.includes('Gratuity: disabled → enabled'), `expected gratuity change, got ${JSON.stringify(changes)}`);
assert.deepEqual(
  diffClientCoreFields({ gratuity_applicable: true }, { gratuity_applicable: true }).filter((c) => c.startsWith('Gratuity')),
  []
);

// CSV carries gratuity_applicable (optional column, defaults to false).
assert.ok(CLIENT_CSV_HEADERS.includes('gratuity_applicable'));
assert.equal(csvRowToClientPayload({ client_name: 'A' }).gratuity_applicable, false);
assert.equal(csvRowToClientPayload({ client_name: 'A', gratuity_applicable: 'true' }).gratuity_applicable, true);
assert.equal(csvRowToClientPayload({ client_name: 'A', gratuity_applicable: 'Yes' }).gratuity_applicable, true);
assert.equal(csvRowToClientPayload({ client_name: 'A', gratuity_applicable: 'No' }).gratuity_applicable, false);
assert.equal(clientToExportRow({ gratuity_applicable: true }).gratuity_applicable, 'Yes');
assert.equal(clientToExportRow({ gratuity_applicable: false }).gratuity_applicable, 'No');
assert.equal(clientToExportRow({ insurance_applicable: false }).insurance_applicable, 'No');
assert.equal(clientToExportRow({}).require_license_upload, 'Yes');
console.log('smoke-client-gratuity: ok');
