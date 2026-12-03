const fs = require('fs');
const path = require('path');

// Write `content` to <dir>/<filename> on this machine, replacing any file of
// the same name. `dir` must be absolute; it is created if missing. The name
// is reduced to its base so it cannot escape `dir`. Returns the full path.
function saveToDir(dir, filename, content) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('No folder given');
  dir = dir.trim();
  if (!path.isAbsolute(dir)) throw new Error(`Folder must be an absolute path (e.g. D:\\exports): ${dir}`);
  const name = path.basename(String(filename || ''));
  if (!name || name === '.' || name === '..') throw new Error('Invalid file name');
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, name);
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

module.exports = { saveToDir };
