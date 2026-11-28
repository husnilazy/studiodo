// How each Windows printer is connected: USB cable, over the network (Wi-Fi or LAN), and so on.
//
// Windows only knows the PORT a printer was installed on. It cannot tell whether a network printer reaches the router
// over Wi-Fi or over a LAN cable, so both are reported as "network". One physical printer installed both ways shows up
// as two entries, one per port.
//
// No Electron in this file, so it can be tested and run with plain Node.

const { execFile } = require("child_process");
const net = require("net");

/** Raw printing, LPR, IPP and the printer's own web page: any of them answering means the printer is there. */
const PRINTER_PORTS = [9100, 515, 631, 80];

const LIST_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
  "$ports=@{}",
  "try { Get-PrinterPort | ForEach-Object { $ports[$_.Name]=$_ } } catch {}",
  "$rows=@(Get-CimInstance Win32_Printer | ForEach-Object {",
  "  $p=$null; if ($_.PortName) { $p=$ports[$_.PortName] }",
  "  [pscustomobject]@{ name=$_.Name; port=$_.PortName; shared=[bool]$_.Network; offline=[bool]$_.WorkOffline; status=[int]$_.PrinterStatus; host=$p.PrinterHostAddress; monitor=$p.PortMonitor; description=$p.Description }",
  "})",
  "ConvertTo-Json -InputObject $rows -Compress",
].join("\n");

/** @returns {"usb"|"network"|"bluetooth"|"cable"|"virtual"|"unknown"} */
function connectionKind(row) {
  const port = String(row.port || "");
  const about = `${row.monitor || ""} ${row.description || ""}`;
  if (/^(PORTPROMPT:|nul:|SHRFAX:|FILE:|XPSPort:)/i.test(port) || /^Microsoft\.Office\.OneNote/i.test(port) || /App Monitor/i.test(about)) return "virtual";
  if (/^(USB\d|DOT4)/i.test(port)) return "usb";
  if (/^(BTH|Bluetooth)/i.test(port) || /bluetooth/i.test(about)) return "bluetooth";
  // WSD and IPP are network discovery protocols; EP1A2B3C:… is Epson's network port; IP_… is Windows' TCP/IP port.
  if (row.host || row.shared || /^(WSD|IP_|https?:|ipps?:|\\\\|EP[0-9A-F]{6}:)/i.test(port) || /TCP\/IP|EpsonNet|WSD|IPP|Network/i.test(about)) return "network";
  if (/^(LPT|COM)\d/i.test(port)) return "cable";
  return "unknown";
}

/** The printer's address when the port carries one. */
function hostOf(row) {
  if (row.host) return String(row.host);
  const found = /^(?:IP_)?((?:\d{1,3}\.){3}\d{1,3})(?:_\d+)?$/.exec(String(row.port || ""));
  return found ? found[1] : null;
}

/** Only addresses inside the shop's own network may be probed. */
function isPrivateIPv4(host) {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host || ""));
  if (!parts) return false;
  const [a, b, c, d] = parts.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

function tryPort(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host);
  });
}

/** Does something that behaves like a printer answer at this address? Connects and hangs up; sends nothing. */
async function probeHost(host, { timeoutMs = 1500, connect = tryPort } = {}) {
  const address = String(host || "").trim();
  if (!isPrivateIPv4(address)) return { ok: false, error: "Masukkan alamat IP printer di jaringan lokal, contoh 192.168.1.25" };
  const results = await Promise.all(PRINTER_PORTS.map((port) => connect(address, port, timeoutMs)));
  const openPorts = PRINTER_PORTS.filter((_, index) => results[index]);
  return { ok: true, reachable: openPorts.length > 0, openPorts };
}

function toConnection(row) {
  const kind = connectionKind(row);
  // Win32_Printer.PrinterStatus 7 = offline. For network printers Windows often still says "idle" when the printer is
  // off, so "ready" there is only trusted after the printer itself has answered (see readPrinterConnections).
  const offline = row.offline === true || row.status === 7;
  const status = offline ? "offline" : kind === "usb" || kind === "cable" ? "ready" : "unknown";
  return { name: String(row.name), kind, port: String(row.port || ""), host: hostOf(row), status };
}

function parseRows(stdout) {
  const data = JSON.parse(String(stdout).trim() || "[]");
  return (Array.isArray(data) ? data : [data]).filter((row) => row && row.name);
}

function runList() {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(LIST_SCRIPT, "utf16le").toString("base64");
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

async function readPrinterConnections({ platform = process.platform, list = runList, probe = probeHost } = {}) {
  if (platform !== "win32") return [];
  const printers = parseRows(await list()).map(toConnection);
  return Promise.all(
    printers.map(async (printer) => {
      if (printer.kind !== "network" || !printer.host) return printer;
      const answer = await probe(printer.host);
      // An address outside the local network cannot be checked, so what Windows said stands.
      return answer.ok ? { ...printer, status: answer.reachable ? "ready" : "offline" } : printer;
    }),
  );
}

module.exports = { readPrinterConnections, probeHost, isPrivateIPv4, connectionKind, toConnection, parseRows, PRINTER_PORTS };
