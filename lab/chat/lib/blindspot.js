'use strict';
// Loads the vendored Blindspot rules without modifying them. See vendor/blindspot/NOTICE.md.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.join(__dirname, '../vendor/blindspot/rules.js');
const source = fs.readFileSync(FILE, 'utf8');
// rules.js declares its functions at the top level of a browser script. Running it in an
// empty context and reading the names back gives the same engine the extension uses.
const engine = vm.runInNewContext(source + '\n;({ scanContent, RULES, CATALOG_VERSION });', {}, { filename: 'blindspot/rules.js' });

function scan(text) {
  // Array.from copies the results out of the vm context into ordinary arrays.
  return Array.from(engine.scanContent(String(text || ''), 'retrieved content').findings, (f) => ({
    id: f.id, name: f.name, severity: f.severity, note: f.note, matches: Array.from(f.matches)
  }));
}

module.exports = { scan, version: 'v0.2.1', catalog: engine.CATALOG_VERSION, rules: engine.RULES.length, file: FILE };
