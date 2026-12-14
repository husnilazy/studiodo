import { afterEach, describe, expect, it, vi } from "vitest";

const PUBLIC = "https://qr.example/api";

async function load(options: { desktop: boolean; stored?: string; health?: unknown }) {
  vi.resetModules();
  vi.stubEnv("VITE_DEFAULT_API_BASE_URL", PUBLIC);
  const store = new Map<string, string>(options.stored ? [["studiodo-api-base-url", options.stored]] : []);
  vi.stubGlobal("location", { protocol: "file:" });
  vi.stubGlobal("window", options.desktop ? { studiodo: {} } : {});
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  const fetch = vi.fn(async () => {
    if (options.health === undefined) throw new Error("ECONNREFUSED");
    return new Response(JSON.stringify(options.health), { status: 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return { config: await import("./apiConfig"), fetch };
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const OURS = { ok: true, service: "studiodo-server" };

describe("the server on this PC", () => {
  it("is used instead of the public address, also when pairing stored that address", async () => {
    for (const stored of [undefined, PUBLIC]) {
      const { config } = await load({ desktop: true, stored, health: OURS });
      expect(await config.detectLocalServer()).toBe(true);
      expect(config.getApiBaseUrl()).toBe("http://localhost:4050/api");
      expect(config.getConfiguredApiBaseUrl()).toBe(PUBLIC);
    }
  });

  it("is ignored when absent, when something else answers, or outside the desktop app", async () => {
    for (const options of [{ desktop: true }, { desktop: true, health: { service: "other" } }, { desktop: false, health: OURS }]) {
      const { config } = await load(options);
      expect(await config.detectLocalServer()).toBe(false);
      expect(config.getApiBaseUrl()).toBe(PUBLIC);
    }
  });

  it("never overrides a server the operator typed in", async () => {
    const custom = await load({ desktop: true, stored: "https://studio.example/api", health: OURS });
    expect(await custom.config.detectLocalServer()).toBe(false);
    expect(custom.fetch).not.toHaveBeenCalled();

    const later = await load({ desktop: true, health: OURS });
    await later.config.detectLocalServer();
    later.config.setApiBaseUrl("https://studio.example/api");
    expect(later.config.getApiBaseUrl()).toBe("https://studio.example/api");
  });
});
