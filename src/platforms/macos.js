'use strict';
// macOS backend (UNTESTED on real hardware: written from system_profiler -json documentation).
// Read-only: only runs `system_profiler`. Apple Silicon: RAM is on-package, so one entry is reported.

const { execFileSync } = require('node:child_process');
const R = require('../report');

function sp(...types) {
  try {
    return JSON.parse(execFileSync('system_profiler', ['-json', ...types], { encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024 }));
  } catch { return {}; }
}
const arr = (v) => (v == null ? [] : [].concat(v));
const num = (s) => Number(/[\d.]+/.exec(String(s || ''))?.[0]) || 0;

/** "16 GB" / "512 GB" / "1 TB" -> bytes (pure). */
function sizeToBytes(s) {
  const m = /([\d.]+)\s*(KB|MB|GB|TB)/i.exec(String(s || ''));
  if (!m) return 0;
  return Number(m[1]) * { KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2].toUpperCase()];
}

async function collect() {
  const d = sp('SPHardwareDataType', 'SPMemoryDataType', 'SPNVMeDataType', 'SPSerialATADataType', 'SPPowerDataType',
    'SPDisplaysDataType', 'SPAirPortDataType', 'SPBluetoothDataType', 'SPEthernetDataType');
  const hw = arr(d.SPHardwareDataType)[0] || {};
  const components = [];
  const warnings = [];

  components.push(R.component('BOARD', {
    manufacturer: 'APPLE', model: hw.machine_model || hw.model_identifier, serial: hw.serial_number,
    size: hw.physical_memory, info1: hw.boot_rom_version || hw.os_loader_version || '', info2: hw.platform_UUID || '',
  }));
  const chip = hw.chip_type || hw.cpu_type || '';
  components.push(R.component('CPU', {
    manufacturer: /intel/i.test(chip) ? 'INTEL' : 'APPLE', model: chip, size: hw.number_processors, speed: hw.current_processor_speed || '',
  }));

  const mem = arr(d.SPMemoryDataType)[0] || {};
  const items = arr(mem._items).filter((i) => i.dimm_size || i._name);
  if (items.length && items.some((i) => i.dimm_type)) {
    for (const i of items) {
      components.push(R.component('RAM', {
        manufacturer: R.memoryVendor(i.dimm_manufacturer), model: i.dimm_part_number, serial: i.dimm_serial_number,
        size: i.dimm_size, speed: i.dimm_speed || '', info1: i.dimm_type || '', info3: `Slot: ${i._name}`,
      }));
    }
  } else {
    components.push(R.component('RAM', { manufacturer: 'APPLE', size: mem.SPMemoryDataType || hw.physical_memory, info1: mem.dimm_type || 'UNIFIED (on package)' }));
  }

  for (const s of [...arr(d.SPNVMeDataType), ...arr(d.SPSerialATADataType)]) {
    for (const i of arr(s._items)) {
      const smartRaw = String(i.smart_status || '');
      const ok = /verified|ok/i.test(smartRaw);
      components.push(R.component('STORAGE', {
        manufacturer: R.vendorFromModel(i.device_model || i._name), model: R.stripMaker(i.device_model || i._name, R.vendorFromModel(i.device_model || i._name)),
        serial: i.device_serial, size: R.diskSize(i.size_in_bytes || sizeToBytes(i.size)),
        info1: s._name && /nvme/i.test(s._name) ? 'NVME SSD' : i.spsata_medium_type || 'SSD',
        info2: smartRaw ? `SMART: ${ok ? 'OK' : smartRaw.toUpperCase()}` : 'SMART: UNKNOWN', info3: '',
        tested: smartRaw ? (ok ? R.TESTED.WORKING : R.TESTED.FAILED) : R.TESTED.NOT_RUN,
        comment: 'Power-on hours not exposed by system_profiler (install smartmontools)',
      }));
    }
  }

  for (const p of arr(d.SPPowerDataType)) {
    const h = p.sppower_battery_health_info; const m = p.sppower_battery_model_info;
    if (!h) continue;
    const design = num(p.sppower_battery_charge_info?.sppower_battery_design_capacity) || undefined; // not always present
    components.push(R.batteryComponent({
      maker: 'APPLE', model: m?.sppower_battery_device_name, serial: m?.sppower_battery_serial_number,
      design, full: design ? Math.round((num(h.sppower_battery_health_maximum_capacity) / 100) * design) : undefined,
      unit: 'mAh', charge: p.sppower_battery_charge_info?.sppower_battery_state_of_charge,
      cycles: h.sppower_battery_cycle_count, chemistry: '',
    }));
    // Apple reports health % directly; keep it visible even when mAh values are missing.
    const last = components[components.length - 1];
    if (!design && h.sppower_battery_health_maximum_capacity) {
      const pct = num(h.sppower_battery_health_maximum_capacity);
      last.Size = `${pct} %`;
      last.Tested = pct < R.BATTERY_MIN_HEALTH ? R.TESTED.FAILED : R.TESTED.WORKING;
      last.TestComment = `Health ${pct}% (Apple-reported maximum capacity)`;
    }
  }

  for (const g of arr(d.SPDisplaysDataType)) {
    components.push(R.component('VIDEO', { manufacturer: R.vendor(g.spdisplays_vendor?.replace('sppci_vendor_', '')), model: g.sppci_model || g._name, tested: R.TESTED.NOT_RUN }));
    for (const disp of arr(g.spdisplays_ndrvs)) {
      components.push(R.component('LCD', {
        manufacturer: 'APPLE', model: disp._name, size: '', info1: (disp._spdisplays_resolution || disp.spdisplays_resolution || '').replace(/\s*@.*/, '').replace(/\s/g, ''),
        tested: R.TESTED.NOT_RUN,
      }));
    }
  }

  components.push(R.component('NETWORK', { manufacturer: 'APPLE', size: '1', info1: 'WIFI', model: 'Wi-Fi', tested: R.TESTED.NOT_RUN }));
  const bt = arr(d.SPBluetoothDataType)[0];
  if (bt) components.push(R.component('NETWORK', { size: '1', info1: 'BLUETOOTH', model: bt.controller_properties?.controller_chipset || 'Bluetooth', tested: R.TESTED.NOT_RUN }));

  if (!arr(d.SPHardwareDataType).length) warnings.push('system_profiler returned no data');
  return { unit: { maker: 'APPLE', model: hw.machine_name || hw.machine_model, partNumber: hw.model_number, serial: hw.serial_number }, components, warnings };
}

module.exports = { collect, sizeToBytes };
