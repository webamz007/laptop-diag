'use strict';
// Windows backend: runs windows-collect.ps1 (read-only) and maps its JSON to report components.

const path = require('node:path');
const { execFile } = require('node:child_process');
const R = require('../report');

const arr = (v) => (v == null ? [] : [].concat(v));

const MEM_TYPE = { 20: 'DDR', 21: 'DDR2', 24: 'DDR3', 26: 'DDR4', 27: 'LPDDR', 28: 'LPDDR2', 29: 'LPDDR3', 30: 'LPDDR4', 34: 'DDR5', 35: 'LPDDR5' };
const MEM_FORM = { 9: 'DIMM', 11: 'SOLDERED', 12: 'SODIMM' };

function collectRaw() {
  const script = path.join(__dirname, 'windows-collect.ps1');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`PowerShell collector failed: ${stderr || err.message}`));
        try { resolve(JSON.parse(stdout.replace(/^﻿/, ''))); } catch (e) {
          reject(new Error(`Collector returned invalid JSON: ${e.message}`));
        }
      });
  });
}

/** Pure mapping: raw collector JSON -> { unit, components, warnings }. Unit-tested with a fixture. */
function build(raw) {
  const { clean, component, TESTED } = R;
  const warnings = [...arr(raw.warnings)];
  const sys = raw.system || {};
  const components = [];

  // BOARD + BIOS
  const fw = raw.bios?.firmwareType === 2 ? 'UEFI' : raw.bios?.firmwareType === 1 ? 'BIOS' : 'BIOS';
  components.push(component('BOARD', {
    manufacturer: R.vendor(raw.board?.manufacturer), model: raw.board?.product, serial: raw.board?.serial,
    size: R.gb(sys.totalMemory), info1: `${fw} ${clean(raw.bios?.version)}`.trim(),
    info2: clean(sys.uuid), info3: raw.memSlots ? `RAM slots: ${raw.memSlots}` : '',
  }));

  // CPU
  for (const c of arr(raw.cpus)) {
    components.push(component('CPU', {
      manufacturer: R.vendor(c.manufacturer), model: R.stripMaker(R.cleanCpuName(c.name), 'INTEL'), size: c.cores,
      speed: R.cpuBaseGhz(c.name, c.maxMHz), info2: R.cpuGeneration(c.name),
      info3: c.threads ? `Threads: ${c.threads}` : '',
    }));
  }

  // RAM: one entry per module
  for (const m of arr(raw.memory)) {
    const speed = m.configuredSpeed || m.speed;
    components.push(component('RAM', {
      manufacturer: R.memoryVendor(m.manufacturer), model: m.partNumber, serial: m.serial,
      size: R.gb(m.capacity), speed: speed ? `${speed} MHz` : '',
      info1: [MEM_TYPE[m.type], MEM_FORM[m.formFactor]].filter(Boolean).join(' '),
      info3: m.locator ? `Slot: ${clean(m.locator)}` : '',
    }));
  }

  // STORAGE: one entry per drive
  for (const d of arr(raw.disks)) {
    const bus = d.busType === 'NVMe' ? 'NVME' : d.busType === 'USB' ? 'USB' : '';
    const kind = d.mediaType === 'SSD' ? 'SSD' : d.mediaType === 'HDD' ? 'HDD' : 'UNKNOWN';
    const n = d.nvme;
    const hours = n ? n.PowerOnHours : d.powerOnHours;
    let smart; let tested; let comment = '';
    if (n) {
      const bad = n.CriticalWarning !== 0 || n.MediaErrors > 0 || /unhealthy/i.test(d.health);
      smart = bad ? 'SMART: FAILING' : 'SMART: OK';
      tested = bad ? TESTED.FAILED : TESTED.WORKING;
      comment = `NVMe health log: ${n.PercentUsed}% life used, ${n.MediaErrors} media errors, ${n.UnsafeShutdowns} unsafe shutdowns`;
    } else if (/healthy/i.test(d.health)) {
      smart = 'SMART: OK'; tested = TESTED.WORKING; comment = 'Windows storage health status only (no SMART attributes)';
    } else if (/warning|unhealthy/i.test(d.health)) {
      smart = `SMART: ${d.health.toUpperCase()}`; tested = TESTED.FAILED;
    } else {
      smart = 'SMART: UNKNOWN'; tested = TESTED.NOT_RUN;
    }
    if (hours == null) {
      comment = [comment, 'Power-on hours unavailable (run as Administrator or install smartmontools)'].filter(Boolean).join('; ');
    }
    components.push(component('STORAGE', {
      manufacturer: R.vendorFromModel(d.model || d.friendlyName), model: R.stripMaker(d.model || d.friendlyName, R.vendorFromModel(d.model || d.friendlyName)),
      serial: clean(d.serial).replace(/\.$/, ''), size: R.diskSize(d.size),
      info1: [bus, kind].filter(Boolean).join(' '), info2: smart,
      info3: hours != null ? `Hours: ${Number(hours).toLocaleString('en-US')}` : '',
      tested, comment,
    }));
  }

  // BATTERY
  for (const b of arr(raw.batteries)) {
    components.push(R.batteryComponent({
      maker: b.Maker, model: b.Model, serial: b.Serial, design: b.Design, full: b.Full,
      unit: 'mWh', charge: raw.batteryCharge, cycles: b.Cycles, chemistry: b.Chemistry,
    }));
  }

  // VIDEO + LCD
  for (const v of arr(raw.video)) {
    components.push(component('VIDEO', { manufacturer: R.vendor(v.vendor), model: R.cleanCpuName(v.name), tested: TESTED.NOT_RUN }));
  }
  const monitors = arr(raw.monitors);
  const panels = monitors.some((m) => m.internal) ? monitors.filter((m) => m.internal) : monitors;
  const res = arr(raw.video).find((v) => v.hres > 0 && v.vres > 0);
  for (const m of panels) {
    components.push(component('LCD', {
      manufacturer: m.manufacturer, model: m.name || m.productCode, serial: m.serial,
      size: R.diagonalInches(m.widthCm, m.heightCm),
      info1: res ? `${res.hres}x${res.vres}` : '', info2: m.year ? `Y: ${m.year}` : '',
      tested: TESTED.NOT_RUN,
    }));
  }

  // AUDIO / WEBCAM
  for (const a of arr(raw.audio)) {
    if (/display audio|hdmi|nvidia high/i.test(a.name)) continue; // GPU video-out audio, not the laptop's speakers
    components.push(component('AUDIO', { manufacturer: R.vendor(a.maker), model: a.name, tested: TESTED.NOT_RUN }));
  }
  for (const c of arr(raw.cameras)) components.push(component('WEBCAM', { model: c.name, tested: TESTED.NOT_RUN }));

  // NETWORK: Bluetooth, Wi-Fi, LAN
  for (const b of arr(raw.bluetooth)) {
    components.push(component('NETWORK', { manufacturer: R.vendor(b.name.split(' ')[0]), model: b.name, size: '1', info1: 'BLUETOOTH', tested: TESTED.NOT_RUN }));
  }
  for (const n of arr(raw.network)) {
    const wifi = /802\.11|wireless|wi-?fi/i.test(`${n.mediaType} ${n.description}`);
    components.push(component('NETWORK', {
      manufacturer: R.vendor(String(n.description).split(' ')[0].replace(/\(R\)/i, '')),
      model: R.adapterModel(n.description), serial: n.mac,
      speed: wifi ? R.wifiStandard(n.description) : R.linkSpeedLabel(n.speed),
      info1: wifi ? 'WIFI' : 'LAN', tested: TESTED.NOT_RUN,
    }));
  }

  if (!raw.isAdmin && arr(raw.disks).some((d) => !d.nvme && d.powerOnHours == null)) {
    warnings.push('Not running as Administrator: SMART power-on hours are unavailable for non-NVMe drives.');
  }

  return {
    unit: { maker: sys.manufacturer, model: sys.model, partNumber: sys.sku, serial: sys.serial },
    components, warnings,
  };
}

async function collect() { return build(await collectRaw()); }

module.exports = { collect, collectRaw, build };
