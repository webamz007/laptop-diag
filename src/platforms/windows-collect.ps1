# Read-only hardware collector for Windows. Prints ONE JSON document on stdout.
# Nothing is written to disk by this script (Add-Type compiles in memory/temp only).
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$warnings = New-Object System.Collections.ArrayList

function Try-Get([string]$name, [scriptblock]$block) {
    try { return & $block } catch { [void]$warnings.Add("${name}: " + $_.Exception.Message.Trim()); return $null }
}
function Decode($arr) {
    if ($null -eq $arr) { return '' }
    return (-join ([char[]]($arr | Where-Object { $_ -ne 0 }))).Trim()
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using Microsoft.Win32.SafeHandles;

public class BatteryInfo { public string Maker, Model, Serial, Chemistry; public uint Design, Full, Cycles; }
public class NvmeInfo { public int CriticalWarning, PercentUsed; public long PowerOnHours, MediaErrors, UnsafeShutdowns; }

public static class Native {
    [StructLayout(LayoutKind.Sequential)] struct SP_DEVICE_INTERFACE_DATA { public int cbSize; public Guid Guid; public int Flags; public IntPtr Reserved; }
    [DllImport("setupapi.dll", SetLastError=true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr e, IntPtr h, uint f);
    [DllImport("setupapi.dll", SetLastError=true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr h, IntPtr d, ref Guid g, uint i, ref SP_DEVICE_INTERFACE_DATA o);
    [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr h, ref SP_DEVICE_INTERFACE_DATA d, IntPtr det, uint size, out uint req, IntPtr di);
    [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr h);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFile(string n, uint acc, uint share, IntPtr sa, uint disp, uint flags, IntPtr t);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] inb, uint inl, byte[] outb, uint outl, out uint ret, IntPtr ov);
    [DllImport("kernel32.dll")] static extern bool GetFirmwareType(out int t);

    // 1 = legacy BIOS, 2 = UEFI
    public static int FirmwareType() { int t; return GetFirmwareType(out t) ? t : 0; }

    static byte[] Q(SafeFileHandle h, uint code, byte[] input, int outSize) {
        byte[] o = new byte[outSize]; uint ret;
        if (!DeviceIoControl(h, code, input, (uint)input.Length, o, (uint)outSize, out ret, IntPtr.Zero)) return null;
        byte[] r = new byte[ret]; Array.Copy(o, r, ret); return r;
    }
    static string Str(byte[] b) { if (b == null) return ""; return System.Text.Encoding.Unicode.GetString(b).Split('\0')[0].Trim(); }

    // Battery class driver IOCTLs: read-only, no admin needed.
    public static List<BatteryInfo> Batteries() {
        var list = new List<BatteryInfo>();
        Guid g = new Guid("72631e54-78a4-11d0-bcf7-00aa00b7b32a");
        IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, 0x12);
        if (set == new IntPtr(-1)) return list;
        try {
            for (uint i = 0; ; i++) {
                var d = new SP_DEVICE_INTERFACE_DATA(); d.cbSize = Marshal.SizeOf(d);
                if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref d)) break;
                uint need; SetupDiGetDeviceInterfaceDetail(set, ref d, IntPtr.Zero, 0, out need, IntPtr.Zero);
                IntPtr buf = Marshal.AllocHGlobal((int)need);
                try {
                    Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                    if (!SetupDiGetDeviceInterfaceDetail(set, ref d, buf, need, out need, IntPtr.Zero)) continue;
                    string path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                    using (SafeFileHandle h = CreateFile(path, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
                        if (h.IsInvalid) continue;
                        byte[] tagb = Q(h, 0x294040, new byte[4], 4);
                        if (tagb == null) continue;
                        uint tag = BitConverter.ToUInt32(tagb, 0); if (tag == 0) continue;
                        Func<int, byte[]> query = delegate(int level) {
                            byte[] inp = new byte[12];
                            BitConverter.GetBytes(tag).CopyTo(inp, 0); BitConverter.GetBytes(level).CopyTo(inp, 4);
                            return Q(h, 0x294044, inp, 512);
                        };
                        byte[] info = query(0);
                        if (info == null || info.Length < 36) continue;
                        var b = new BatteryInfo();
                        b.Chemistry = System.Text.Encoding.ASCII.GetString(info, 8, 4).Trim('\0', ' ');
                        b.Design = BitConverter.ToUInt32(info, 12); b.Full = BitConverter.ToUInt32(info, 16);
                        b.Cycles = BitConverter.ToUInt32(info, 32);
                        b.Model = Str(query(4)); b.Maker = Str(query(6)); b.Serial = Str(query(8));
                        list.Add(b);
                    }
                } finally { Marshal.FreeHGlobal(buf); }
            }
        } finally { SetupDiDestroyDeviceInfoList(set); }
        return list;
    }

    // NVMe SMART/Health log (page 2) via IOCTL_STORAGE_QUERY_PROPERTY, opened with ZERO access rights.
    public static NvmeInfo Nvme(int disk) {
        using (SafeFileHandle h = CreateFile("\\\\.\\PhysicalDrive" + disk, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
            if (h.IsInvalid) return null;
            uint[] q = new uint[12] { 50, 0, 3, 2, 2, 0, 40, 512, 0, 0, 0, 0 };
            byte[] inp = new byte[48]; Buffer.BlockCopy(q, 0, inp, 0, 48);
            byte[] r = Q(h, 0x2D1400, inp, 560);
            if (r == null || r.Length < 560) return null;
            var n = new NvmeInfo();
            n.CriticalWarning = r[48]; n.PercentUsed = r[48 + 5];
            n.PowerOnHours = BitConverter.ToInt64(r, 48 + 128);
            n.UnsafeShutdowns = BitConverter.ToInt64(r, 48 + 144);
            n.MediaErrors = BitConverter.ToInt64(r, 48 + 160);
            return n;
        }
    }
}
'@

