'use strict';
// Linux backend (UNTESTED on real hardware: written from sysfs/dmidecode/lsblk/smartctl docs).
// Read-only: only reads /sys, /proc and runs query commands. Root gives more (serials, RAM modules, SMART).

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const R = require('../report');

const read = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };
const run = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }); } catch { return ''; }
};
const ls = (p) => { try { return fs.readdirSync(p); } catch { return []; } };
const dmi = (k) => R.clean(read(`/sys/class/dmi/id/${k}`));

/** Parse `dmidecode -t memory` into module objects (pure; unit-testable). */
function parseDmidecodeMemory(text) {
  return text.split(/\n\s*\n/).filter((b) => /^Memory Device/m.test(b) && !/Size: No Module Installed/i.test(b)).map((b) => {
    const f = (k) => (new RegExp(`^\\s*${k}:\\s*(.*)$`, 'mi').exec(b) || [])[1] || '';
    const size = /(\d+)\s*(MB|GB)/i.exec(f('Size'));
    return {
      sizeBytes: size ? Number(size[1]) * (size[2].toUpperCase() === 'GB' ? 1024 ** 3 : 1024 ** 2) : 0,
      type: f('Type'), form: f('Form Factor'), speed: (/(\d+)/.exec(f('Configured Memory Speed') || f('Configured Clock Speed')) || /(\d+)/.exec(f('Speed')) || [])[1],
      manufacturer: f('Manufacturer'), partNumber: f('Part Number'), serial: f('Serial Number'), locator: f('Locator'),
    };
  });
}

/** Parse the 128-byte EDID base block of a monitor (pure). */
function parseEdid(buf) {
  if (!buf || buf.length < 128) return null;
  const m = (buf[8] << 8) | buf[9];
  const maker = [10, 5, 0].map((s) => String.fromCharCode(64 + ((m >> s) & 31))).join('');
  return { maker, product: (buf[11] << 8 | buf[10]).toString(16).toUpperCase().padStart(4, '0'), year: 1990 + buf[17], widthCm: buf[21], heightCm: buf[22] };
}

function batteries() {
  return ls('/sys/class/power_supply').filter((n) => read(`/sys/class/power_supply/${n}/type`) === 'Battery').map((n) => {
    const d = `/sys/class/power_supply/${n}`;
    const energy = read(`${d}/energy_full_design`) !== '';
    const num = (k) => Number(read(`${d}/${k}`)) || 0;
    const div = 1000; // µWh -> mWh, µAh -> mAh
    return R.batteryComponent({
      maker: read(`${d}/manufacturer`), model: read(`${d}/model_name`), serial: read(`${d}/serial_number`),
      design: Math.round(num(energy ? 'energy_full_design' : 'charge_full_design') / div),
      full: Math.round(num(energy ? 'energy_full' : 'charge_full') / div),
      unit: energy ? 'mWh' : 'mAh', charge: read(`${d}/capacity`) ? num('capacity') : undefined,
      cycles: read(`${d}/cycle_count`) ? num('cycle_count') : undefined, chemistry: read(`${d}/technology`),
    });
  });
}

function storage() {
  let json; try { json = JSON.parse(run('lsblk', ['-J', '-d', '-b', '-o', 'NAME,MODEL,SERIAL,SIZE,ROTA,TRAN,TYPE'])); } catch { return []; }
  return (json.blockdevices || []).filter((d) => d.type === 'disk' && !/^(loop|ram|zram)/.test(d.name)).map((d) => {
    const nvme = d.name.startsWith('nvme');
    let smart = 'SMART: UNKNOWN'; let hours = null; let tested = R.TESTED.NOT_RUN; let comment = 'smartctl unavailable or needs root';
    try {
      const j = JSON.parse(run('smartctl', ['-j', '-a', `/dev/${d.name}`]));
      if (j.smart_status) {
        smart = `SMART: ${j.smart_status.passed ? 'OK' : 'FAILING'}`;
        tested = j.smart_status.passed ? R.TESTED.WORKING : R.TESTED.FAILED; comment = '';
      }
      hours = j.power_on_time?.hours ?? null;
    } catch { /* no smartctl */ }
    const kind = nvme ? 'NVME SSD' : d.rota ? 'HDD' : 'SSD';
    return R.component('STORAGE', {
      manufacturer: R.vendorFromModel(d.model), model: R.stripMaker(d.model, R.vendorFromModel(d.model)), serial: d.serial,
      size: R.diskSize(d.size), info1: kind, info2: smart, info3: hours != null ? `Hours: ${hours.toLocaleString('en-US')}` : '', tested, comment,
    });
  });
}

