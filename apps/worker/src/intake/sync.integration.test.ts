import { randomInt } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { SYSTEM } from "@maane/server/audit"
import { auditLog, intakeCursor, intakeSource, message, storedFile } from "@maane/server/db/schema"
import { log } from "@maane/server/log"
import { createSettingsCipher } from "@maane/server/settings/crypto"
import { Settings } from "@maane/server/settings/service"
import { MEGABYTE } from "@maane/shared"
import { eq, sql } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { graphTest } from "../checks.ts"
import { eicar } from "../files/samples.ts"
import { clamdScanner, type Scanner } from "../files/scanner.ts"
import { sha256Of } from "../files/service.ts"
import { refusedAddress, type StandInClamd, startStandInClamd } from "../testing/clamd.ts"
import { type IntakeHarness, startIntake } from "../testing/intake.ts"
import { encodedWord, fromCodePoints, INVOICE, mime, SHALOM, SHALOM_OLAM } from "../testing/mime.ts"
import { GraphGateway } from "./graph.ts"
import { reconcileIntakeSource } from "./jobs.ts"
import { MAX_RETRIES_PER_RUN } from "./retry.ts"
import { IntakeSync, isRefusedValue } from "./sync.ts"

let clamd: StandInClamd
let intake: IntakeHarness | null = null

beforeAll(async () => {
  clamd = await startStandInClamd()
})
afterAll(async () => {
  await clamd.close()
})
afterEach(async () => {
  await intake?.close()
  intake = null
})

const start = async (...args: Parameters<typeof startIntake> extends [unknown, ...infer R] ? R : never) => {
  intake = await startIntake(clamd, ...args)
  return intake
}

const cursorOf = async (h: IntakeHarness, folder = "inbox") =>
  (await h.database.db.select().from(intakeCursor).where(eq(intakeCursor.folder, folder)))[0]

const count = async (h: IntakeHarness) => (await h.database.db.select().from(message)).length

async function everythingStored(h: IntakeHarness): Promise<string> {
  const tables = [
    "message",
    "message_part",
    "intake_record",
    "ticket",
    "ticket_participant",
    "audit_log",
    "stored_file",
  ]
  let all = ""
  for (const table of tables) {
    const result = await h.database.pool.query(`select coalesce(json_agg(t)::text, '') as rows from ${table} t`)
    all += result.rows[0].rows
  }
  return all
}

async function filesUnder(dir: string): Promise<Buffer[]> {
  const out: Buffer[] = []
  for (const shard of await readdir(dir)) {
    for (const name of await readdir(join(dir, shard)).catch(() => [] as string[]))
      out.push(await readFile(join(dir, shard, name)))
  }
  return out
}

