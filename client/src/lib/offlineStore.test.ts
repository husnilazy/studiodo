import { describe, expect, it, vi } from "vitest";

// Just enough of IndexedDB for the queue: keyed object stores with put/get/getAll/delete.
const { createSession } = vi.hoisted(() => {
  const stores = new Map<string, { keyPath: string; rows: Map<unknown, unknown> }>();
  const request = (result: unknown) => {
    const req: { result: unknown; onsuccess?: () => void } = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string, options: { keyPath: string }) => stores.set(name, { keyPath: options.keyPath, rows: new Map() }),
    transaction: (name: string) => ({
      objectStore: () => {
        const store = stores.get(name)!;
        return {
          put: (record: Record<string, unknown>) => request(store.rows.set(record[store.keyPath], structuredClone(record)) && record[store.keyPath]),
          get: (key: unknown) => request(structuredClone(store.rows.get(key))),
          getAll: () => request(structuredClone([...store.rows.values()])),
          delete: (key: unknown) => request(store.rows.delete(key)),
        };
      },
    }),
  };
  vi.stubGlobal("indexedDB", {
    open: () => {
      const req: { result: unknown; onupgradeneeded?: () => void; onsuccess?: () => void } = { result: db };
      queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.(); });
      return req;
    },
  });
  return { createSession: vi.fn() };
});

vi.mock("./api", () => ({ api: { createSession } }));
vi.mock("./apiConfig", () => ({ getApiBaseUrl: () => "/api" }));
vi.mock("./sessionStore", () => ({ useKioskSession: { getState: () => ({ sessionId: null }) } }));

import { addPendingSession, createOfflineSessionId, ensureServerSession, serverSessionId, syncOfflineData } from "./offlineStore";

async function queued() {
  const offlineId = createOfflineSessionId();
  await addPendingSession({ offlineId, packageId: "pkg", orientation: "portrait", selectedExtras: [] });
  return offlineId;
}

describe("ensureServerSession", () => {
  it("leaves a server session id alone", async () => {
    await expect(ensureServerSession("abc")).resolves.toBe("abc");
    expect(createSession).not.toHaveBeenCalled();
  });

  it("creates a queued session as an ordinary one, once, before money is taken", async () => {
    const offlineId = await queued();
    const uuid = offlineId.replace(/^offline-/, "");
    createSession.mockReset().mockResolvedValue({ id: uuid });
    await expect(Promise.all([ensureServerSession(offlineId), ensureServerSession(offlineId)])).resolves.toEqual([uuid, uuid]);
    await expect(ensureServerSession(offlineId)).resolves.toBe(uuid);
    await syncOfflineData();
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ clientId: uuid, offline: false }));
  });

  it("fails while the server is unreachable and works on the next try", async () => {
    const offlineId = await queued();
    createSession.mockReset().mockRejectedValueOnce(new Error("Server tidak dapat dijangkau."));
    await expect(ensureServerSession(offlineId)).rejects.toThrow("dijangkau");
    expect(serverSessionId(offlineId)).toBeNull();
    createSession.mockResolvedValue({ id: "real" });
    await expect(ensureServerSession(offlineId)).resolves.toBe("real");
  });
});
