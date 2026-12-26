// STUDIODO — printer borderless setup (Windows driver defaults)
//
// Garis putih di tepi cetakan hampir selalu bukan salah aplikasi: STUDIODO mengirim gambar penuh ke halaman, tetapi driver
// printer (terutama Canon PIXMA/Seri G) default-nya A4 + "Borderless: Off" + kertas Plain. Canon juga hanya mengizinkan
// borderless untuk jenis kertas FOTO, dan di "Amount of Extension" None/Minimum gambar tidak diperbesar melewati kertas
// sehingga selisih kecil posisi kertas tampak sebagai garis putih.
//
// Modul ini membaca/mengubah *default Print Ticket* printer lewat PowerShell (Get/Set-PrintConfiguration) — sama dengan
// membuka Printing preferences lalu menyimpan. Hanya fitur standar (psk:PageBorderless, psk:PageMediaSize, psk:PageMediaType)
// plus fitur milik vendor yang ditemukan dari kapabilitas driver; fitur yang tidak ada di driver dilewati.

const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SCRIPT = String.raw`
param([string]$Printer, [string]$Mode, [string]$Level, [string]$MediaWanted)
$ErrorActionPreference = 'Stop'
$psf = 'http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework'
$cfg = Get-PrintConfiguration -PrinterName $Printer
$caps = [xml]$cfg.PrintCapabilitiesXML
$tk = [xml]$cfg.PrintTicketXML
$cns = New-Object Xml.XmlNamespaceManager($caps.NameTable); $cns.AddNamespace('psf', $psf)
$tns = New-Object Xml.XmlNamespaceManager($tk.NameTable); $tns.AddNamespace('psf', $psf)

function Get-Opts($name) {
  $f = $caps.SelectSingleNode("//psf:Feature[@name='$name']", $cns)
  if (-not $f) { return @() }
  @($f.SelectNodes('psf:Option', $cns) | ForEach-Object {
    $dn = $_.SelectSingleNode("psf:Property[@name='psk:DisplayName']/psf:Value", $cns)
    [pscustomobject]@{ Name = $_.GetAttribute('name'); Display = if ($dn) { $dn.InnerText } else { '' } }
  })
}
function Get-Current($name) {
  $f = $tk.SelectSingleNode("//psf:Feature[@name='$name']", $tns)
  if ($f) { $o = $f.SelectSingleNode('psf:Option', $tns); if ($o) { return $o.GetAttribute('name') } }
  return $null
}
function Set-Feature($name, $optionName) {
  $root = $tk.DocumentElement
  $f = $tk.SelectSingleNode("//psf:Feature[@name='$name']", $tns)
  if (-not $f) {
    $f = $tk.CreateElement('psf', 'Feature', $psf); $f.SetAttribute('name', $name) | Out-Null
    [void]$root.AppendChild($f)
  }
  $o = $f.SelectSingleNode('psf:Option', $tns)
  if (-not $o) { $o = $tk.CreateElement('psf', 'Option', $psf); [void]$f.AppendChild($o) }
  $o.SetAttribute('name', $optionName) | Out-Null
}
function Label($name, $list) { $m = $list | Where-Object { $_.Name -eq $name } | Select-Object -First 1; if ($m) { return "$($m.Display)" } else { return $name } }

$sizes   = Get-Opts 'psk:PageMediaSize'
$outSize = Get-Opts 'ns0000:PageOutputMediaSize'
$types   = Get-Opts 'psk:PageMediaType'
$bl      = Get-Opts 'psk:PageBorderless'
$lvls    = Get-Opts 'ns0000:PageBorderlessExpandLevel'
$size4x6 = $sizes | Where-Object { $_.Name -match '4x6' -or $_.Display -match '4\s*"?\s*x\s*6|10\s*x\s*15' } | Select-Object -First 1

if ($Mode -eq 'read') {
  [pscustomobject]@{
    supportsBorderless = [bool]($bl | Where-Object { $_.Name -eq 'psk:Borderless' })
    borderless  = Get-Current 'psk:PageBorderless'
    paper       = Label (Get-Current 'psk:PageMediaSize') $sizes
    paperType   = Label (Get-Current 'psk:PageMediaType') $types
    extension   = if ($lvls.Count) { Label (Get-Current 'ns0000:PageBorderlessExpandLevel') $lvls } else { $null }
    has4x6      = [bool]$size4x6
    hasExtension = [bool]$lvls.Count
  } | ConvertTo-Json -Compress
  exit 0
}

if (-not ($bl | Where-Object { $_.Name -eq 'psk:Borderless' })) { throw 'Driver printer ini tidak menyediakan cetak tanpa border (Borderless).' }
if (-not $size4x6) { throw 'Ukuran kertas 4x6 in / 10x15 cm tidak ditemukan di driver printer ini.' }

Set-Feature 'psk:PageMediaSize' $size4x6.Name
if ($outSize.Count) {
  $o = $outSize | Where-Object { $_.Display -eq $size4x6.Display -or $_.Name -match '4x6' } | Select-Object -First 1
  if ($o) { Set-Feature 'ns0000:PageOutputMediaSize' $o.Name }
}
Set-Feature 'psk:PageBorderless' 'psk:Borderless'

# Canon/others only allow borderless on photo media: pick a photo paper type when the current one is plain.
$cur = Get-Current 'psk:PageMediaType'
if ($types.Count -and ($cur -match 'Plain' -or -not $cur)) {
  $photo = $types | Where-Object { $_.Name -match 'Glossy|Photo|Silky|Luster' } | Select-Object -First 1
  if ($MediaWanted) { $w = $types | Where-Object { $_.Name -eq $MediaWanted } | Select-Object -First 1; if ($w) { $photo = $w } }
  if ($photo) { Set-Feature 'psk:PageMediaType' $photo.Name }
}
if ($lvls.Count -and $Level) {
  $l = $lvls | Where-Object { $_.Name -eq "ns0000:Level_$Level" } | Select-Object -First 1
  if ($l) { Set-Feature 'ns0000:PageBorderlessExpandLevel' $l.Name }
}

# Validate against the driver before touching anything (also what 'check' returns).
Add-Type -AssemblyName System.Printing
$srv = New-Object System.Printing.LocalPrintServer
$q = $srv.GetPrintQueue($Printer)
$ms = New-Object IO.MemoryStream; $tk.Save($ms); $ms.Position = 0
$ticket = New-Object System.Printing.PrintTicket($ms)
$res = $q.MergeAndValidatePrintTicket($q.UserPrintTicket, $ticket)
$ok = $res.ValidatedPrintTicket
if ($Mode -eq 'apply') {
  Set-PrintConfiguration -PrinterName $Printer -PrintTicketXml $tk.OuterXml
}
[pscustomobject]@{
  ok = $true; applied = ($Mode -eq 'apply')
  paper = $size4x6.Display
  borderlessAfter = [string]$ok.PageBorderless
  mediaTypeAfter = [string]$ok.PageMediaType
} | ConvertTo-Json -Compress
`;

