'use strict';
// Report shape + helpers shared by every OS backend.
// Output mirrors aiken-report-sample.json: unit fields + "sprgrddata" (one entry per component).

const os = require('node:os');

const TESTED = {
  WORKING: 'Working',
  FAILED: 'Not Working',
  NA: 'Not Applicable', // nothing to test (CPU, RAM, board...)
  NOT_RUN: 'Not Tested', // testable, but no test was run
};

// Battery health (%) below this is reported as "Not Working".
const BATTERY_MIN_HEALTH = 50;

const VENDOR_ALIASES = {
  'HEWLETT-PACKARD': 'HP', 'HEWLETT PACKARD': 'HP', 'HP INC.': 'HP', 'HP INC': 'HP',
  'DELL INC.': 'DELL', 'DELL INC': 'DELL',
  GENUINEINTEL: 'INTEL', AUTHENTICAMD: 'AMD',
  'INTEL CORPORATION': 'INTEL', 'INTEL(R) CORPORATION': 'INTEL',
  'APPLE INC.': 'APPLE', 'APPLE INC': 'APPLE',
  'LENOVO GROUP LIMITED': 'LENOVO',
  'ASUSTEK COMPUTER INC.': 'ASUS', 'MICRO-STAR INTERNATIONAL CO., LTD.': 'MSI',
  'SAMSUNG ELECTRONICS': 'SAMSUNG', 'SK HYNIX': 'HYNIX', SKHYNIX: 'HYNIX',
  'MICRON TECHNOLOGY': 'MICRON',
};

// Placeholders that SMBIOS vendors leave in empty fields.
const JUNK = new Set([
  '', 'NONE', 'N/A', 'NA', 'UNKNOWN', 'DEFAULT STRING', 'TO BE FILLED BY O.E.M.',
  'TO BE FILLED BY OEM', 'NOT SPECIFIED', 'NOT APPLICABLE', 'SYSTEM SERIAL NUMBER',
  'SYSTEM PRODUCT NAME', '0', '00000000', 'O.E.M.', 'OEM',
]);

// JEDEC manufacturer codes that appear instead of names in SMBIOS memory data.
const JEDEC = { '802C': 'MICRON', '80AD': 'HYNIX', '80CE': 'SAMSUNG', '859B': 'CRUCIAL', 9801: 'KINGSTON' };

const clean = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v).replace(/\0/g, ' ').replace(/\s+/g, ' ').trim();
  return JUNK.has(s.toUpperCase()) ? '' : s;
};

const vendor = (v) => {
  const s = clean(v).replace(/\((R|TM)\)/gi, '').trim();
  return VENDOR_ALIASES[s.toUpperCase()] || s.toUpperCase();
};

const memoryVendor = (v) => {
  const s = clean(v);
  return JEDEC[s.toUpperCase().replace(/^0X/, '')] || vendor(s);
};

const DISK_MAKERS = ['SAMSUNG', 'SEAGATE', 'TOSHIBA', 'KINGSTON', 'CRUCIAL', 'INTEL', 'HITACHI', 'HGST',
  'SANDISK', 'MICRON', 'HYNIX', 'TRANSCEND', 'LITEON', 'ADATA', 'APPLE', 'SABRENT', 'LEXAR', 'PNY'];

/** Disk models usually start with the maker ("SAMSUNG MZVLB..."): best-effort guess. */
const vendorFromModel = (model) => {
  const first = clean(model).split(' ')[0].toUpperCase();
  if (first === 'WDC' || first === 'WD') return 'WESTERN DIGITAL';
  return DISK_MAKERS.includes(first) ? first : '';
};

