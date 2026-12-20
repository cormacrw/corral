import { statfs } from 'node:fs/promises'
import { arch, cpus, freemem, loadavg, platform, totalmem } from 'node:os'

const startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString()

export function hostDetails(dataDir: string) {
  const processors = cpus()
  return {
    platform: platform(), arch: arch(), cpuCount: processors.length, cpuModel: processors[0]?.model,
    totalMemory: totalmem(), startedAt, dataDir
  }
}

export async function hostUsage(dataDir: string) {
  const disk = await statfs(dataDir).catch(() => null)
  return {
    load: loadavg(), freeMemory: freemem(),
    ...(disk && { diskFree: disk.bavail * disk.bsize, diskTotal: disk.blocks * disk.bsize })
  }
}
