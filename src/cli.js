#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const R = require('./report');

const HELP = `laptop-diag: read-only hardware diagnostic that writes one JSON report per laptop.

Usage: node src/cli.js [options]

  --out <dir>        Output folder (default: ./output)
  --stdout           Print the JSON instead of writing a file
  --test keyboard    Run the interactive keyboard test and record it in "Tested"
  --mask-serials     Replace serial numbers/MACs with SAMPLE000n (safe to share)
  --unit-id <id>     Operator-supplied UnitID (default: laptop serial number)
  --lot-id <id>      Operator-supplied LotID
  --grade <A|B|C>    Operator-supplied Grade
  --user <name>      Operator name (default: logged-in OS user)
  -h, --help         Show this help
`;

function loadBackend() {
  switch (process.platform) {
    case 'win32': return require('./platforms/windows');
    case 'linux': return require('./platforms/linux');
    case 'darwin': return require('./platforms/macos');
    default: throw new Error(`Unsupported platform: ${process.platform}`);
  }
}

/** Replace every distinct serial/MAC with SAMPLE000n, consistently across the report. */
function maskSerials(report) {
  const seen = new Map();
  const mask = (v) => {
    if (!v) return v;
    if (!seen.has(v)) seen.set(v, `SAMPLE${String(seen.size + 1).padStart(4, '0')}`);
    return seen.get(v);
  };
  const serialUnit = report.SerialNumber;
  report.SerialNumber = mask(report.SerialNumber);
  if (report.UnitID === serialUnit) report.UnitID = report.SerialNumber;
  for (const c of report.sprgrddata) {
    c.Serial = mask(c.Serial);
    if (c.Category === 'BOARD') c.Info2 = c.Info2 ? '00000000-0000-0000-0000-000000000000' : '';
  }
  return report;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      out: { type: 'string', default: 'output' },
      stdout: { type: 'boolean', default: false },
      test: { type: 'string', multiple: true, default: [] },
      'mask-serials': { type: 'boolean', default: false },
      'unit-id': { type: 'string' }, 'lot-id': { type: 'string' },
      grade: { type: 'string' }, user: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (a.help) { process.stdout.write(HELP); return; }
  for (const t of a.test) if (t !== 'keyboard') throw new Error(`Unknown test "${t}" (available: keyboard)`);

  process.stderr.write('Reading hardware (read-only)...\n');
  const { unit, components, warnings } = await loadBackend().collect();

  // Keyboard entry is always present; it only has a result if the test was run.
  let kb = { tested: R.TESTED.NOT_RUN, comment: 'Test not run (use --test keyboard)' };
  if (a.test.includes('keyboard')) kb = await require('./tests/keyboard').run();
  components.push(R.component('KEYBOARD', { tested: kb.tested, comment: kb.comment }));

  let report = R.newReport({
    ...unit, components, unitId: a['unit-id'], lotId: a['lot-id'], grade: a.grade, user: a.user,
  });
  if (a['mask-serials']) report = maskSerials(report);
  const json = JSON.stringify(report, null, 2) + '\n';

  for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
  if (a.stdout) { process.stdout.write(json); return; }

  fs.mkdirSync(a.out, { recursive: true });
  const safe = (report.UnitID || report.SerialNumber || 'unknown').replace(/[^\w.-]+/g, '_');
  const file = path.join(a.out, `${safe}.json`);
  fs.writeFileSync(file, json);
  process.stderr.write(`Report written: ${file}\n`);
}

if (require.main === module) {
  main().catch((e) => { process.stderr.write(`error: ${e.message}\n`); process.exit(1); });
}

module.exports = { maskSerials };
