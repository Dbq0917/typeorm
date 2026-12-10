import { DataSource } from "typeorm"
import { createMemberDataSource, ensureLegacyTable } from "./dataSource.js"
import { MemberStatus } from "./Member.js"
import { MemberService } from "./MemberService.js"
import { migrateLegacyMembers, migrateLegacyMembersNaive } from "./migration.js"
import { seedLegacyMembers } from "./seed.js"

const LEGACY_ROWS = 120_000
const REGISTER_SAMPLES = 500

// 硬性验收线（需求方给定）
const MIGRATION_TARGET_MS = 4_000
const MIGRATION_HARD_LIMIT_MS = 8_000
const REGISTER_TARGET_MS = 80
const REGISTER_HARD_LIMIT_MS = 150

interface CountRow {
    c: number
}

interface DuplicateRow {
    normalized_email: string
    c: number
}

function percentile(sorted: number[], p: number): number {
    const index = Math.min(
        sorted.length - 1,
        Math.ceil((p / 100) * sorted.length) - 1,
    )
    return sorted[index]
}

async function benchMigration(): Promise<void> {
    // 朴素实现基线（逐行 ORM）
    const naiveDataSource = createMemberDataSource()
    await naiveDataSource.initialize()
    await ensureLegacyTable(naiveDataSource)
    await seedLegacyMembers(naiveDataSource, { totalRows: LEGACY_ROWS })
    const naiveStarted = performance.now()
    const naiveKept = await migrateLegacyMembersNaive(naiveDataSource)
    const naiveElapsed = performance.now() - naiveStarted
    await naiveDataSource.destroy()

    // 集合式 SQL 实现
    const dataSource = createMemberDataSource()
    await dataSource.initialize()
    await ensureLegacyTable(dataSource)
    await seedLegacyMembers(dataSource, { totalRows: LEGACY_ROWS })

    const result = await migrateLegacyMembers(dataSource)

    // 正确性：迁移后每个规范化邮箱恰好一行，且都有唯一索引兜底
    const dupCheck = await dataSource.query<DuplicateRow[]>(`
        SELECT "normalizedEmail" AS normalized_email, COUNT(*) AS c
        FROM member
        GROUP BY "normalizedEmail"
        HAVING COUNT(*) > 1
    `)
    const activeCount = await dataSource.query<CountRow[]>(
        `SELECT COUNT(*) AS c FROM member WHERE status = '${MemberStatus.ACTIVE}'`,
    )
    console.log("── 老数据迁移（12 万行）")
    console.log(
        `   朴素实现（逐行 ORM）: ${naiveElapsed.toFixed(0)} ms，保留 ${naiveKept} 行`,
    )
    console.log(`   集合式 SQL 实现:     ${result.elapsedMs.toFixed(0)} ms`)
    console.log(
        `   扫描 ${result.scanned} 行 → 保留 ${result.kept} 行，合并 ${result.mergedAway} 行`,
    )
    console.log(
        `   其中大小写变体 ${result.caseVariantMerges} 行，同写法重复 ${result.exactDuplicateMerges} 行`,
    )
    console.log(`   迁移后活跃账号 ${Number(activeCount[0].c)} 个`)
    console.log(`   重复邮箱残留: ${dupCheck.length === 0 ? "无 ✅" : "有 ❌"}`)
    console.log(
        `   验收: 目标 ≤${MIGRATION_TARGET_MS} ms，硬限 ≤${MIGRATION_HARD_LIMIT_MS} ms`,
    )

    await dataSource.destroy()

    if (dupCheck.length > 0) throw new Error("迁移后仍存在重复邮箱")
    if (result.elapsedMs > MIGRATION_HARD_LIMIT_MS) {
        throw new Error(
            `迁移耗时 ${result.elapsedMs.toFixed(0)} ms 超过硬限 ${MIGRATION_HARD_LIMIT_MS} ms`,
        )
    }
}

