const normalize = value => value.normalize('NFKC').toLowerCase();

export function filterLibraries(libraries, group, query) {
  const text = normalize(query.trim());
  if (group === 'all' && !text) return libraries;
  return libraries.filter(item => {
    const type = item.media_type === 'magazine' ? 'magazine' : 'photo';
    return (group === 'all' || group === type) && (!text || normalize(item.name).includes(text));
  });
}

// Only change matching rows. The parent still owns the last confirmed Set.
export function updateSelection(selected, items, value) {
  const next = new Set(selected);
  for (const { id } of items) {
    if (value) next.add(String(id));
    else next.delete(String(id));
  }
  return next;
}
