import { describe, expect, test } from "bun:test";
import { ipSortKey, poolRange } from "../address";

describe("poolRange", () => {
  test("a /24 pool from offset 10, 200 addresses", () => {
    expect(poolRange("192.168.88.1", 24, 10, 200)).toEqual({
      first: "192.168.88.10",
      last: "192.168.88.209",
    });
  });
  test("the network address comes from the prefix, not the router address", () => {
    expect(poolRange("10.0.5.77", 22, 1, 3)).toEqual({ first: "10.0.4.1", last: "10.0.4.3" });
  });
  test("a pool that reaches the broadcast address is refused", () => {
    expect(poolRange("192.168.88.1", 24, 100, 156)).toBeNull();
    expect(poolRange("192.168.88.1", 24, 100, 155)).not.toBeNull();
  });
  test("unreadable input is null", () => {
    expect(poolRange("", 24, 10, 10)).toBeNull();
    expect(poolRange("192.168.88.1", 0, 10, 10)).toBeNull();
    expect(poolRange("192.168.88.1", 24, 0, 10)).toBeNull();
  });
});

describe("ipSortKey", () => {
  test("numeric, not lexical", () => {
    expect(ipSortKey("192.168.88.9")).toBeLessThan(ipSortKey("192.168.88.10"));
  });
  test("empty sorts last", () => {
    expect(ipSortKey("")).toBe(Number.MAX_SAFE_INTEGER);
  });
});