describe("stage one: delta paging, the cursor, and vanished items", () => {
  it("stores every message once after a crash between a page's commit and its cursor, and moves the cursor only after", async () => {
    const h = await start()
    h.graph.pageSize = 2
    const ids = Array.from({ length: 5 }, (_, i) => h.graph.add(mime({ subject: `paging ${i}` })))
    await expect(
      h.sync.run({
        afterMessages: async (folder, page) => {
          if (folder === "inbox" && page === 1) throw new Error("crash")
        },
      }),
    ).rejects.toThrow("crash")
    expect(await count(h)).toBe(2)
    expect(await cursorOf(h)).toBeUndefined()
    await expect(
      h.sync.run({
        afterMessages: async (folder, page) => {
          if (folder === "inbox" && page === 2) throw new Error("crash")
        },
      }),
    ).rejects.toThrow("crash")
    expect((await cursorOf(h))?.link).toContain("$skiptoken=")
    expect(await count(h)).toBe(4)
    const before = h.graph.requests.length
    const summary = await h.sync.run()
    expect(summary).toMatchObject({ status: "done", stored: 1 })
    const deltaRequests = h.graph.requests.slice(before).filter((line) => line.includes("/inbox/messages/delta"))
    expect(deltaRequests[0]).toContain("$skiptoken=")
    expect((await h.database.db.select().from(message)).map((row) => row.graphId).sort()).toEqual([...ids].sort())
    expect((await cursorOf(h))?.link).toContain("$deltatoken=")
    expect((await cursorOf(h, "junkemail"))?.link).toContain("$deltatoken=")
    expect(h.graph.withoutImmutableIds).toEqual([])
  })

  it("syncs a folder in full when its delta token expired, skipping what is stored", async () => {
    const h = await start()
    h.graph.add(mime())
    h.graph.add(mime(), { folder: "junkemail" })
    await h.sync.run()
    expect(await count(h)).toBe(2)
    const late = h.graph.add(mime({ subject: "after the token expired" }))
    h.graph.expireTokens()
    const before = h.graph.requests.length
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 1, skipped: 2 })
    expect(h.graph.requests.slice(before).some((line) => / 410|deltatoken/.test(line))).toBe(true)
    expect((await h.messageOf(late)).subject).toBe("after the token expired")
    expect(await count(h)).toBe(3)
  })

  it("skips @removed entries, keeps what it stored, and records a message that vanished before its content was read", async () => {
    const h = await start()
    const kept = h.graph.add(mime({ subject: "kept" }))
    await h.sync.run()
    h.graph.remove(kept)
    const never = h.graph.add(mime({ subject: "never stored" }))
    h.graph.remove(never)
    const vanished = h.graph.add(mime({ messageId: "vanished@example.com", subject: "vanished" }))
    h.graph.vanish(vanished)
    const after = h.graph.add(mime({ subject: "after" }))
    const summary = await h.sync.run()
    expect(summary).toMatchObject({ status: "done", removed: 2 })
    expect((await h.messageOf(kept)).subject).toBe("kept")
    expect(await h.database.db.select().from(message).where(eq(message.graphId, never))).toEqual([])
    expect(await h.messageOf(vanished)).toMatchObject({
      content: "unavailable",
      reviewFlags: ["not_read"],
      subject: "vanished",
      messageIdHeader: null,
      graph: expect.objectContaining({ internetMessageId: "<vanished@example.com>" }),
    })
    expect(await h.retry.run()).toMatchObject({ messages: 1, decided: 1 })
    expect(await h.messageOf(vanished)).toMatchObject({
      content: "unavailable",
      reviewFlags: ["unavailable"],
      subject: "vanished",
      graph: expect.objectContaining({ internetMessageId: "<vanished@example.com>" }),
    })
    expect((await h.messageOf(after)).content).toBe("parsed")
    expect((await cursorOf(h))?.link).toContain("$deltatoken=")
  })

  it("retries a throttled request after Retry-After, and keeps the cursor when Graph cannot be reached", async () => {
    const h = await start()
    const id = h.graph.add(mime())
    h.graph.throttle(2)
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 1 })
    expect((await h.messageOf(id)).content).toBe("parsed")
    const cursor = await cursorOf(h)
    h.graph.add(mime())
    h.graph.refuse(true)
    await expect(h.sync.run()).rejects.toThrow()
    expect(await cursorOf(h)).toEqual(cursor)
    expect(await count(h)).toBe(1)
    h.graph.refuse(false)
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 1 })
  })

  it("reads the next folder although a message of the first one fails, keeps the first one's cursor, and reports it", async () => {
    const h = await start()
    await h.sync.run()
    const cursor = await cursorOf(h)
    const failing = h.graph.add(mime({ subject: "failing" }))
    h.graph.fail(failing, 503)
    const junk = h.graph.add(mime({ subject: "junk" }), { folder: "junkemail" })
    await expect(h.sync.run()).rejects.toMatchObject({ statusCode: 503 })
    expect((await h.messageOf(junk)).content).toBe("parsed")
    expect(await cursorOf(h)).toEqual(cursor)
    expect(await count(h)).toBe(1)
  })

  it("records a message larger than files.maxBytes and one mailparser cannot parse, and goes on", async () => {
    const h = await start()
    await h.settings.update({ "files.maxBytes": 2 * MEGABYTE }, SYSTEM)
    const big = h.graph.add(
      mime({
        attachments: [
          { fileName: "big.bin", contentType: "application/octet-stream", content: Buffer.alloc(2 * MEGABYTE) },
        ],
      }),
    )
    const unparsable = h.graph.add(Buffer.from(`Subject: broken\r\nX-Long: ${"a".repeat(1_100_000)}\r\n\r\nbody\r\n`))
    const malformed = h.graph.add(
      Buffer.from(
        "From: dana@example.com\r\nSubject: malformed\r\nContent-Type: multipart/mixed; boundary=XX\r\n\r\n--XX\r\n" +
          "Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n!!!not base64***\r\n--XX\r\nContent-Type: image/png\r\n",
        "latin1",
      ),
    )
    const valid = h.graph.add(mime({ subject: "valid" }))
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 4 })
    expect(await h.messageOf(big)).toMatchObject({ content: "too_large", reviewFlags: ["too_large"] })
    expect(await h.messageOf(unparsable)).toMatchObject({ content: "unparsed", reviewFlags: ["parse_failed"] })
    expect(await h.messageOf(malformed)).toMatchObject({ content: "parsed", subject: "malformed" })
    expect(await h.messageOf(valid)).toMatchObject({ content: "parsed", subject: "valid" })
  })

  it("takes in a message with keys longer than mail allows, and goes on with the next one", async () => {
    const h = await start()
    await h.organization("Example Support", [{ value: "support@example.com", isDefault: true }])
    const long = `${"x".repeat(3000)}@example.com`
    const hostile = h.graph.add(
      mime({
        messageId: long,
        inReplyTo: long,
        references: [long, ...Array.from({ length: 300 }, (_, i) => `missing-${i}@example.com`)],
        cc: `${"a".repeat(3000)}@example.com`,
      }),
    )
    const valid = h.graph.add(mime({ subject: "after the long keys" }))
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 2 })
    expect(await h.messageOf(hostile)).toMatchObject({ content: "parsed", messageIdHeader: null, inReplyTo: [] })
    expect((await h.messageOf(hostile)).references.length).toBeLessThanOrEqual(50)
    expect((await h.messageOf(valid)).subject).toBe("after the long keys")
    expect(await h.processor.run()).toEqual({ processed: 2, failed: 0 })
    expect((await h.ticketOf(hostile))?.id).toBeDefined()
  })

  it("opens a ticket for mail whose Message-IDs are too long for an index only in bytes", async () => {
    const h = await start()
    await h.organization("Example Support", [{ value: "support@example.com", isDefault: true }])
    const id = () =>
      Array.from({ length: 95 }, () =>
        encodedWord(fromCodePoints(...Array.from({ length: 10 }, () => randomInt(0x4e00, 0xa000)))),
      ).join("\r\n ")
    const own = h.graph.add(mime({ messageId: null, headers: [["Message-ID", id()]] }))
    const replying = h.graph.add(
      mime({
        headers: [
          ["In-Reply-To", id()],
          ["References", id()],
        ],
      }),
    )
    await h.round()
    for (const graphId of [own, replying]) {
      expect(await h.messageOf(graphId)).toMatchObject({ content: "parsed", state: "processed" })
      expect(await h.ticketOf(graphId)).toBeDefined()
    }
  })

  it("processes once a message whose In-Reply-To names 70,000 IDs, and goes on", async () => {
    const h = await start()
    await h.organization("Example Support", [{ value: "support@example.com", isDefault: true }])
    const ids = Array.from({ length: 70_000 }, (_, i) => `<${i.toString(36)}@x>`).join(" ")
    const flood = h.graph.add(mime({ headers: [["In-Reply-To", ids]] }), {
      receivedAt: new Date(Date.UTC(2026, 10, 1)),
    })
    const next = h.graph.add(mime({ subject: "next" }), { receivedAt: new Date(Date.UTC(2026, 10, 2)) })
    expect(await h.sync.run()).toMatchObject({ stored: 2 })
    expect((await h.messageOf(flood)).inReplyTo).toHaveLength(50)
    expect(await h.processor.run()).toEqual({ processed: 2, failed: 0 })
    expect((await h.messageOf(flood)).state).toBe("processed")
    expect((await h.ticketOf(next))?.id).toBeDefined()
  }, 60_000)

  it("tells a value the database refuses from a failure worth retrying", async () => {
    expect(isRefusedValue(Object.assign(new Error("index row size"), { code: "54000" }))).toBe(true)
    expect(isRefusedValue({ cause: { code: "22P05" } })).toBe(true)
    expect(isRefusedValue(Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }))).toBe(false)
    expect(isRefusedValue(Object.assign(new Error("terminating"), { code: "57P01" }))).toBe(false)
    expect(isRefusedValue(Object.assign(new Error("bind message"), { code: "08P01" }))).toBe(true)
  })

  it("stores U+0000 and an unpaired surrogate as U+FFFD, flags them, and goes on with the next message", async () => {
    const h = await start()
    const nul = h.graph.add(
      Buffer.from(
        "From: dana@example.com\r\nSubject: nul\r\nContent-Type: text/plain; charset=utf-8\r\n" +
          "Content-Transfer-Encoding: quoted-printable\r\n\r\nab=00cd\r\n",
        "latin1",
      ),
    )
    const afterNul = h.graph.add(mime({ subject: "after the nul" }))
    const cesu = h.graph.add(mime({ subject: "=?CESU-8?Q?=ED=A0=80?=" }))
    const afterCesu = h.graph.add(mime({ subject: "after the surrogate" }))
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 4 })
    const replacement = fromCodePoints(0xfffd)
    expect(await h.messageOf(nul)).toMatchObject({
      textBody: `ab${replacement}cd\n`,
      reviewFlags: ["invalid_characters"],
    })
    expect(await h.messageOf(cesu)).toMatchObject({ subject: replacement, reviewFlags: ["invalid_characters"] })
    expect(await h.messageOf(afterNul)).toMatchObject({ subject: "after the nul", reviewFlags: [] })
    expect(await h.messageOf(afterCesu)).toMatchObject({ subject: "after the surrogate", reviewFlags: [] })
    await h.organization("Example Support", [{ value: "support@example.com", isDefault: true }])
    await h.processor.run()
    expect((await h.messageOf(cesu)).state).toBe("processed")
  })
})

