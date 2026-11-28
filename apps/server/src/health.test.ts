import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { containerHealthy, serverHealthy, stopDraining, workerHealthy } from "./health.ts"

let server: Server
let port: number
let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "maane-health-"))
  server = createServer((request, response) => {
    response.statusCode = request.url === "/healthz/ready" ? 200 : 404
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

describe("the server's health check", () => {
  it("passes while the server answers ready", async () => {
    expect(await serverHealthy(port, join(dir, "drain"))).toBe(true)
  })

  it("fails while the drain file exists, though the server still answers, and passes once it is removed", async () => {
    const drain = join(dir, "drain")
    await writeFile(drain, "")
    expect(await serverHealthy(port, drain)).toBe(false)
    await stopDraining(drain)
    expect(await serverHealthy(port, drain)).toBe(true)
  })
})

describe("the worker's health check", () => {
  it("passes on a heartbeat younger than three minutes, and fails on an old, future, missing or unreadable one", async () => {
    const heartbeat = join(dir, "heartbeat")
    const now = Date.now()
    await writeFile(heartbeat, String(now - 60_000))
    expect(await workerHealthy(heartbeat, now)).toBe(true)
    await writeFile(heartbeat, String(now - 3 * 60_000))
    expect(await workerHealthy(heartbeat, now)).toBe(false)
    await writeFile(heartbeat, String(now + 1000))
    expect(await workerHealthy(heartbeat, now)).toBe(false)
    await writeFile(heartbeat, "not a time")
    expect(await workerHealthy(heartbeat, now)).toBe(false)
    expect(await workerHealthy(join(dir, "no-heartbeat"), now)).toBe(false)
  })
})

describe("the image's health check, for the server and the worker", () => {
  it("passes in the server while it serves, and fails while it drains", async () => {
    const files = { drain: join(dir, "server-drain"), heartbeat: join(dir, "server-heartbeat") }
    expect(await containerHealthy(port, files)).toBe(true)
    await writeFile(files.drain, "")
    expect(await containerHealthy(port, files)).toBe(false)
    await stopDraining(files.drain)
  })

  it("passes in the worker on its heartbeat, with nothing on the port and a drain, and fails once it is old", async () => {
    const files = { drain: join(dir, "worker-drain"), heartbeat: join(dir, "worker-heartbeat") }
    const closed = await unusedPort()
    await writeFile(files.drain, "")
    await writeFile(files.heartbeat, String(Date.now()))
    expect(await containerHealthy(closed, files)).toBe(true)
    await writeFile(files.heartbeat, String(Date.now() - 3 * 60_000))
    expect(await containerHealthy(closed, files)).toBe(false)
  })
})

async function unusedPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const free = (probe.address() as AddressInfo).port
  await new Promise((resolve) => probe.close(resolve))
  return free
}