/** "HP EliteBook 840 G5" + maker "HP" -> "EliteBook 840 G5" (the sample lists models without the maker). */
const stripMaker = (model, maker) => {
  const m = clean(model);
  const mk = clean(maker);
  if (!mk || !m) return m;
  const escaped = mk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}[\\s-]+`, 'i');
  return re.test(m) && m.replace(re, '') ? m.replace(re, '') : m;
};

/** RAM sizes use binary units rounded to whole GB: 17179869184 -> "16 GB". */
const gb = (bytes) => {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  const v = n / 1024 ** 3;
  return v >= 1 ? `${Math.round(v)} GB` : `${Math.round(n / 1024 ** 2)} MB`;
};

/** Disk sizes are sold in decimal units: 256060514304 -> "256 GB", 1e12 -> "1 TB". */
const diskSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1e12) {
    const v = n / 1e12;
    return Math.abs(v - Math.round(v)) < 0.05 ? `${Math.round(v)} TB` : `${v.toFixed(1)} TB`;
  }
  return `${Math.round(n / 1e9)} GB`;
};

function component(category, f = {}) {
  const c = {
    Category: category,
    Manufacturer: clean(f.manufacturer).toUpperCase(),
    Model: clean(f.model).toUpperCase(),
    Serial: clean(f.serial),
    Size: String(f.size ?? ''),
    Speed: String(f.speed ?? ''),
    Info1: String(f.info1 ?? ''),
    Info2: String(f.info2 ?? ''),
    Info3: String(f.info3 ?? ''),
    Tested: f.tested ?? TESTED.NA,
    TestComment: f.comment ?? '',
  };
  return c;
}

/** Health = full-charge capacity / design capacity, capped at 100 (as in the sample). */
function batteryComponent({ maker, model, serial, design, full, unit = 'mWh', charge, cycles, chemistry }) {
  const health = design && full ? Math.min(100, Math.round((full / design) * 100)) : null;
  const info1 = [
    charge != null ? `Charge: ${charge}%` : null,
    cycles != null ? `Cycles: ${cycles}` : 'Cycles: n/a',
  ].filter(Boolean).join(', ');
  let tested; let comment;
  if (health === null) {
    tested = TESTED.NOT_RUN; comment = 'Capacity not reported by battery';
  } else if (health < BATTERY_MIN_HEALTH) {
    tested = TESTED.FAILED; comment = `Health ${health}% is below ${BATTERY_MIN_HEALTH}%`;
  } else {
    tested = TESTED.WORKING; comment = `Health ${health}%`;
  }
  return component('BATTERY', {
    manufacturer: vendor(maker), model, serial,
    size: health === null ? '' : `${health} %`,
    info1,
    info2: chemistry ? `Chemistry: ${chemistry}` : '',
    info3: design ? `Design capacity: ${design} ${unit} - Current capacity: ${full} ${unit}` : '',
    tested, comment,
  });
}

/** "Intel Core i5-8350U" -> "i5 8th GEN" (Intel Core only; '' if unknown). */
function cpuGeneration(name) {
  const m = /\bi([3579])-(\d{4,5})(G\d)?/i.exec(name);
  if (!m) return '';
  // 4 digits = gen is the first digit, except 10th/11th gen ("1145G7"), which have a Gx suffix.
  const twoDigit = m[2].length === 5 || (m[3] && /^1[01]/.test(m[2]));
  const gen = twoDigit ? Number(m[2].slice(0, 2)) : Number(m[2][0]);
  const teen = gen % 100 >= 11 && gen % 100 <= 13;
  const suffix = teen ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[gen % 10] || 'th';
  return `i${m[1]} ${gen}${suffix} GEN`;
}

const cleanCpuName = (name) => String(name)
  .replace(/\((R|TM)\)/gi, '')
  .replace(/\bCPU\b|@/gi, ' ')
  .replace(/(\d)\s*GHz/gi, '$1 GHz')
  .replace(/\s+/g, ' ').trim();

function cpuBaseGhz(name, fallbackMhz) {
  const m = /(\d+(?:\.\d+)?)\s*GHz/i.exec(name);
  if (m) return `${Number(m[1]).toFixed(2)} GHz`;
  return fallbackMhz ? `${(fallbackMhz / 1000).toFixed(2)} GHz` : '';
}

const diagonalInches = (wCm, hCm) => (wCm && hCm ? `${(Math.hypot(wCm, hCm) / 2.54).toFixed(1)}"` : '');

/** Wi-Fi standard from the adapter name: "Wireless-AC 8265" -> AC, "AX201" -> AX. */
function wifiStandard(desc) {
  const m = /Wireless-(AC|N|AX|G)\b/i.exec(desc) || /\b(AX|BE)\d{3}/i.exec(desc) || /Wi-?Fi ?(6E|6|7)/i.exec(desc);
  if (!m) return '';
  const map = { 6: 'AX', '6E': 'AXE', 7: 'BE' };
  return (map[m[1]] || m[1]).toUpperCase();
}

/** Model part of an adapter name: "Intel(R) Ethernet Connection (4) I219-LM" -> "I219-LM". */
function adapterModel(desc) {
  const tokens = String(desc).replace(/\(R\)|\(TM\)/gi, '').split(/\s+/);
  const hit = [...tokens].reverse().find((t) => /\d{3,}/.test(t));
  return hit || clean(desc);
}

/** "866.7 Mbps" / "1 Gbps" -> "1 GB" for wired links; '' for 0 bps (cable unplugged). */
function linkSpeedLabel(text) {
  const m = /([\d.]+)\s*(G|M|K)?bps/i.exec(text || '');
  if (!m) return '';
  const mbps = Number(m[1]) * ({ G: 1000, M: 1, K: 0.001 }[(m[2] || '').toUpperCase()] ?? 1e-6);
  if (mbps <= 0) return '';
  return mbps >= 1000 ? `${mbps / 1000} GB` : `${Math.round(mbps)} MB`;
}

function newReport({ maker, model, partNumber, serial, components, unitId, lotId, grade, user }) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const audited = `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return {
    UnitID: unitId || clean(serial),
    LotID: lotId || '',
    ProductType: 'LAPTOP',
    Manufacturer: vendor(maker),
    Model: stripMaker(model, vendor(maker)).toUpperCase(),
    PartNumber: clean(partNumber),
    SerialNumber: clean(serial),
    Grade: grade || '',
    User: user || os.userInfo().username,
    Audited: audited,
    sprgrddata: components,
  };
}

module.exports = {
  TESTED, BATTERY_MIN_HEALTH, clean, stripMaker, vendor, memoryVendor, vendorFromModel, gb, diskSize,
  component, batteryComponent, cpuGeneration, cleanCpuName, cpuBaseGhz, diagonalInches,
  wifiStandard, adapterModel, linkSpeedLabel, newReport,
};