function runScript(args) {
  return new Promise((resolve, reject) => {
    const file = path.join(os.tmpdir(), `studiodo-borderless-${process.pid}.ps1`);
    fs.writeFileSync(file, SCRIPT, "utf8");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
      { timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
        if (error) return reject(new Error((String(stderr).trim().split(/\r?\n/)[0] || error.message).slice(0, 300)));
        try { resolve(JSON.parse(String(stdout).trim().split(/\r?\n/).pop())); } catch { reject(new Error("Jawaban PowerShell tidak terbaca")); }
      },
    );
  });
}

const cleanName = (name) => String(name || "").slice(0, 200);

/** Current driver defaults relevant to white edges: paper, borderless, paper type, amount of extension. */
async function readBorderless({ printerName }) {
  if (process.platform !== "win32") return { ok: false, error: "Hanya tersedia di Windows" };
  if (!printerName) return { ok: false, error: "Pilih printer dulu" };
  try { return { ok: true, ...(await runScript([cleanName(printerName), "read", "", ""])) }; }
  catch (error) { return { ok: false, error: error.message }; }
}

/** level: "0".."3" (None/Min/Middle/Max, Canon "Amount of Extension"); dryRun validates without saving. */
async function applyBorderless({ printerName, level, dryRun }) {
  if (process.platform !== "win32") return { ok: false, error: "Hanya tersedia di Windows" };
  if (!printerName) return { ok: false, error: "Pilih printer dulu" };
  const lvl = ["0", "1", "2", "3"].includes(String(level)) ? String(level) : "2";
  try { return await runScript([cleanName(printerName), dryRun ? "check" : "apply", lvl, ""]); }
  catch (error) { return { ok: false, error: error.message }; }
}

module.exports = { readBorderless, applyBorderless };
