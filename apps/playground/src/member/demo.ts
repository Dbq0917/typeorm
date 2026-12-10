import { createMemberDataSource } from "./dataSource.js"
import { MemberError, MemberService } from "./MemberService.js"

async function main(): Promise<void> {
    const dataSource = createMemberDataSource()
    await dataSource.initialize()
    const service = new MemberService(dataSource)

    console.log("== 1. 注册 A@X.COM ==")
    const first = await service.register({
        email: "A@X.COM",
        password: "secret123",
    })
    console.log(`   id=${first.id} normalized=${first.normalizedEmail}`)

    console.log("== 2. 用小写 a@x.com 再注册（应被拒绝）==")
    try {
        await service.register({ email: "a@x.com", password: "secret123" })
    } catch (error) {
        console.log(`   拒绝: ${(error as MemberError).code}`)
    }

    console.log("== 3. 小写形式可以直接登录 ==")
    const loggedIn = await service.login("a@x.com", "secret123")
    console.log(`   登录成功 id=${loggedIn.id}`)

    console.log("== 4. 注销 ==")
    await service.deactivate("A@X.COM")
    console.log(`   客户列表人数: ${(await service.listActive()).length}`)

    console.log("== 5. 同邮箱重新注册（复活，不新增行）==")
    const reborn = await service.register({
        email: "a@x.com",
        password: "new-secret-2",
    })
    console.log(
        `   id=${reborn.id}（与首次相同），全表行数=${(await service.listAll()).length}`,
    )
    await service.login("a@x.com", "new-secret-2")
    console.log("   新密码登录成功")

    console.log("== 6. 导出 ==")
    const exported = await service.exportMembers()
    console.log(`   导出行数=${exported.length}（一人一行）`)

    await dataSource.destroy()
}

main().catch((error) => {
    console.error(error)
    process.exit(1)
})
