import { describe, expect, test } from "bun:test";
import { inSubnet } from "../address";
import { shortVendor } from "../vendor";

describe("shortVendor", () => {
  test.each([
    ["Apple, Inc.", "Apple"],
    ["Samsung Electronics Co.,Ltd", "Samsung"],
    ["Tenda Technology Co.,Ltd.Dongguan branch", "Tenda"],
    ["DWnet Technologies(Suzhou) Corporation", "DWnet"],
    ["Espressif Inc.", "Espressif"],
    ["Tuya Smart Inc.", "Tuya Smart"],
    ["Quectel Wireless Solutions Co.,Ltd.", "Quectel Wireless Solutions"],
    ["Qingdao HaierTechnology Co.,Ltd", "Qingdao HaierTechnology"],
  ])("%s -> %s", (input, expected) => {
    expect(shortVendor(input)).toBe(expected);
  });
  test("never empties a name", () => {
    expect(shortVendor("Technology")).toBe("Technology");
  });
});

describe("inSubnet", () => {
  test("hosts in, network/broadcast/outside out", () => {
    expect(inSubnet("192.168.88.1", 24, "192.168.88.121")).toBe(true);
    expect(inSubnet("192.168.88.1", 24, "192.168.88.0")).toBe(false);
    expect(inSubnet("192.168.88.1", 24, "192.168.88.255")).toBe(false);
    expect(inSubnet("192.168.88.1", 24, "192.168.89.2")).toBe(false);
    expect(inSubnet("192.168.88.1", 24, "192.168.88")).toBe(false);
  });
});
