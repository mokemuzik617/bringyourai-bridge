// Shared by the bridge and the host file store; never use untrusted names as storage IDs.
export function sanitizeFileName(name: string): string {
  const leaf = name.split(/[\\/]/).at(-1) ?? '';
  let safe = leaf.replace(/[\x00-\x1f\x7f]/g, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100).replace(/[. ]+$/, '');
  if (!safe || safe === '.' || safe === '..') safe = 'file';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(safe)) safe = `_${safe}`.slice(0, 100);
  return safe;
}
