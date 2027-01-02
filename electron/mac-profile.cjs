'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Keep the library outside the application-named folder watched by uninstallers.
function macProfile(home) {
  const support = path.join(home, 'Library', 'Application Support');
  const storage = path.join(support, 'Schachbibliothek');
  const legacy = path.join(support, 'Ruru Chess 5 Privat');
  if (!fs.existsSync(storage) && fs.existsSync(legacy)) return legacy;
  return path.join(storage, 'Ruru5');
}

function checkLibrary(profile) {
  const dir = path.join(profile, 'Documents', 'Ruru');
  const catalog = path.join(dir, '.knightbase', 'library.json');
  // The marker belongs to the storage directory, so a missing profile cannot
  // be mistaken for a first launch.
  if (!fs.existsSync(path.join(path.dirname(profile), '.ruru5'))) return;
  const entries = JSON.parse(fs.readFileSync(catalog, 'utf8'));
  if (!Array.isArray(entries) || !entries.some(entry => typeof entry.file === 'string' && fs.existsSync(entry.file))) {
    throw new Error(catalog);
  }
}

module.exports = { macProfile, checkLibrary };
