import { randomBytes } from "node:crypto"
import { DataSource } from "typeorm"

export interface SeedOptions {
    /** 生成的老表总行数，默认 12 万 */
    totalRows?: number
}

/**
 * 造老数据，覆盖三类线上问题：
 * 1. 同一邮箱一行活跃、一行注销（注销后被占、列表搜不到、导出两行）
 * 2. 大小写变体各建一个号（A@X.COM / a@x.com 都能登录）
 * 3. 同写法完全重复行
 *
 * 用一条多值 INSERT 批量写入，造数本身不纳入迁移计时。
 */
export async function seedLegacyMembers(
    dataSource: DataSource,
    options: SeedOptions = {},
): Promise<{ uniqueEmails: number; rows: number }> {
    const totalRows = options.totalRows ?? 120_000
    const rows: Array<[string, string, string, string, string]> = []
    const uniqueEmails = new Set<string>()

    const pushRow = (
        spelling: string,
        status: "active" | "deactivated",
        ageMinutes: number,
    ) => {
        const hash = `hash:${randomBytes(8).toString("hex")}`
        const updated = new Date(Date.now() - ageMinutes * 60_000)
            .toISOString()
            .replace("T", " ")
            .slice(0, 19)
        rows.push([spelling, hash, status, updated, updated])
        uniqueEmails.add(spelling.trim().toLowerCase())
    }

    let sequence = 0
    const baseEmail = () => `user${sequence++}@example.com`

    // 前 60%：干净的唯一账号，邮箱大小写随机。
    const cleanCount = Math.floor(totalRows * 0.6)
    for (let index = 0; index < cleanCount; index++) {
        const email = baseEmail()
        pushRow(index % 2 === 0 ? email.toUpperCase() : email, "active", index)
    }

    // 接下来 30%：每个邮箱两行——一活跃一注销（线上反馈的主场景）。
    const activeDeactivatedPairs = Math.floor(totalRows * 0.15)
    for (let index = 0; index < activeDeactivatedPairs; index++) {
        const email = baseEmail()
        pushRow(email, "active", index * 2)
        pushRow(email, "deactivated", index * 2 + 1)
    }

    // 接下来 8%：大小写变体双号，两行都活跃（A@X.COM / a@x.com）。
    const caseVariantPairs = Math.floor(totalRows * 0.04)
    for (let index = 0; index < caseVariantPairs; index++) {
        const email = baseEmail()
        pushRow(email.toUpperCase(), "active", index * 2)
        pushRow(email, "active", index * 2 + 1)
    }

    // 剩余：同写法完全重复（同为活跃），凑满 totalRows。
    while (rows.length < totalRows) {
        const email = baseEmail()
        pushRow(email, "active", rows.length)
        pushRow(email, "active", rows.length)
        if (rows.length > totalRows) rows.length = totalRows
    }

    const chunkSize = 2_000
    for (let start = 0; start < rows.length; start += chunkSize) {
        const chunk = rows.slice(start, start + chunkSize)
        const placeholders = chunk.map(() => "(?, ?, ?, ?, ?)").join(",")
        const flat = chunk.flat()
        await dataSource.query(
            `INSERT INTO legacy_member
                (email, password_hash, status, created_at, updated_at)
             VALUES ${placeholders}`,
            flat,
        )
    }

    return { uniqueEmails: uniqueEmails.size, rows: rows.length }
}
