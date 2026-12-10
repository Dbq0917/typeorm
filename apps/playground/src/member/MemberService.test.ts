import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { DataSource } from "typeorm"
import { createMemberDataSource, ensureLegacyTable } from "./dataSource.js"
import { MemberStatus } from "./Member.js"
import { MemberError, MemberService } from "./MemberService.js"
import { migrateLegacyMembers } from "./migration.js"
import { normalizeEmail } from "./email.js"

describe("会员注册链路", () => {
    let dataSource: DataSource
    let service: MemberService

    before(async () => {
        dataSource = createMemberDataSource()
        await dataSource.initialize()
        service = new MemberService(dataSource)
    })

    after(async () => {
        await dataSource.destroy()
    })

    it("邮箱规范化：大小写与首尾空白统一", () => {
        assert.equal(normalizeEmail("  A@X.COM "), "a@x.com")
        assert.equal(normalizeEmail("a@x.com"), "a@x.com")
    })

    it("正常注册后可以登录", async () => {
        const member = await service.register({
            email: "alice@example.com",
            password: "secret123",
        })
        assert.equal(member.status, MemberStatus.ACTIVE)
        assert.equal(member.normalizedEmail, "alice@example.com")

        const loggedIn = await service.login("ALICE@example.com", "secret123")
        assert.equal(loggedIn.id, member.id)
    })

    it("活跃邮箱重复注册报占用，不产生第二行", async () => {
        await assert.rejects(
            service.register({
                email: "alice@example.com",
                password: "secret123",
            }),
            (error: unknown) =>
                error instanceof MemberError && error.code === "EMAIL_TAKEN",
        )
        const all = await service.listAll()
        assert.equal(
            all.filter((m) => m.normalizedEmail === "alice@example.com").length,
            1,
        )
    })

    it("大小写变体不能再建一个号", async () => {
        await service.register({
            email: "bob@example.com",
            password: "secret123",
        })
        await assert.rejects(
            service.register({
                email: "BOB@EXAMPLE.COM",
                password: "secret123",
            }),
            (error: unknown) =>
                error instanceof MemberError && error.code === "EMAIL_TAKEN",
        )
        const matches = (await service.listAll()).filter(
            (m) => m.normalizedEmail === "bob@example.com",
        )
        assert.equal(matches.length, 1)
    })

    it("注销后同邮箱可以重新注册，复用同一行且可登录", async () => {
        const carol = await service.register({
            email: "carol@example.com",
            password: "old-pass-1",
        })
        await service.deactivate("carol@example.com")

        // 注销账号不能登录
        await assert.rejects(
            service.login("carol@example.com", "old-pass-1"),
            (error: unknown) =>
                error instanceof MemberError && error.code === "LOGIN_FAILED",
        )
        // 客户列表（只看活跃）里搜不到
        const activeList = await service.listActive()
        assert.ok(
            !activeList.some((m) => m.normalizedEmail === "carol@example.com"),
        )

        const reborn = await service.register({
            email: "CAROL@example.com",
            password: "new-pass-2",
        })
        assert.equal(reborn.id, carol.id, "重新注册必须复用原账号行，不新增")
        assert.equal(reborn.status, MemberStatus.ACTIVE)

        const loggedIn = await service.login("carol@example.com", "new-pass-2")
        assert.equal(loggedIn.id, carol.id)

        const all = await service.listAll()
        assert.equal(
            all.filter((m) => m.normalizedEmail === "carol@example.com").length,
            1,
            "全链路结束后同一邮箱仍然只有一行",
        )
    })

    it("重复注销报错而不是静默成功", async () => {
        await service.register({
            email: "dave@example.com",
            password: "secret123",
        })
        await service.deactivate("dave@example.com")
        await assert.rejects(
            service.deactivate("dave@example.com"),
            (error: unknown) =>
                error instanceof MemberError &&
                error.code === "MEMBER_NOT_FOUND",
        )
    })

    it("错误密码登录失败", async () => {
        await assert.rejects(
            service.login("alice@example.com", "wrong-password"),
            (error: unknown) =>
                error instanceof MemberError && error.code === "LOGIN_FAILED",
        )
    })

    it("导出一人一行，注销复活后也不会多出人", async () => {
        const exported = await service.exportMembers()
        const keys = exported.map((row) => row.normalizedEmail)
        assert.equal(new Set(keys).size, keys.length, "导出邮箱无重复")
        const activeCount = (await service.listActive()).length
        assert.ok(exported.length >= activeCount)
    })

    it("并发同邮箱注册：最终只有一行、一个成功", async () => {
        const attempts = await Promise.allSettled(
            Array.from({ length: 8 }, (_, index) =>
                service.register({
                    email: `Race${index % 2 === 0 ? "" : ""}@Example.com`,
                    password: "secret123",
                }),
            ),
        )
        const fulfilled = attempts.filter(
            (attempt) => attempt.status === "fulfilled",
        )
        const rejected = attempts.filter(
            (attempt) => attempt.status === "rejected",
        )
        assert.equal(fulfilled.length, 1, "并发注册只能有一个成功")
        assert.equal(rejected.length, 7)
        const rows = (await service.listAll()).filter(
            (member) => member.normalizedEmail === "race@example.com",
        )
        assert.equal(rows.length, 1, "并发后数据库里仍然只有一行")
    })
})

describe("老数据迁移", () => {
    it("规范化+去重后每个邮箱只剩一行，且保留可登录账号", async () => {
        const dataSource = createMemberDataSource()
        await dataSource.initialize()
        await ensureLegacyTable(dataSource)

        await dataSource.query(`
            INSERT INTO legacy_member (email, password_hash, status, created_at, updated_at)
            VALUES
                ('A@X.COM', 'h1', 'active', '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
                ('a@x.com', 'h2', 'active', '2026-01-02 00:00:00', '2026-01-02 00:00:00'),
                ('a@x.com', 'h3', 'deactivated', '2026-01-03 00:00:00', '2026-01-03 00:00:00'),
                ('bob@x.com', 'h4', 'deactivated', '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
                ('  carol@x.com ', 'h5', 'active', '2026-01-01 00:00:00', '2026-01-01 00:00:00')
        `)

        const result = await migrateLegacyMembers(dataSource)
        assert.equal(result.scanned, 5)
        assert.equal(result.kept, 3)
        assert.equal(result.mergedAway, 2)

        const rows: Array<{
            normalizedEmail: string
            status: string
            displayEmail: string
        }> = await dataSource.query(
            `SELECT "normalizedEmail" AS normalizedEmail, "status" AS status, "displayEmail" AS displayEmail FROM member ORDER BY id`,
        )
        assert.deepEqual(
            rows.map((row) => row.normalizedEmail),
            ["a@x.com", "bob@x.com", "carol@x.com"],
        )
        const winner = rows.find((row) => row.normalizedEmail === "a@x.com")!
        assert.equal(winner.status, "active", "有活跃行时必须保留活跃账号")
        // 两行活跃时保留 updated_at 最新的一行（2026-01-02 的 a@x.com）
        assert.equal(winner.displayEmail, "a@x.com")

        // 唯一索引真实存在：再插同邮箱必须失败
        await assert.rejects(
            dataSource.query(
                `INSERT INTO member ("normalizedEmail", "displayEmail", "passwordHash", "status")
                 VALUES ('a@x.com', 'a@x.com', 'h', 'active')`,
            ),
        )

        await dataSource.destroy()
    })
})