function lcd() {
  const out = [];
  for (const n of ls('/sys/class/drm').filter((x) => /-(eDP|LVDS)-/i.test(x))) {
    const edid = (() => { try { return fs.readFileSync(`/sys/class/drm/${n}/edid`); } catch { return null; } })();
    const e = parseEdid(edid);
    if (!e) continue;
    out.push(R.component('LCD', {
      manufacturer: e.maker, model: e.product, size: R.diagonalInches(e.widthCm, e.heightCm),
      info1: read(`/sys/class/drm/${n}/modes`).split('\n')[0], info2: `Y: ${e.year}`, tested: R.TESTED.NOT_RUN,
    }));
  }
  return out;
}

function network() {
  const out = [];
  for (const n of ls('/sys/class/bluetooth')) out.push(R.component('NETWORK', { model: n, size: '1', info1: 'BLUETOOTH', tested: R.TESTED.NOT_RUN }));
  for (const n of ls('/sys/class/net')) {
    if (!fs.existsSync(`/sys/class/net/${n}/device`)) continue; // virtual interface
    const wifi = fs.existsSync(`/sys/class/net/${n}/wireless`);
    const speed = Number(read(`/sys/class/net/${n}/speed`));
    out.push(R.component('NETWORK', {
      model: n, serial: read(`/sys/class/net/${n}/address`), speed: wifi ? '' : speed > 0 ? R.linkSpeedLabel(`${speed} Mbps`) : '',
      info1: wifi ? 'WIFI' : 'LAN', info3: `Driver: ${(/DRIVER=(.*)/.exec(read(`/sys/class/net/${n}/device/uevent`)) || [])[1] || ''}`, tested: R.TESTED.NOT_RUN,
    }));
  }
  return out;
}

async function collect() {
  const warnings = [];
  const maker = dmi('sys_vendor');
  const components = [];
  const mem = Number(/MemTotal:\s+(\d+)/.exec(read('/proc/meminfo'))?.[1] || 0) * 1024;
  const modules = parseDmidecodeMemory(run('dmidecode', ['-t', 'memory']));
  const slots = (run('dmidecode', ['-t', 'memory']).match(/^Memory Device$/gm) || []).length;
  components.push(R.component('BOARD', {
    manufacturer: R.vendor(dmi('board_vendor')), model: dmi('board_name'), serial: dmi('board_serial'),
    size: R.gb(mem), info1: `${fs.existsSync('/sys/firmware/efi') ? 'UEFI' : 'BIOS'} ${dmi('bios_version')}`.trim(),
    info2: dmi('product_uuid'), info3: slots ? `RAM slots: ${slots}` : '',
  }));
  const cpuinfo = read('/proc/cpuinfo');
  const name = (/model name\s*:\s*(.*)/.exec(cpuinfo) || [])[1] || '';
  const cores = (/cpu cores\s*:\s*(\d+)/.exec(cpuinfo) || [])[1];
  const threads = (cpuinfo.match(/^processor\s*:/gm) || []).length;
  components.push(R.component('CPU', {
    manufacturer: R.vendor((/vendor_id\s*:\s*(.*)/.exec(cpuinfo) || [])[1]), model: R.stripMaker(R.cleanCpuName(name), 'INTEL'),
    size: cores || threads, speed: R.cpuBaseGhz(name), info2: R.cpuGeneration(name), info3: `Threads: ${threads}`,
  }));
  if (modules.length) {
    for (const m of modules) {
      components.push(R.component('RAM', {
        manufacturer: R.memoryVendor(m.manufacturer), model: m.partNumber, serial: m.serial, size: R.gb(m.sizeBytes),
        speed: m.speed ? `${m.speed} MHz` : '', info1: [m.type, /SODIMM/i.test(m.form) ? 'SODIMM' : /DIMM/i.test(m.form) ? 'DIMM' : ''].filter(Boolean).join(' '),
        info3: m.locator ? `Slot: ${m.locator}` : '',
      }));
    }
  } else {
    warnings.push('RAM module details need root (dmidecode); reporting total memory only.');
    components.push(R.component('RAM', { size: R.gb(mem), info3: 'Total only (run as root for per-module data)', tested: R.TESTED.NA }));
  }
  components.push(...storage(), ...batteries(), ...lcd(), ...network());
  if (process.getuid && process.getuid() !== 0) warnings.push('Not root: serial numbers, RAM modules and SMART may be missing.');
  return {
    unit: { maker, model: dmi('product_name'), partNumber: dmi('product_sku'), serial: dmi('product_serial') || dmi('chassis_serial') },
    components, warnings,
  };
}

module.exports = { collect, parseDmidecodeMemory, parseEdid };
