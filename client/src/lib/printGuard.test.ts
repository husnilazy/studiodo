import { beforeEach, describe, expect, it } from "vitest";
import { MAX_PRINT_ATTEMPTS, beginPrintRun, closePrintRun, failPrintRun, markJobSent, printRunState, resetPrintRuns } from "./printGuard";

beforeEach(() => resetPrintRuns());

describe("printGuard", () => {
  it("lets only the first of many quick taps through", () => {
    const taps = Array.from({ length: 10 }, () => beginPrintRun("s1:main"));
    expect(taps.filter((tap) => tap !== null)).toEqual([0]);
  });

  it("stays closed once the printer has the job", () => {
    beginPrintRun("s1:main");
    markJobSent("s1:main");
    closePrintRun("s1:main");
    expect(printRunState("s1:main")).toBe("sent");
    expect(beginPrintRun("s1:main")).toBeNull();
    // A late failure report must not reopen it.
    expect(failPrintRun("s1:main")).toBe("sent");
    expect(beginPrintRun("s1:main")).toBeNull();
  });

  it("retries only the jobs that never reached the printer", () => {
    expect(beginPrintRun("s1:main")).toBe(0);
    markJobSent("s1:main");
    expect(failPrintRun("s1:main")).toBe("ready");
    expect(beginPrintRun("s1:main")).toBe(1);
  });

  it("stops after a few failed attempts", () => {
    for (let attempt = 1; attempt <= MAX_PRINT_ATTEMPTS; attempt += 1) {
      expect(beginPrintRun("s1:main")).toBe(0);
      expect(failPrintRun("s1:main")).toBe(attempt === MAX_PRINT_ATTEMPTS ? "blocked" : "ready");
    }
    expect(beginPrintRun("s1:main")).toBeNull();
  });

  it("keeps sessions and paid extra prints apart", () => {
    beginPrintRun("s1:main");
    closePrintRun("s1:main");
    expect(beginPrintRun("s2:main")).toBe(0);
    expect(beginPrintRun("s1:extra:1")).toBe(0);
  });
});
