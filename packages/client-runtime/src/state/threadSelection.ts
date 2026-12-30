// Coder: only the helper the sidebar uses; upstream's selection state and bulk action plan serve
// the cut mobile app.
/** The selected keys that are available, in selection order. The same set when all of them are. */
export function availableSelectedKeys(
  selectedKeys: ReadonlySet<string>,
  availableKeys: ReadonlySet<string>,
): ReadonlySet<string> {
  const next = new Set<string>();
  for (const key of selectedKeys) {
    if (availableKeys.has(key)) next.add(key);
  }
  return next.size === selectedKeys.size ? selectedKeys : next;
}
