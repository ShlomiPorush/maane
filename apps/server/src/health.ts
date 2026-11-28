import { access, readFile, rm } from "node:fs/promises"

const DRAIN_FILE = "/tmp/drain"

export const WORKER_HEARTBEAT_FILE = "/tmp/maane-worker-heartbeat"

export const WORKER_HEARTBEAT_MAX_AGE_MS = 3 * 60_000

export async function serverHealthy(port: number, drainFile = DRAIN_FILE): Promise<boolean> {
  const draining = await access(drainFile).then(
    () => true,
    () => false,
  )
  if (draining) return false
  try {
    const response = await fetch(`http://127.0.0.1:${port}/healthz/ready`, { signal: AbortSignal.timeout(4000) })
    return response.ok
  } catch {
    return false
  }
}

export async function workerHealthy(heartbeatFile = WORKER_HEARTBEAT_FILE, now = Date.now()): Promise<boolean> {
  const text = await readFile(heartbeatFile, "utf8").catch(() => "")
  const age = now - Number(text)
  return text !== "" && Number.isFinite(age) && age >= 0 && age < WORKER_HEARTBEAT_MAX_AGE_MS
}

export async function containerHealthy(
  port: number,
  files: { drain?: string; heartbeat?: string } = {},
): Promise<boolean> {
  return (await workerHealthy(files.heartbeat)) || (await serverHealthy(port, files.drain))
}

export async function stopDraining(drainFile = DRAIN_FILE): Promise<void> {
  await rm(drainFile, { force: true })
}
