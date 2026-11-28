'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../src/report');
const win = require('../src/platforms/windows');
const { maskSerials } = require('../src/cli');
const kb = require('../src/tests/keyboard');
const linux = require('../src/platforms/linux');
const mac = require('../src/platforms/macos');

const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/windows-hp-840g5.json'), 'utf8'));
const FIELDS = ['Category', 'Manufacturer', 'Model', 'Serial', 'Size', 'Speed', 'Info1', 'Info2', 'Info3', 'Tested', 'TestComment'];
const sample = JSON.parse(fs.readFileSync(path.join(__dirname, '../aiken-report-sample.json'), 'utf8'));

test('helpers', () => {
  assert.equal(R.gb(17179869184), '16 GB');
  assert.equal(R.diskSize(256060514304), '256 GB');
  assert.equal(R.diskSize(1e12), '1 TB');
  assert.equal(R.cpuGeneration('Intel(R) Core(TM) i5-8350U CPU @ 1.70GHz'), 'i5 8th GEN');
  assert.equal(R.cpuGeneration('Intel Core i5-1145G7'), 'i5 11th GEN');
  assert.equal(R.cpuGeneration('Intel Core i7-3520M'), 'i7 3rd GEN');
  assert.equal(R.cleanCpuName('Intel(R) Core(TM) i5-8350U CPU @ 1.70GHz'), 'Intel Core i5-8350U 1.70 GHz');
  assert.equal(R.vendor('Hewlett-Packard'), 'HP');
  assert.equal(R.memoryVendor('80AD'), 'HYNIX');
  assert.equal(R.clean('To Be Filled By O.E.M.'), '');
  assert.equal(R.diagonalInches(31, 17), '13.9"');
  assert.equal(R.stripMaker('HP EliteBook 840 G5', 'HP'), 'EliteBook 840 G5');
  assert.equal(R.wifiStandard('Intel(R) Dual Band Wireless-AC 8265'), 'AC');
  assert.equal(R.wifiStandard('Intel(R) Wi-Fi 6 AX201 160MHz'), 'AX');
  assert.equal(R.adapterModel('Intel(R) Ethernet Connection (4) I219-LM'), 'I219-LM');
  assert.equal(R.linkSpeedLabel('1 Gbps'), '1 GB');
  assert.equal(R.linkSpeedLabel('0 bps'), '');
});

test('battery health is capped at 100 and flags weak batteries', () => {
  const ok = R.batteryComponent({ design: 3685, full: 3752, unit: 'mAh', cycles: 10 });
  assert.equal(ok.Size, '100 %');
  assert.equal(ok.Tested, 'Working');
  const weak = R.batteryComponent({ design: 50000, full: 20000, cycles: 900 });
  assert.equal(weak.Size, '40 %');
  assert.equal(weak.Tested, 'Not Working');
  assert.equal(R.batteryComponent({ cycles: 1 }).Tested, 'Not Tested');
});

test('windows mapping produces every required component in the sample shape', () => {
  const { unit, components } = win.build(raw);
  const report = R.newReport({ ...unit, components });
  assert.deepEqual(Object.keys(report), Object.keys({ ...sample, sprgrddata: 0 }));
  for (const c of report.sprgrddata) assert.deepEqual(Object.keys(c).slice(0, FIELDS.length), FIELDS);
  const cats = (k) => report.sprgrddata.filter((c) => c.Category === k);
  assert.equal(report.Manufacturer, 'HP');
  assert.equal(cats('BOARD')[0].Info1, 'UEFI Q78 Ver. 01.31.00');
  assert.equal(cats('CPU')[0].Info2, 'i5 8th GEN');
  assert.equal(cats('RAM')[0].Info1, 'DDR4 SODIMM');
  assert.equal(cats('RAM')[0].Speed, '2400 MHz');
  const st = cats('STORAGE')[0];
  assert.equal(st.Info1, 'NVME SSD');
  assert.equal(st.Info2, 'SMART: OK');
  assert.equal(st.Info3, 'Hours: 4,416');
  assert.equal(cats('BATTERY')[0].Size, '67 %');
  assert.match(cats('BATTERY')[0].Info1, /Cycles: 649/);
  assert.equal(cats('LCD')[0].Info1, '1920x1080');
  assert.equal(cats('LCD')[0].Size, '13.9"');
  assert.deepEqual(cats('NETWORK').map((n) => n.Info1).sort(), ['BLUETOOTH', 'LAN', 'WIFI']);
});

test('multiple RAM modules and drives give one entry each', () => {
  const two = { ...raw, memory: [raw.memory[0], { ...raw.memory[0], serial: 'B' }], disks: [raw.disks[0], { ...raw.disks[0], number: 1 }] };
  const { components } = win.build(two);
  assert.equal(components.filter((c) => c.Category === 'RAM').length, 2);
  assert.equal(components.filter((c) => c.Category === 'STORAGE').length, 2);
});

test('missing SMART data is reported, not invented', () => {
  const sata = { ...raw, isAdmin: false, disks: [{ ...raw.disks[0], busType: 'SATA', nvme: null, powerOnHours: null }] };
  const { components, warnings } = win.build(sata);
  const st = components.find((c) => c.Category === 'STORAGE');
  assert.equal(st.Info3, '');
  assert.match(st.TestComment, /unavailable/);
  assert.ok(warnings.length > 0);
});

test('maskSerials replaces serials consistently', () => {
  const { unit, components } = win.build(raw);
  const masked = maskSerials(R.newReport({ ...unit, components: structuredClone(components) }));
  assert.match(masked.SerialNumber, /^SAMPLE\d{4}$/);
  assert.equal(masked.UnitID, masked.SerialNumber);
});

test('keyboard evaluation', () => {
  assert.deepEqual(kb.evaluate('AB2', 'b2a'), { ok: true, missing: [] });
  assert.deepEqual(kb.evaluate('AB2', 'a2'), { ok: false, missing: ['B'] });
  assert.equal(kb.randomSequence(8).length, 8);
});

test('linux parsers', () => {
  const mods = linux.parseDmidecodeMemory(`Memory Device\n\tSize: 8 GB\n\tForm Factor: SODIMM\n\tLocator: DIMM A\n\tType: DDR4\n\tSpeed: 3200 MT/s\n\tManufacturer: Samsung\n\tSerial Number: 123\n\tPart Number: M471\n\tConfigured Memory Speed: 3200 MT/s\n\nMemory Device\n\tSize: No Module Installed\n\tLocator: DIMM B\n`);
  assert.equal(mods.length, 1);
  assert.equal(mods[0].sizeBytes, 8 * 1024 ** 3);
  assert.equal(mods[0].speed, '3200');
  const edid = Buffer.alloc(128); edid[8] = 0x09; edid[9] = 0xe5; edid[10] = 0x2c; edid[11] = 0x07; edid[17] = 27; edid[21] = 31; edid[22] = 17;
  const e = linux.parseEdid(edid);
  assert.equal(e.maker, 'BOE'); assert.equal(e.year, 2017); assert.equal(e.widthCm, 31);
});

test('macos size parser', () => assert.equal(mac.sizeToBytes('512 GB'), 512e9));
