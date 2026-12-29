import { describe, expect, test } from "bun:test";
import { assessCapacity, parseCgroupMemoryMax, parseMemInfo, readResources } from "../../../src/host/resources.ts";

const MEMINFO = `MemTotal:       13107200 kB
MemFree:         1048576 kB
MemAvailable:    7340032 kB
Buffers:          100000 kB`;

describe("resources", () => {
  test("meminfo is read in megabytes", () => {
    const { totalMb, availableMb } = parseMemInfo(MEMINFO);
    expect(totalMb).toBe(12800);
    expect(availableMb).toBe(7168);
  });

  test("this machine can be read, whatever it runs", async () => {
    const { totalMb, availableMb } = await readResources();
    expect(availableMb).toBeGreaterThan(0);
    expect(totalMb).toBeGreaterThanOrEqual(availableMb);
  });

  test("missing keys read as zero", () => {
    expect(parseMemInfo("MemTotal: 1024 kB")).toEqual({ totalMb: 1, availableMb: 0 });
  });

  test("cgroup memory.max is parsed and 'max' means unlimited", () => {
    expect(parseCgroupMemoryMax("8589934592\n")).toBe(8192);
    expect(parseCgroupMemoryMax("max\n")).toBeNull();
    expect(parseCgroupMemoryMax("")).toBeNull();
  });

  test("enough memory and disk passes", () => {
    const decision = assessCapacity(
      { availableMb: 4096, totalMb: 13000, cgroupLimitMb: 12000, diskFreeMb: 50000 },
      { minAvailableMb: 1536, minDiskFreeMb: 2048 },
    );
    expect(decision).toEqual({ ok: true });
  });

  test("low memory is refused with the numbers", () => {
    const decision = assessCapacity(
      { availableMb: 512, totalMb: 13000, cgroupLimitMb: 12000, diskFreeMb: 50000 },
      { minAvailableMb: 1536, minDiskFreeMb: 2048 },
    );
    expect(decision.ok).toBe(false);
    expect(decision.reason).toContain("512 MB RAM");
  });

  test("low disk is refused", () => {
    const decision = assessCapacity(
      { availableMb: 4096, totalMb: 13000, cgroupLimitMb: null, diskFreeMb: 100 },
      { minAvailableMb: 1536, minDiskFreeMb: 2048 },
    );
    expect(decision.ok).toBe(false);
    expect(decision.reason).toContain("disk");
  });

  test("unknown disk free does not block", () => {
    const decision = assessCapacity(
      { availableMb: 4096, totalMb: 13000, cgroupLimitMb: null, diskFreeMb: null },
      { minAvailableMb: 1536, minDiskFreeMb: 2048 },
    );
    expect(decision.ok).toBe(true);
  });
});
