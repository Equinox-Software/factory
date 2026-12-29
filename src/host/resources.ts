import { statfsSync } from "node:fs";

export interface ResourceSnapshot {
  availableMb: number;
  totalMb: number;
  cgroupLimitMb: number | null;
  diskFreeMb: number | null;
}

export interface CapacityDecision {
  ok: boolean;
  reason?: string;
}

const MB = 1024 * 1024;

/** Parses /proc/meminfo (kB values) into megabytes. */
export function parseMemInfo(text: string): { totalMb: number; availableMb: number } {
  const read = (key: string): number => {
    const match = text.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m"));
    return match ? Math.floor(Number(match[1]) / 1024) : 0;
  };
  return { totalMb: read("MemTotal"), availableMb: read("MemAvailable") };
}

/** Parses a cgroup v2 memory.max ("max" means unlimited). */
export function parseCgroupMemoryMax(text: string): number | null {
  const value = text.trim();
  if (!value || value === "max") return null;
  const bytes = Number(value);
  return Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes / MB) : null;
}

/**
 * Decides whether heavy work (an agent run, a Gradle build) may start.
 * This host runs several always-on services, so the factory refuses to
 * pile a build on top when memory or disk is short.
 */
export function assessCapacity(
  snapshot: ResourceSnapshot,
  limits: { minAvailableMb: number; minDiskFreeMb: number },
): CapacityDecision {
  if (snapshot.availableMb < limits.minAvailableMb) {
    return {
      ok: false,
      reason: `only ${snapshot.availableMb} MB RAM available, need at least ${limits.minAvailableMb} MB`,
    };
  }
  if (snapshot.diskFreeMb !== null && snapshot.diskFreeMb < limits.minDiskFreeMb) {
    return {
      ok: false,
      reason: `only ${snapshot.diskFreeMb} MB disk free, need at least ${limits.minDiskFreeMb} MB`,
    };
  }
  return { ok: true };
}

/** Reads the live snapshot from the system. */
export async function readResources(): Promise<ResourceSnapshot> {
  const memInfo = await Bun.file("/proc/meminfo").text();
  const { totalMb, availableMb } = parseMemInfo(memInfo);

  let cgroupLimitMb: number | null = null;
  try {
    cgroupLimitMb = parseCgroupMemoryMax(await Bun.file("/sys/fs/cgroup/memory.max").text());
  } catch {
    // cgroup v1 or not containerized: no limit to read.
  }

  let diskFreeMb: number | null = null;
  try {
    const stats = statfsSync(process.cwd());
    diskFreeMb = Math.floor((stats.bavail * stats.bsize) / MB);
  } catch {
    // statfs is not available everywhere; memory alone still gates.
  }

  return { availableMb, totalMb, cgroupLimitMb, diskFreeMb };
}