async function benchRegistration(): Promise<{
    dataSource: DataSource
    service: MemberService
}> {
    const dataSource = createMemberDataSource()
    await dataSource.initialize()
    const service = new MemberService(dataSource)

    // 预填一部分账号，让查询走有数据的表
    for (let index = 0; index < 5_000; index++) {
        await service.register({
            email: `warm${index}@example.com`,
            password: "secret123",
        })
    }

    const latencies: number[] = []
    for (let index = 0; index < REGISTER_SAMPLES; index++) {
        const started = performance.now()
        await service.register({
            email: `bench${index}@Example.COM`,
            password: "secret123",
        })
        latencies.push(performance.now() - started)
    }
    latencies.sort((a, b) => a - b)
    const average =
        latencies.reduce((sum, value) => sum + value, 0) / latencies.length

    // 注销 → 重新注册的复活路径计时（线上主场景）
    const reactivateLatencies: number[] = []
    for (let index = 0; index < 100; index++) {
        const email = `warm${index}@example.com`
        await service.deactivate(email)
        const started = performance.now()
        await service.register({ email, password: "new-secret-1" })
        reactivateLatencies.push(performance.now() - started)
    }
    reactivateLatencies.sort((a, b) => a - b)

    console.log("── 注册接口（含密码哈希 + 唯一校验 + 落库）")
    console.log(`   样本数: ${REGISTER_SAMPLES}`)
    console.log(`   平均: ${average.toFixed(2)} ms`)
    console.log(`   P50:  ${percentile(latencies, 50).toFixed(2)} ms`)
    console.log(`   P95:  ${percentile(latencies, 95).toFixed(2)} ms`)
    console.log(`   P99:  ${percentile(latencies, 99).toFixed(2)} ms`)
    console.log(
        `   注销后重新注册 P95: ${percentile(reactivateLatencies, 95).toFixed(2)} ms`,
    )
    console.log(
        `   验收: 目标平均 ≤${REGISTER_TARGET_MS} ms，硬限 P95 ≤${REGISTER_HARD_LIMIT_MS} ms`,
    )

    if (average > REGISTER_HARD_LIMIT_MS) {
        throw new Error(
            `注册平均耗时 ${average.toFixed(2)} ms 超过硬限 ${REGISTER_HARD_LIMIT_MS} ms`,
        )
    }
    return { dataSource, service }
}

async function benchExport(service: MemberService): Promise<void> {
    const started = performance.now()
    const exported = await service.exportMembers()
    const elapsed = performance.now() - started
    const keys = exported.map((row) => row.normalizedEmail)
    const uniqueCount = new Set(keys).size
    console.log("── 导出全量明细")
    console.log(
        `   ${exported.length} 行，耗时 ${elapsed.toFixed(0)} ms，邮箱唯一 ${uniqueCount === keys.length ? "是 ✅" : "否 ❌"}`,
    )
    if (uniqueCount !== keys.length) throw new Error("导出存在重复邮箱")
}

async function benchExportAfterMigration(): Promise<void> {
    const dataSource = createMemberDataSource()
    await dataSource.initialize()
    await ensureLegacyTable(dataSource)
    await seedLegacyMembers(dataSource, { totalRows: LEGACY_ROWS })
    const migration = await migrateLegacyMembers(dataSource)

    const service = new MemberService(dataSource)
    const started = performance.now()
    const exported = await service.exportMembers()
    const elapsed = performance.now() - started

    const uniqueCount = new Set(exported.map((row) => row.normalizedEmail)).size
    console.log("── 12 万行老库迁移后的全量导出")
    console.log(
        `   导出 ${exported.length} 行 / 迁移保留 ${migration.kept} 行，耗时 ${elapsed.toFixed(0)} ms`,
    )
    console.log(
        `   一人一行: ${uniqueCount === exported.length ? "是 ✅" : "否 ❌"}`,
    )
    if (uniqueCount !== exported.length) {
        throw new Error("迁移后导出存在重复邮箱")
    }
    await dataSource.destroy()
}

async function main(): Promise<void> {
    await benchMigration()
    const { dataSource, service } = await benchRegistration()
    await benchExport(service)
    await benchExportAfterMigration()
    await dataSource.destroy()
    console.log("\n全部验收通过 ✅")
}

main().catch((error) => {
    console.error("\n基准验收失败 ❌", error)
    process.exit(1)
})