$cs   = Try-Get 'ComputerSystem'        { Get-CimInstance Win32_ComputerSystem }
$prod = Try-Get 'ComputerSystemProduct' { Get-CimInstance Win32_ComputerSystemProduct }
$bios = Try-Get 'BIOS'                  { Get-CimInstance Win32_BIOS }
$bb   = Try-Get 'BaseBoard'             { Get-CimInstance Win32_BaseBoard }
$cpus = Try-Get 'Processor'             { @(Get-CimInstance Win32_Processor) }
$mem  = Try-Get 'PhysicalMemory'        { @(Get-CimInstance Win32_PhysicalMemory) }
$arr  = Try-Get 'PhysicalMemoryArray'   { Get-CimInstance Win32_PhysicalMemoryArray | Select-Object -First 1 }
$fw   = Try-Get 'FirmwareType'          { [Native]::FirmwareType() }

$disks = Try-Get 'PhysicalDisk' {
    @(Get-PhysicalDisk | ForEach-Object {
        $d = $_
        $num = 0; [void][int]::TryParse($d.DeviceId, [ref]$num)
        $nvme = $null
        if ($d.BusType -eq 'NVMe') { $nvme = Try-Get "NVMe SMART disk $num" { [Native]::Nvme($num) } }
        $rel = $null
        if (-not $nvme) { $rel = Try-Get "StorageReliability disk $num" { $d | Get-StorageReliabilityCounter -ErrorAction Stop } }
        [pscustomobject]@{
            number = $num; model = $d.Model; friendlyName = $d.FriendlyName; serial = $d.SerialNumber
            size = $d.Size; mediaType = [string]$d.MediaType; busType = [string]$d.BusType
            health = [string]$d.HealthStatus
            nvme = $nvme
            powerOnHours = $(if ($rel) { $rel.PowerOnHours } else { $null })
        }
    })
}

$bat = Try-Get 'Battery' { @([Native]::Batteries()) }
$batWmi = Try-Get 'Win32_Battery' { Get-CimInstance Win32_Battery | Select-Object -First 1 }

