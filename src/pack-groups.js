// Only references are shared. Each group owns its low-to-high priority order.
export function restoreGroups(saved, diskIds) {
  const available = new Set(diskIds);
  const groups = [];
  for (const group of Array.isArray(saved?.groups) ? saved.groups : []) {
    if (typeof group?.name !== 'string' || !group.name.trim() || !Array.isArray(group.ids)) continue;
    groups.push({ name: group.name, ids: [...new Set(group.ids.filter(id => available.has(id)))] });
  }
  if (!groups.length) groups.push({ name: '默认', ids: [] });
  const active = Number.isInteger(saved?.active) && groups[saved.active] ? saved.active : 0;
  // Legacy imports and interrupted writes must never leave a pack inaccessible.
  const known = new Set(groups.flatMap(group => group.ids));
  groups[active].ids.push(...diskIds.filter(id => !known.has(id)));
  return { active, groups };
}

export function editGroup(state, action, input) {
  const next = structuredClone(state);
  const { groups, active } = next;
  if (action === 'delete') {
    if (groups.length === 1 || groups[active].ids.length) throw new Error('只能删除空分组。');
    groups.splice(active, 1);
    next.active = Math.min(active, groups.length - 1);
  } else if (action === 'switch') {
    if (!groups[input]) throw new Error('分组不存在。');
    next.active = input;
  } else {
    const name = input.trim();
    if (!name) throw new Error('请输入分组名称。');
    if (groups.some(group => group.name === name)) throw new Error('分组名称已存在。');
    if (action === 'rename') groups[active].name = name;
    else next.active = groups.push({ name, ids: action === 'copy' ? [...groups[active].ids] : [] }) - 1;
  }
  return next;
}
