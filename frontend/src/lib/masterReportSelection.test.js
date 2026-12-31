import { describe, expect, it } from 'vitest';
import {
  MASTER_REPORT_SELECT_WARNING,
  allVisibleSelected,
  masterReportDownloadPlan,
  selectVisibleClients,
  toggleClientId,
  untickAllClients
} from './masterReportSelection';

const visible = ['c1', 'c2', 'c3'];

describe('master report client selection', () => {
  it('toggles one client without dropping the others', () => {
    expect([...toggleClientId(new Set(['c1']), 'c2')].sort()).toEqual(['c1', 'c2']);
    expect([...toggleClientId(new Set(['c1', 'c2']), 'c1')]).toEqual(['c2']);
  });

  it('Select all ticks only the visible clients and keeps hidden ticks', () => {
    expect([...selectVisibleClients(new Set(['hidden']), visible)].sort()).toEqual([
      'c1',
      'c2',
      'c3',
      'hidden'
    ]);
  });

  it('Untick all clears visible and hidden selections', () => {
    expect([...untickAllClients()]).toEqual([]);
  });

  it('treats Select all as complete only when every visible client is ticked', () => {
    expect(allVisibleSelected(new Set(['c1', 'c2']), visible)).toBe(false);
    expect(allVisibleSelected(new Set(['c1', 'c2', 'c3', 'hidden']), visible)).toBe(true);
    expect(allVisibleSelected(new Set(), [])).toBe(false);
  });

  it('warns when Master report is clicked with nothing ticked', () => {
    expect(masterReportDownloadPlan(new Set())).toEqual({
      ok: false,
      warning: MASTER_REPORT_SELECT_WARNING
    });
    expect(MASTER_REPORT_SELECT_WARNING).toMatch(/select at least one client/i);
    expect(MASTER_REPORT_SELECT_WARNING).toMatch(/select all/i);
  });

  it('downloads only the ticked clients, including ones hidden by the filter', () => {
    expect(masterReportDownloadPlan(new Set(['c2', 'hidden']))).toEqual({
      ok: true,
      clientIds: ['c2', 'hidden']
    });
  });
});