$ids    = Try-Get 'WmiMonitorID'              { @(Get-CimInstance -Namespace root\wmi WmiMonitorID) }
$basic  = Try-Get 'WmiMonitorBasicDisplayParams' { @(Get-CimInstance -Namespace root\wmi WmiMonitorBasicDisplayParams) }
$conn   = Try-Get 'WmiMonitorConnectionParams'   { @(Get-CimInstance -Namespace root\wmi WmiMonitorConnectionParams) }
$monitors = @()
foreach ($m in $ids) {
    $b = $basic | Where-Object { $_.InstanceName -eq $m.InstanceName } | Select-Object -First 1
    $c = $conn  | Where-Object { $_.InstanceName -eq $m.InstanceName } | Select-Object -First 1
    $monitors += [pscustomobject]@{
        manufacturer = Decode $m.ManufacturerName; name = Decode $m.UserFriendlyName
        productCode = Decode $m.ProductCodeID; serial = Decode $m.SerialNumberID; year = $m.YearOfManufacture
        widthCm = $(if ($b) { $b.MaxHorizontalImageSize } else { $null })
        heightCm = $(if ($b) { $b.MaxVerticalImageSize } else { $null })
        # 0x80000000 = internal (eDP), 6 = LVDS: the laptop's own panel
        internal = $(if ($c) { ([int64]$c.VideoOutputTechnology -in @(2147483648, -2147483648, 6)) } else { $null })
    }
}
$video = Try-Get 'VideoController' {
    @(Get-CimInstance Win32_VideoController | ForEach-Object {
        [pscustomobject]@{ name = $_.Name; vendor = $_.AdapterCompatibility; hres = $_.CurrentHorizontalResolution; vres = $_.CurrentVerticalResolution }
    })
}

$net = Try-Get 'NetAdapter' {
    @(Get-NetAdapter -Physical | ForEach-Object {
        [pscustomobject]@{ name = $_.Name; description = $_.InterfaceDescription; speed = $_.LinkSpeed
                           mediaType = [string]$_.PhysicalMediaType; mac = $_.MacAddress; status = [string]$_.Status }
    })
}
# Radio/controller devices only (not paired headsets): the adapter lives in class Bluetooth with an USB/PCI/ACPI id.
$bt = Try-Get 'Bluetooth' {
    @(Get-PnpDevice -Class Bluetooth -PresentOnly | Where-Object { $_.InstanceId -match '^(USB|PCI|ACPI)\\' } |
        ForEach-Object { [pscustomobject]@{ name = $_.FriendlyName; status = [string]$_.Status } })
}
$cam = Try-Get 'Camera' {
    @(Get-PnpDevice -Class Camera, Image -PresentOnly | ForEach-Object { [pscustomobject]@{ name = $_.FriendlyName; status = [string]$_.Status } })
}
$audio = Try-Get 'Audio' {
    @(Get-CimInstance Win32_SoundDevice | ForEach-Object { [pscustomobject]@{ name = $_.Name; maker = $_.Manufacturer; status = $_.Status } })
}

$out = [ordered]@{
    system   = [pscustomobject]@{ manufacturer = $cs.Manufacturer; model = $cs.Model; sku = $cs.SystemSKUNumber
                                  totalMemory = $cs.TotalPhysicalMemory; uuid = $prod.UUID; serial = $bios.SerialNumber }
    bios     = [pscustomobject]@{ vendor = $bios.Manufacturer; version = $bios.SMBIOSBIOSVersion; firmwareType = $fw }
    board    = [pscustomobject]@{ manufacturer = $bb.Manufacturer; product = $bb.Product; serial = $bb.SerialNumber }
    cpus     = @($cpus | ForEach-Object { [pscustomobject]@{ name = $_.Name; manufacturer = $_.Manufacturer; cores = $_.NumberOfCores; threads = $_.NumberOfLogicalProcessors; maxMHz = $_.MaxClockSpeed } })
    memSlots = $(if ($arr) { $arr.MemoryDevices } else { $null })
    memory   = @($mem | ForEach-Object { [pscustomobject]@{ manufacturer = $_.Manufacturer; partNumber = $_.PartNumber; serial = $_.SerialNumber
                       capacity = $_.Capacity; speed = $_.Speed; configuredSpeed = $_.ConfiguredClockSpeed; type = $_.SMBIOSMemoryType
                       formFactor = $_.FormFactor; locator = $_.DeviceLocator } })
    disks    = @($disks)
    batteries = @($bat)
    batteryCharge = $(if ($batWmi) { $batWmi.EstimatedChargeRemaining } else { $null })
    monitors = @($monitors)
    video    = @($video)
    network  = @($net)
    bluetooth = @($bt)
    cameras  = @($cam)
    audio    = @($audio)
    isAdmin  = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    warnings = @($warnings)
}
$out | ConvertTo-Json -Depth 6 -Compress
