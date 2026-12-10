import { DataSource } from "typeorm"
import { Member, MemberStatus } from "./Member.js"

// TypeORM 默认命名策略下的实际列名（实体属性名即列名）。
const COL = {
    normalizedEmail: `"normalizedEmail"`,
    displayEmail: `"displayEmail"`,
    passwordHash: `"passwordHash"`,
    status: `"status"`,
    createdAt: `"createdAt"`,
    updatedAt: `"updatedAt"`,
} as const

interface CountRow {
    c: number
}

interface IndexRow {
    name: string
}

/** 老系统会员表（迁移前的结构，无唯一约束、邮箱大小写混乱、含重复行）。 */
export const LEGACY_DDL = `
    CREATE TABLE legacy_member (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
`

export interface MigrationResult {
    /** 老表读到的总行数 */
    scanned: number
    /** 迁移后 member 表行数（每个规范化邮箱一行） */
    kept: number
    /** 被合并掉的重复行数 */
    mergedAway: number
    /** 其中大小写变体造成的重复数（A@X.COM 与 a@x.com 等） */
    caseVariantMerges: number
    /** 其中同写法重复（含活/注销并存）数 */
    exactDuplicateMerges: number
    /** 迁移总耗时（毫秒） */
    elapsedMs: number
}

/**
 * 一次性把老数据折成统一写法并去重。
 *
 * 去重保留规则（确定性，不依赖人判断）：
 * 1. 同一规范化邮箱下，优先保留活跃行（注销行复活语义，保证有一个能登录的账号）
 * 2. 同为活跃/同为注销时，保留 updated_at 最新的一行
 * 3. 再相同则保留 id 最大的一行
 * 其余行合并丢弃；member.normalizedEmail 上的唯一索引保证结果一人一行。
 *
 * 性能：全程三条集合式 SQL 完成（窗口函数一次性排名），不逐行 ORM 往返，
 * 12 万行目标 4 秒内、硬上限 8 秒。
 */
export async function migrateLegacyMembers(
    dataSource: DataSource,
): Promise<MigrationResult> {
    const started = performance.now()

    const scannedRows = await dataSource.query<CountRow[]>(
        `SELECT COUNT(*) AS c FROM legacy_member`,
    )
    const totalRows = Number(scannedRows[0].c)

    await dataSource.transaction(async (manager) => {
        // 0. 灌数前先摘掉唯一索引（旧数据本来就有重复），去重完成后再重建。
        const indexes = await manager.query<IndexRow[]>(
            `SELECT name FROM sqlite_master
             WHERE type = 'index' AND tbl_name = 'member' AND sql IS NOT NULL`,
        )
        for (const index of indexes) {
            await manager.query(`DROP INDEX "${index.name}"`)
        }

        // 1. 全量规范化写入：lower(trim(email)) 直接在 SQL 内完成，避免逐行 JS 处理。
        await manager.query(`
            INSERT INTO member (
                ${COL.normalizedEmail}, ${COL.displayEmail}, ${COL.passwordHash},
                ${COL.status}, ${COL.createdAt}, ${COL.updatedAt}
            )
            SELECT
                lower(trim(email)),
                trim(email),
                password_hash,
                CASE status WHEN 'deactivated' THEN 'deactivated' ELSE 'active' END,
                created_at,
                updated_at
            FROM legacy_member
        `)

        // 2. 集合式排名 + 删除非保留行：一次窗口扫描定出去重结果。
        await manager.query(`
            DELETE FROM member
            WHERE id IN (
                SELECT id FROM (
                    SELECT
                        id,
                        row_number() OVER (
                            PARTITION BY ${COL.normalizedEmail}
                            ORDER BY
                                CASE ${COL.status}
                                    WHEN '${MemberStatus.ACTIVE}' THEN 0
                                    ELSE 1
                                END,
                                ${COL.updatedAt} DESC,
                                id DESC
                        ) AS rn
                    FROM member
                ) ranked
                WHERE ranked.rn > 1
            )
        `)

        // 3. 去重干净后重建唯一索引：此后数据库层面保证一人一行。
        await manager.query(
            `CREATE UNIQUE INDEX "IDX_member_normalized_email"
             ON member (${COL.normalizedEmail})`,
        )
    })

    const keptRows = await dataSource.query<CountRow[]>(
        `SELECT COUNT(*) AS c FROM member`,
    )

    // 同写法重复行数（含活/注销并存的两行情况）：按规范化邮箱+原始写法分组，
    // 每组只保留 1 行，其余都算同写法重复。
    const exactRows = await dataSource.query<CountRow[]>(`
        SELECT COALESCE(SUM(c - 1), 0) AS c FROM (
            SELECT COUNT(*) AS c
            FROM legacy_member
            GROUP BY lower(trim(email)), trim(email)
            HAVING COUNT(*) > 1
        )
    `)

    const kept = Number(keptRows[0].c)
    const exactDuplicateMerges = Number(exactRows[0].c)
    // 其余被合并的行都是大小写变体造成的。
    const caseVariantMerges = Math.max(
        0,
        totalRows - kept - exactDuplicateMerges,
    )

    return {
        scanned: totalRows,
        kept,
        mergedAway: totalRows - kept,
        caseVariantMerges,
        exactDuplicateMerges,
        elapsedMs: performance.now() - started,
    }
}

/**
 * 对照基线：逐行读取 + ORM 保存的朴素迁移，
 * 仅用于基准测试演示优化前后的差距，生产迁移不要使用。
 */
export async function migrateLegacyMembersNaive(
    dataSource: DataSource,
): Promise<number> {
    const rows: Array<{
        id: number
        email: string
        password_hash: string
        status: string
        updated_at: string
    }> = await dataSource.query(`SELECT * FROM legacy_member ORDER BY id`)

    const repo = dataSource.getRepository(Member)
    const winners = new Map<string, Member>()
    const winnerUpdatedAt = new Map<string, string>()
    for (const row of rows) {
        const normalized = row.email.trim().toLowerCase()
        const candidate = repo.create({
            normalizedEmail: normalized,
            displayEmail: row.email.trim(),
            passwordHash: row.password_hash,
            status:
                row.status === "deactivated"
                    ? MemberStatus.DEACTIVATED
                    : MemberStatus.ACTIVE,
        })
        const current = winners.get(normalized)
        const currentUpdatedAt = winnerUpdatedAt.get(normalized)
        // 与集合式实现一致：活跃优先 → updated_at 新者优先 → id 大者优先（ORDER BY id 保证）。
        const shouldReplace =
            !current ||
            (current.status !== MemberStatus.ACTIVE &&
                candidate.status === MemberStatus.ACTIVE) ||
            (current.status === candidate.status &&
                row.updated_at > (currentUpdatedAt ?? ""))
        if (shouldReplace) {
            winners.set(normalized, candidate)
            winnerUpdatedAt.set(normalized, row.updated_at)
        }
    }
    await repo.save([...winners.values()])
    return winners.size
}
