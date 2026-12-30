import { describe, expect, it } from "vitest";
import { codesFromRows, numberedCodes, parseCsv } from "./codeImport";

describe("voucher code import", () => {
  it("takes the Kode column from an Indonesian-Excel CSV (semicolons, BOM, title line, quotes)", () => {
    const csv = '\uFEFFDaftar tiket\r\nNo;Kode Voucher;Nama\r\n1;00123;Ani\r\n2;"AB;""C""";Budi\r\n\r\n';
    expect(codesFromRows(parseCsv(csv)).codes).toEqual(["00123", 'AB;"C"']);
  });
  it("takes the first filled column when there is no header", () => {
    expect(codesFromRows(parseCsv("A1\nA2\nA3")).codes).toEqual(["A1", "A2", "A3"]);
    expect(codesFromRows(parseCsv(",B1,x\n,B2,y")).codes).toEqual(["B1", "B2"]);
  });
  it("reads this app's own CSV download back", () => {
    expect(codesFromRows(parseCsv('kode,terpakai,maksimal\r\n"VIP-1",0,1')).codes).toEqual(["VIP-1"]);
  });
});

describe("numbered voucher codes", () => {
  it("pads to the asked width", () => {
    const codes = numberedCodes("pb-", 1, 100, 3);
    expect([codes.length, codes[0], codes[9], codes[99]]).toEqual([100, "PB-001", "PB-010", "PB-100"]);
  });
  it("refuses a backwards or oversized range", () => {
    expect(numberedCodes("A", 5, 4, 1)).toEqual([]);
    expect(numberedCodes("A", 1, 5000, 1)).toEqual([]);
  });
});
