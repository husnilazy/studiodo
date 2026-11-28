import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { connectionKind, isPrivateIPv4, parseRows, probeHost, readPrinterConnections, toConnection } = createRequire(import.meta.url)("./printer-connection.cjs");

describe("connectionKind", () => {
  it.each([
    [{ port: "USB004", monitor: "Dynamic Print Monitor", description: "Virtual printer port for USB" }, "usb"],
    [{ port: "DOT4_001" }, "usb"],
    [{ port: "WSD-1a2b3c4d-0000", monitor: "WSD Port Monitor" }, "network"],
    [{ port: "IP_192.168.1.25", host: "192.168.1.25", description: "Standard TCP/IP Port" }, "network"],
    [{ port: "EP1A2B3C:L8050 SERIES", monitor: "EpsonNet Print Port" }, "network"],
    [{ port: "\\\\KASIR\\L8050", shared: true }, "network"],
    [{ port: "BTHPRINT1" }, "bluetooth"],
    [{ port: "LPT1:", monitor: "Local Monitor" }, "cable"],
    [{ port: "PORTPROMPT:", monitor: "Local Monitor" }, "virtual"],
    [{ port: "nul:" }, "virtual"],
    [{ port: "SHRFAX:" }, "virtual"],
    [{ port: "Microsoft.Office.OneNote_16001_x64__8wekyb", monitor: "App Monitor" }, "virtual"],
    [{ port: "SOMETHING9:" }, "unknown"],
  ])("%j is %s", (row, kind) => {
    expect(connectionKind(row)).toBe(kind);
  });
});

describe("toConnection", () => {
  it("trusts Windows for a cable printer, and its offline flag for any printer", () => {
    expect(toConnection({ name: "A", port: "USB001", status: 3 }).status).toBe("ready");
    expect(toConnection({ name: "A", port: "USB001", offline: true }).status).toBe("offline");
    expect(toConnection({ name: "A", port: "WSD-1", status: 7 }).status).toBe("offline");
  });

  it("does not call a network printer ready just because Windows says idle", () => {
    expect(toConnection({ name: "A", port: "WSD-1", status: 3 }).status).toBe("unknown");
  });

  it("reads the address from the port name", () => {
    expect(toConnection({ name: "A", port: "IP_192.168.1.25" }).host).toBe("192.168.1.25");
    expect(toConnection({ name: "A", port: "192.168.1.30_1" }).host).toBe("192.168.1.30");
  });
});

describe("parseRows", () => {
  it("accepts a list, a single object and no output", () => {
    expect(parseRows('[{"name":"A"},{"name":"B"}]')).toHaveLength(2);
    expect(parseRows('{"name":"A"}')).toHaveLength(1);
    expect(parseRows("")).toEqual([]);
  });
});

describe("probeHost", () => {
  it("only probes addresses inside the local network", async () => {
    for (const host of ["192.168.1.5", "10.0.0.2", "172.31.4.4", "169.254.10.1"]) expect(isPrivateIPv4(host)).toBe(true);
    const connect = vi.fn();
    for (const host of ["8.8.8.8", "127.0.0.1", "172.32.0.1", "192.168.1.999", "printer.local", "192.168.1.5; calc", ""]) {
      expect((await probeHost(host, { connect })).ok).toBe(false);
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it("reports which printer ports answered", async () => {
    const answer = await probeHost(" 192.168.1.25 ", { connect: async (_host: string, port: number) => port === 9100 || port === 631 });
    expect(answer).toEqual({ ok: true, reachable: true, openPorts: [9100, 631] });
    expect((await probeHost("192.168.1.25", { connect: async () => false })).reachable).toBe(false);
  });
});

describe("readPrinterConnections", () => {
  const list = async () => JSON.stringify([
    { name: "USB", port: "USB004", status: 3 },
    { name: "Wifi on", port: "IP_192.168.1.25", host: "192.168.1.25", status: 3 },
    { name: "Wifi off", port: "IP_192.168.1.26", host: "192.168.1.26", status: 3 },
    { name: "WSD", port: "WSD-abc", status: 3 },
  ]);

  it("asks a network printer with a known address whether it is there", async () => {
    const probe = vi.fn(async (host: string) => ({ ok: true, reachable: host.endsWith(".25"), openPorts: [] }));
    const printers = await readPrinterConnections({ platform: "win32", list, probe });
    expect(printers.map((p: { status: string }) => p.status)).toEqual(["ready", "ready", "offline", "unknown"]);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("returns nothing outside Windows", async () => {
    expect(await readPrinterConnections({ platform: "linux", list })).toEqual([]);
  });
});
