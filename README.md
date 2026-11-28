# laptop-diag

A small, read-only diagnostic tool. It runs **on the laptop itself**, reads the hardware without anyone typing anything, and writes **one JSON file per laptop** in the same shape as `aiken-report-sample.json` (the "Erasure" part is left out).

- Node.js >= 18, **no npm dependencies**
- Windows is the primary, tested target. Linux and macOS backends exist but are **untested** (see below).

## Run it

**To diagnose a laptop, this one command is all you need:**

```bash
node src/cli.js
```

It reads the hardware and writes the report to `output/<serial>.json`. Nothing else is required: no install step, no Administrator rights, nothing is typed in.

### Optional extras

| Command | What it does |
|---|---|
| `node src/cli.js --test keyboard` | Also runs the interactive keyboard test and records the result in `Tested` |
| `node src/cli.js --mask-serials` | Replaces serials and MAC addresses with `SAMPLE000n` (safe to share) |
| `node src/cli.js --stdout` | Prints the JSON to the screen instead of writing a file |
| `node src/cli.js --unit-id 100001 --lot-id 1019 --grade A --user operator1` | Fills the operator fields (see below) |
| `npm test` | Runs the unit tests (no hardware needed) |

`UnitID`, `LotID`, `Grade` and `User` are entered by the operator in the real tool, so they are optional flags here. `UnitID` defaults to the laptop serial and `User` to the logged-in OS user.

An example from my own laptop (serials masked) is in [`examples/hp-elitebook-840-g5.json`](examples/hp-elitebook-840-g5.json).

## Why "a program on the laptop"?

The brief allows a bootable USB, a program on the laptop, or a second machine over the network. I chose a program on the laptop because:

- it reads hardware straight from the OS (WMI, battery driver, NVMe log), which gives SMART, battery cycles and serials without any remote-access setup;
- a second machine needs credentials, an agent/SSH and firewall changes on every laptop;
- a bootable USB is the right production answer (no dependency on the laptop's installed OS), but building and testing a Linux image is far beyond a small proof of concept. It is the first thing I would do next.

## What it reads

| Brief item | Source (Windows) |
|---|---|
| Maker, model, serial, part number | `Win32_ComputerSystem`, `Win32_BIOS` |
| Mainboard, BIOS version, UEFI/BIOS, system UUID | `Win32_BaseBoard`, `Win32_BIOS`, `GetFirmwareType` |
| CPU (name, cores, threads, base GHz, generation) | `Win32_Processor` |
| RAM, **per module**: size, DDR type, speed, maker, part, serial, slot | `Win32_PhysicalMemory` |
| Storage, **per drive**: model, serial, size, type, SMART status, power-on hours | `Get-PhysicalDisk` + NVMe SMART log (`IOCTL_STORAGE_QUERY_PROPERTY`, opened with zero access rights) |
| Battery: design/current capacity, health %, cycles | battery class driver IOCTLs (`IOCTL_BATTERY_QUERY_INFORMATION`) |
| Screen: size, resolution | EDID via `WmiMonitor*` (size, maker, year), `Win32_VideoController` (resolution) |
| Network: Wi-Fi, Bluetooth, LAN | `Get-NetAdapter -Physical`, `Get-PnpDevice -Class Bluetooth` |
| Extra: GPU, audio, webcam | WMI / PnP |

The tool changes nothing on the laptop: it only queries. (Windows PowerShell compiles a tiny C# helper with `Add-Type`, which uses temporary files in `%TEMP%`.)

## The "Tested" field

| Value | Meaning |
|---|---|
| `Working` / `Not Working` | a test ran and gave a result |
| `Not Applicable` | nothing to test (CPU, RAM, board) |
| `Not Tested` | testable, but no test was run (webcam, audio, LCD, network...) |

Tests that exist:
- **Keyboard** (`--test keyboard`): interactive, verified end to end on the HP EliteBook. The operator types a random 8-key sequence within 30 s.
- **Battery**: automatic, `Not Working` if health is below 50 % (`BATTERY_MIN_HEALTH` in `src/report.js`).
- **Storage**: automatic, `Working` if the drive's health log shows no critical warning and no media errors.

## What works / what does not

Verified on **one** machine only: HP EliteBook 840 G5, Windows 11, one NVMe drive, one RAM stick, non-admin.

Not working or not verified:
- **Linux and macOS backends are untested on real hardware.** They are written from the sysfs, `dmidecode`, `lsblk`, `smartctl` and `system_profiler` documentation, with only the parsers unit-tested. Expect fixes. The Dell and Lenovo cases are also untested (HP only).
- **SATA drives on Windows**: power-on hours need Administrator or `smartctl`; the tool reports `Hours` as empty and says why instead of guessing. Status is Windows' health summary, not raw SMART attributes.
- **Screen resolution** is the current display mode, not the panel's native one (an external monitor or scaling can change it). Panel *size* comes from EDID and is accurate.
- **Battery** capacities are in mWh as Windows reports them (not mAh), so values differ from the sample's mAh figures.
- **Webcam, audio, Wi-Fi, Bluetooth, LAN** are detected but not functionally tested.
- Not included from the sample: PORT, MICROPHONE, TOUCHPAD, COA, TPM/SECURITY, battery discharge test.
- Memory type is reported as SMBIOS says; some laptops report an empty or generic value.

## What I would do next

1. Build a bootable USB (small Linux image running this logic with `dmidecode`/`smartctl`) so the laptop's own OS is not needed.
2. Test on Dell, Lenovo, Apple and multi-RAM / multi-disk machines; add fixtures for each.
3. Add SATA SMART via `smartctl`, and a webcam, speaker and touchpad test.
4. Add the discharge test that gives the `Charge/Minutes/Ratio` line in the sample, plus ports, TPM and COA.
5. Package as a single executable and push reports to a central server instead of a local folder.

## AI tools used

Written with Claude Code (Anthropic). I reviewed the output and ran it on my own laptop.