describe("mail that waits for a default support address", () => {
  it("is named once per round that stores it, and no more once a default address exists", async () => {
    const h = await start()
    const warn = vi.spyOn(log, "warn")
    const waiting = () => warn.mock.calls.filter(([text]) => text.includes("no support address is the default"))
    try {
      h.graph.add(mime({ subject: "first" }))
      h.graph.add(mime({ subject: "second" }))
      expect(await h.sync.run()).toMatchObject({ stored: 2 })
      expect(waiting()).toEqual([[expect.any(String), { stored: 2 }]])
      expect(await h.sync.run()).toMatchObject({ stored: 0 })
      expect(await h.processor.run()).toEqual({ processed: 0, failed: 0 })
      expect(waiting()).toHaveLength(1)
      await h.organization("Example Support", [{ value: "help@example.com", isDefault: true }])
      h.graph.add(mime({ subject: "third" }))
      expect(await h.sync.run()).toMatchObject({ stored: 1 })
      expect(waiting()).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe("waiting and the raw MIME", () => {
  const flaky = (marker: (bytes: Uint8Array) => boolean) => {
    const state = { down: true }
    const scanner: Scanner = {
      ...clamdScanner,
      scan: async (address, bytes, deadline) =>
        state.down && marker(bytes) ? { kind: "error" } : clamdScanner.scan(address, bytes, deadline),
    }
    return { state, scanner }
  }

  it("keeps the raw MIME once a part that waited scans clean, when the raw message scanned clean first", async () => {
    const { state, scanner } = flaky((bytes) => Buffer.from(bytes).includes("WAIT-ONCE"))
    intake = await startIntake(clamd, {}, { scanner })
    const h = intake
    const id = h.graph.add(
      mime({ attachments: [{ fileName: "a.txt", contentType: "text/plain", content: Buffer.from("WAIT-ONCE\n") }] }),
    )
    await h.sync.run()
    expect(await h.messageOf(id)).toMatchObject({ rawStatus: "clean", rawSha256: null })
    expect((await h.partsOf(id))[0]?.status).toBe("waiting")
    state.down = false
    await h.retry.run()
    expect((await h.partsOf(id))[0]?.status).toBe("clean")
    expect((await h.messageOf(id)).rawSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it("keeps the raw MIME once it scans clean, when the parts were decided first", async () => {
    const { state, scanner } = flaky((bytes) => Buffer.from(bytes).includes("\r\nMIME-Version: 1.0\r\n"))
    intake = await startIntake(clamd, {}, { scanner })
    const h = intake
    const id = h.graph.add(
      mime({ attachments: [{ fileName: "b.txt", contentType: "text/plain", content: Buffer.from("fine\n") }] }),
    )
    await h.sync.run()
    expect(await h.messageOf(id)).toMatchObject({ rawStatus: "waiting", rawSha256: null })
    expect((await h.partsOf(id))[0]?.status).toBe("clean")
    state.down = false
    await h.retry.run()
    expect(await h.messageOf(id)).toMatchObject({
      rawStatus: "clean",
      rawSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
  })

  it("gives every waiting message its turn: 50 that keep failing do not block the 51st", async () => {
    const h = await start()
    await h.settings.update({ "scanner.address": await refusedAddress() }, SYSTEM)
    const failing = Array.from({ length: MAX_RETRIES_PER_RUN }, (_, i) =>
      h.graph.add(mime({ subject: `failing ${i}` }), { receivedAt: new Date(Date.UTC(2026, 10, 1, 0, i)) }),
    )
    const last = h.graph.add(mime({ subject: "the 51st" }), { receivedAt: new Date(Date.UTC(2026, 10, 2)) })
    await h.sync.run()
    for (const id of failing) h.graph.fail(id)
    await h.settings.update({ "scanner.address": clamd.address }, SYSTEM)
    expect(await h.retry.run()).toMatchObject({ messages: MAX_RETRIES_PER_RUN, stillWaiting: MAX_RETRIES_PER_RUN })
    expect((await h.messageOf(last)).subject).toBeNull()
    expect(await h.retry.run()).toMatchObject({
      messages: MAX_RETRIES_PER_RUN,
      decided: 1,
      stillWaiting: MAX_RETRIES_PER_RUN - 1,
    })
    expect((await h.messageOf(last)).subject).toBe("the 51st")
  }, 120_000)
})

describe("stage one: Hebrew, encodings, and parts", () => {
  it("stores Hebrew from UTF-8 and Windows-1255, quoted-printable and base64, encoded words, and file names", async () => {
    const h = await start()
    const mixed = `${SHALOM} Dana, order 1234 ${INVOICE}`
    const ids = {
      utf8Qp: h.graph.add(mime({ text: { content: SHALOM_OLAM, encoding: "quoted-printable" } })),
      utf8B64: h.graph.add(mime({ text: { content: SHALOM_OLAM, encoding: "base64" } })),
      cp1255Qp: h.graph.add(
        mime({ text: { content: SHALOM_OLAM, charset: "windows-1255", encoding: "quoted-printable" } }),
      ),
      cp1255Bit: h.graph.add(mime({ text: { content: SHALOM_OLAM, charset: "windows-1255", encoding: "8bit" } })),
      subject: h.graph.add(
        mime({
          subject: encodedWord(`${SHALOM} order`),
          text: { content: mixed },
          html: { content: `<p dir="rtl">${mixed}</p>` },
          attachments: [
            { fileName: `${INVOICE}.pdf`, contentType: "application/pdf", content: Buffer.from("%PDF-1.4\n%%EOF\n") },
          ],
        }),
      ),
      plainOnly: h.graph.add(mime({ text: { content: `${SHALOM}\nline two` } })),
    }
    await h.sync.run()
    for (const key of ["utf8Qp", "utf8B64", "cp1255Qp", "cp1255Bit"] as const)
      expect((await h.messageOf(ids[key])).textBody?.trim(), key).toBe(SHALOM_OLAM)
    expect(await h.messageOf(ids.subject)).toMatchObject({
      subject: `${SHALOM} order`,
      htmlBody: `<p dir="rtl">${mixed}</p>`,
    })
    expect((await h.messageOf(ids.subject)).textBody?.trim()).toBe(mixed)
    const [pdf] = await h.partsOf(ids.subject)
    expect(pdf).toMatchObject({ fileName: `${INVOICE}.pdf`, kind: "attachment", status: "clean" })
    expect(pdf?.storedSha256).toBe(pdf?.sha256)
    expect(await h.messageOf(ids.plainOnly)).toMatchObject({ textBody: `${SHALOM}\nline two`, htmlBody: null })
    expect((await h.messageOf(ids.subject)).rawSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it("keeps a message with an infected inline image and attachment, blocks both, and stores no copy of the bytes", async () => {
    const h = await start()
    const bad = eicar()
    const encoded = bad.toString("base64")
    const html = `<p>See <img src="cid:logo"> and <img src="data:image/png;base64,${encoded}"></p><a href="data:text/plain;base64,${encoded}">x</a>`
    const attachments = [
      { fileName: "logo.png", contentType: "image/png", content: bad, inline: true, contentId: "logo" },
      { fileName: "readme.txt", contentType: "text/plain", content: bad },
    ]
    const withText = h.graph.add(
      mime({ text: { content: "See the attached file." }, html: { content: html }, attachments }),
    )
    const withoutText = h.graph.add(mime({ html: { content: html }, attachments }))
    await h.sync.run()
    for (const id of [withText, withoutText]) {
      const stored = await h.messageOf(id)
      expect(stored).toMatchObject({ content: "parsed", rawSha256: null })
      expect(stored.htmlBody).toContain('src="cid:logo"')
      expect(stored.htmlBody).not.toContain("data:")
      expect((await h.partsOf(id)).map((part) => [part.kind, part.status, part.storedSha256])).toEqual([
        ["inline", "infected", null],
        ["attachment", "infected", null],
      ])
    }
    expect((await h.messageOf(withoutText)).textBody).toMatch(/^See\s+and\s+x$/)
    const everything = await everythingStored(h)
    expect(everything).not.toContain("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")
    expect(everything).not.toContain(encoded)
    expect(
      await h.database.db
        .select()
        .from(storedFile)
        .where(eq(storedFile.sha256, sha256Of(bad))),
    ).toEqual([])
    for (const file of await filesUnder(h.dir)) {
      expect(file.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")).toBe(false)
      expect(file.includes(encoded)).toBe(false)
    }
    const audits = await h.database.db.select().from(auditLog).where(eq(auditLog.action, "file.blocked"))
    expect(audits).toHaveLength(4)
    expect(audits.map((row) => (row.details as { fileName: string }).fileName).sort()).toEqual([
      "logo.png",
      "logo.png",
      "readme.txt",
      "readme.txt",
    ])
  })

  it("leaves files waiting while the scanner is down, scans them again, and makes them unavailable once Graph says 404", async () => {
    const h = await start()
    await h.settings.update({ "scanner.address": await refusedAddress() }, SYSTEM)
    const attachment = { fileName: "notes.txt", contentType: "text/plain", content: Buffer.from("notes\n") }
    const later = h.graph.add(mime({ attachments: [attachment] }))
    const gone = h.graph.add(mime({ attachments: [{ ...attachment, content: Buffer.from("other\n") }] }))
    await h.sync.run()
    expect((await h.partsOf(later))[0]).toMatchObject({ status: "waiting", storedSha256: null })
    expect(await h.messageOf(later)).toMatchObject({ rawStatus: "waiting", rawSha256: null })
    expect(await h.retry.run()).toMatchObject({ messages: 2, stillWaiting: 2 })
    await h.settings.update({ "scanner.address": clamd.address }, SYSTEM)
    h.graph.vanish(gone)
    expect(await h.retry.run()).toMatchObject({ messages: 2, decided: 1, unavailable: 1 })
    const [part] = await h.partsOf(later)
    expect(part).toMatchObject({ status: "clean", storedSha256: part?.sha256 })
    expect(await h.messageOf(later)).toMatchObject({
      rawStatus: "clean",
      rawSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect((await h.partsOf(gone))[0]).toMatchObject({ status: "unavailable", unavailableReason: "graph_404" })
    expect(await h.retry.run()).toMatchObject({ messages: 0 })
  })
})

describe("text fields scanned like files", () => {
  it("keeps a message whose text, header, or HTML carries EICAR, stores no copy of it, and writes one audit row each", async () => {
    const h = await start()
    const bad = eicar().toString("latin1")
    const cases = {
      text: h.graph.add(mime({ text: { content: `Hello,\n${bad}\nDana` } })),
      subject: h.graph.add(mime({ subject: bad })),
      header: h.graph.add(mime({ headers: [["X-Anything", bad]] })),
      title: h.graph.add(mime({ html: { content: `<p title="${bad}">hello</p>` } })),
      node: h.graph.add(mime({ text: { content: "plain" }, html: { content: `<p>${bad}</p>` } })),
    }
    const valid = h.graph.add(mime({ subject: "after the blocked fields", text: { content: "fine" } }))
    expect(await h.sync.run()).toMatchObject({ status: "done", stored: 6 })
    const expected = { text: "text", subject: "headers", header: "headers", title: "html", node: "html" } as const
    for (const [name, id] of Object.entries(cases)) {
      const stored = await h.messageOf(id)
      const field = expected[name as keyof typeof expected]
      expect(stored.content, name).toBe("parsed")
      expect(stored.reviewFlags, name).toContain("blocked_content")
      expect((stored.fieldScans as Record<string, { status: string; signature: string }>)[field], name).toEqual({
        status: "infected",
        signature: "Eicar-Test-Signature",
        blockedBy: null,
      })
      expect(stored.rawSha256, name).toBeNull()
    }
    expect((await h.messageOf(cases.text)).textBody).toBeNull()
    expect(await h.messageOf(cases.subject)).toMatchObject({ subject: null })
    expect((await h.messageOf(cases.title)).htmlBody).toBeNull()
    expect((await h.messageOf(cases.title)).textBody).toBe("hello")
    expect(await h.messageOf(cases.node)).toMatchObject({ htmlBody: null, textBody: "plain" })
    expect(await h.messageOf(valid)).toMatchObject({ subject: "after the blocked fields", reviewFlags: [] })
    const audits = await h.database.db.select().from(auditLog).where(eq(auditLog.action, "message.content_blocked"))
    expect(audits).toHaveLength(5)
    await h.organization("Example Support", [{ value: "support@example.com", isDefault: true }])
    await h.processor.run()
    const everything = await everythingStored(h)
    expect(everything).not.toContain("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")
    for (const file of await filesUnder(h.dir)) expect(file.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")).toBe(false)
  })

  it("waits to store and process text fields while the scanner is down, then stores them", async () => {
    const h = await start()
    await h.organization("Example Support", [{ value: "support@example.com", isDefault: true }])
    await h.settings.update({ "scanner.address": await refusedAddress() }, SYSTEM)
    const id = h.graph.add(mime({ subject: "later", text: { content: "body later" } }))
    await h.sync.run()
    expect(await h.messageOf(id)).toMatchObject({ subject: null, textBody: null })
    expect((await h.messageOf(id)).fieldScans).toMatchObject({
      text: { status: "waiting" },
      headers: { status: "waiting" },
    })
    expect(await h.processor.run()).toEqual({ processed: 0, failed: 0 })
    await h.settings.update({ "scanner.address": clamd.address }, SYSTEM)
    expect(await h.retry.run()).toMatchObject({ decided: 1 })
    expect(await h.messageOf(id)).toMatchObject({ subject: "later", textBody: "body later" })
    expect((await h.messageOf(id)).rawSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(await h.processor.run()).toEqual({ processed: 1, failed: 0 })
  })
})

describe("a file blocked after it waited together with the header block", () => {
  it("is blocked by its own name, and the audit row names it", async () => {
    const h = await start()
    await h.settings.update({ "scanner.address": await refusedAddress() }, SYSTEM)
    const attachments = [
      { fileName: "readme.txt", contentType: "text/plain", content: eicar() },
      { fileName: "macro.xyz", contentType: "text/plain", content: Buffer.from("plain\n") },
    ]
    const id = h.graph.add(mime({ attachments }))
    await h.sync.run()
    expect((await h.partsOf(id)).map((part) => [part.status, part.fileName])).toEqual([
      ["waiting", null],
      ["waiting", null],
    ])
    const blocked = await h.settings.get("files.blockedTypes")
    await h.settings.update({ "files.blockedTypes": [...blocked, "xyz"] }, SYSTEM)
    expect(await h.retry.run()).toMatchObject({ stillWaiting: 1 })
    expect((await h.partsOf(id)).map((part) => part.status)).toEqual(["waiting", "waiting"])
    await h.settings.update({ "scanner.address": clamd.address }, SYSTEM)
    expect(await h.retry.run()).toMatchObject({ decided: 1 })
    expect((await h.partsOf(id)).map((part) => [part.status, part.fileName])).toEqual([
      ["infected", "readme.txt"],
      ["blocked_type", "macro.xyz"],
    ])
    const audits = await h.database.db.select().from(auditLog).where(eq(auditLog.action, "file.blocked"))
    expect(audits.map((row) => (row.details as { fileName: string | null }).fileName).sort()).toEqual([
      "macro.xyz",
      "readme.txt",
    ])
  })
})

describe("records retried", () => {
  it("scans a record's Graph metadata again once the scanner is back", async () => {
    const h = await start()
    await h.settings.update({ "scanner.address": await refusedAddress() }, SYSTEM)
    const unparsable = h.graph.add(Buffer.from(`Subject: broken\r\nX-Long: ${"a".repeat(1_100_000)}\r\n\r\nbody\r\n`))
    await h.sync.run()
    expect(await h.messageOf(unparsable)).toMatchObject({ content: "unparsed", subject: null })
    expect(((await h.messageOf(unparsable)).fieldScans as Record<string, { status: string }>).headers?.status).toBe(
      "waiting",
    )
    await h.settings.update({ "scanner.address": clamd.address }, SYSTEM)
    expect(await h.retry.run()).toMatchObject({ messages: 1, decided: 1 })
    expect(await h.messageOf(unparsable)).toMatchObject({ subject: "broken" })
    expect(((await h.messageOf(unparsable)).fieldScans as Record<string, { status: string }>).headers?.status).toBe(
      "clean",
    )
    expect(await h.retry.run()).toMatchObject({ messages: 0 })
  })
})

describe("the intake source", () => {
  it("discards what a held $value fetched when the mailbox changes meanwhile, and stops the round", async () => {
    const h = await start()
    const id = h.graph.add(mime())
    const hold = h.graph.hold(id)
    const round = h.sync.run()
    await hold.reached
    const other = "other-intake@example.com"
    h.graph.allow(other)
    await h.settings.update({ "graph.mailbox": other }, SYSTEM)
    hold.release()
    expect(await round).toMatchObject({ status: "source_changed", stored: 0 })
    expect(await count(h)).toBe(0)
    expect(await cursorOf(h)).toBeUndefined()
    const sources = await h.database.db.select().from(intakeSource)
    expect(sources.map((source) => [source.mailbox, source.current]).sort()).toEqual([
      [h.graph.mailbox, false],
      [other, true],
    ])
  })

  it("makes a mailbox change wait for a store that holds the source", async () => {
    const h = await start()
    const [source] = await h.database.db.select().from(intakeSource).where(eq(intakeSource.current, true))
    let changed = false
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked!: () => void
    const holding = new Promise<void>((resolve) => {
      locked = resolve
    })
    const store = h.database.db.transaction(async (tx) => {
      await tx.execute(sql`select current from intake_source where id = ${source?.id} for share`)
      locked()
      await held
    })
    await holding
    const change = h.settings.update({ "graph.mailbox": "third@example.com" }, SYSTEM).then(() => {
      changed = true
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(changed).toBe(false)
    release()
    await store
    await change
    expect(changed).toBe(true)
  })

  it("never undoes a mailbox an admin saves while a starting worker reconciles the source", async () => {
    const h = await start()
    await h.sync.run()
    const next = "saved-meanwhile@example.com"
    let readMailbox: () => void = () => {}
    const mailboxRead = new Promise<void>((resolve) => {
      readMailbox = resolve
    })
    let resume: () => void = () => {}
    const resumed = new Promise<void>((resolve) => {
      resume = resolve
    })
    const starting = {
      async get(key: "graph.tenantId" | "graph.mailbox") {
        const value = await h.settings.get(key)
        if (key === "graph.mailbox") {
          readMailbox()
          await resumed
        }
        return value
      },
    } as unknown as Settings
    const reconciling = reconcileIntakeSource(h.database.db, starting)
    await mailboxRead
    const saving = h.settings.update({ "graph.mailbox": next }, SYSTEM)
    await new Promise((resolve) => setTimeout(resolve, 500))
    resume()
    await reconciling
    await saving
    const [current] = await h.database.db.select().from(intakeSource).where(eq(intakeSource.current, true))
    expect(current?.mailbox).toBe(next)
  })

  it("makes the environment's mailbox current at restart, keeping the old source and its cursors", async () => {
    const h = await start()
    h.graph.add(mime({ subject: "old mailbox" }))
    await h.sync.run()
    const [old] = await h.database.db.select().from(intakeSource).where(eq(intakeSource.current, true))
    const next = "next-intake@example.com"
    h.graph.allow(next)
    const newId = h.graph.add(mime({ subject: "new mailbox" }), { mailbox: next })
    const restarted = new Settings(h.database.db, createSettingsCipher([{ version: 1, value: h.cipherKey }]), {
      "graph.mailbox": next,
    })
    const current = await reconcileIntakeSource(h.database.db, restarted)
    const sources = await h.database.db.select().from(intakeSource)
    expect(sources.find((source) => source.current)?.id).toBe(current?.id)
    expect(sources.find((source) => source.id === old?.id)?.current).toBe(false)
    expect(sources.find((source) => source.current)?.mailbox).toBe(next)
    expect(
      (
        await h.database.db
          .select()
          .from(intakeCursor)
          .where(eq(intakeCursor.sourceId, old?.id ?? ""))
      ).length,
    ).toBe(2)
    const sync = new IntakeSync({ db: h.database.db, settings: restarted, files: h.files, graph: h.gateway })
    expect(await sync.run()).toMatchObject({ status: "done", stored: 1 })
    expect((await h.messageOf(newId)).sourceId).toBe(current?.id)
    expect(await h.sync.run()).toMatchObject({ status: "no_source" })
  })

  it("makes a waiting file of an old mailbox unavailable when Graph refuses that mailbox", async () => {
    const h = await start()
    await h.settings.update({ "scanner.address": await refusedAddress() }, SYSTEM)
    const id = h.graph.add(
      mime({ attachments: [{ fileName: "a.txt", contentType: "text/plain", content: Buffer.from("a\n") }] }),
    )
    await h.sync.run()
    const other = "moved-intake@example.com"
    h.graph.allow(other)
    await h.settings.update({ "graph.mailbox": other, "scanner.address": clamd.address }, SYSTEM)
    h.graph.deny(h.graph.mailbox)
    expect(await h.retry.run()).toMatchObject({ unavailable: 1 })
    expect((await h.partsOf(id))[0]).toMatchObject({ status: "unavailable", unavailableReason: "graph_403" })
    expect((await h.messageOf(id)).rawStatus).toBe("unavailable")
  })
})

describe("the Graph connection test", () => {
  it("reads only the Inbox folder's metadata and reports Entra's and Graph's refusals by their codes", async () => {
    const h = await start()
    h.graph.add(mime())
    const before = h.graph.requests.length
    expect(await graphTest(h.settings, h.gateway)).toMatchObject({
      ok: true,
      problem: null,
      mailbox: h.graph.mailbox,
    })
    const graphRequests = h.graph.requests.slice(before).filter((line) => line.includes("/v1.0/"))
    expect(graphRequests).toHaveLength(1)
    expect(graphRequests[0]).toMatch(/^GET \/v1\.0\/users\/[^/]+\/mailFolders\/inbox\?/)
    expect(await count(h)).toBe(0)
    expect(await cursorOf(h)).toBeUndefined()

    await h.settings.update({ "graph.mailbox": "someone-else@example.com" }, SYSTEM)
    expect(await graphTest(h.settings, h.gateway)).toMatchObject({
      ok: false,
      problem: "access_denied",
      code: "ErrorAccessDenied",
      status: 403,
    })
    await h.settings.update(
      { "graph.mailbox": h.graph.mailbox, "graph.clientSecret": `${h.graph.clientSecret}x` },
      SYSTEM,
    )
    expect(await graphTest(h.settings, new GraphGateway(h.graph.endpoints))).toMatchObject({
      ok: false,
      problem: "credential",
      code: "AADSTS7000215",
    })
    const empty = new Settings(h.database.db, createSettingsCipher([{ version: 1, value: h.cipherKey }]), {
      "graph.tenantId": "",
    })
    expect(await graphTest(empty, h.gateway)).toMatchObject({ ok: false, problem: "not_configured" })
  })
})
