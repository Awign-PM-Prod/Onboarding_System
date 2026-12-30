function uniqueIds(values) {
  const ids = [];
  const seen = new Set();
  for (const value of values) {
    const id = String(value ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function employeeIdsFromActivityRow(row) {
  const metaIds = Array.isArray(row?.metadata?.employee_ids) ? row.metadata.employee_ids : [];
  const extra = [];
  if (row?.metadata?.employee_id) extra.push(row.metadata.employee_id);
  if (String(row?.entity_type ?? '') === 'employee' && row?.entity_id) extra.push(row.entity_id);
  return uniqueIds([...metaIds, ...extra]);
}

export function formatActivityEmployeeLine(employee) {
  const name = String(employee?.name ?? '').trim();
  const empCode = String(employee?.emp_code ?? '').trim();
  return `${name} · Employee ID: ${empCode}`.trimEnd();
}

export function formatActivityEmployeesSummary(employees) {
  return (Array.isArray(employees) ? employees : [])
    .map((employee) => formatActivityEmployeeLine(employee))
    .filter((line) => line !== ' · Employee ID:')
    .join('; ');
}

export function activityDetailEmployeeFields(row) {
  const ids = employeeIdsFromActivityRow(row);
  const employees = Array.isArray(row?.employees) ? row.employees : [];
  if (ids.length === 0 && employees.length === 0) return [];

  return [
    { label: 'Employee Ids', value: ids.join(', ') },
    {
      label: 'Employee name',
      value: employees.map((employee) => String(employee?.name ?? '').trim()).filter(Boolean).join(', ')
    },
    {
      label: 'Employee ID',
      value: employees.map((employee) => String(employee?.emp_code ?? '').trim()).join(', ')
    }
  ];
}
