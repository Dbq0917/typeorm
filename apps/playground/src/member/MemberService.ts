import { DataSource, QueryFailedError, Repository } from "typeorm"
import { Member, MemberStatus } from "./Member.js"
import { isValidEmail, normalizeEmail } from "./email.js"
import { hashPassword, verifyPassword } from "./password.js"

export class MemberError extends Error {
    constructor(
        public readonly code: string,
        message: string,
    ) {
        super(message)
        this.name = "MemberError"
    }
}

export interface RegisterInput {
    email: string
    password: string
    displayName?: string
}

const SQLITE_UNIQUE_CONSTRAINT = 2067

export class MemberService {
    private readonly repo: Repository<Member>

    constructor(private readonly dataSource: DataSource) {
        this.repo = dataSource.getRepository(Member)
    }

    /**
     * 注册：
     * - 邮箱规范化后查唯一行
     * - 没有行：新建（唯一索引兜底并发）
     * - 有注销行：原地复活，复用同一 id，不新增账号
     * - 有活跃行：邮箱已占用
     * 大小写变体（A@X.COM / a@x.com）规范化后命中同一行，无法建第二个号。
     */
    async register(input: RegisterInput): Promise<Member> {
        if (!isValidEmail(input.email)) {
            throw new MemberError("INVALID_EMAIL", "邮箱格式不正确")
        }
        if (!input.password || input.password.length < 6) {
            throw new MemberError("INVALID_PASSWORD", "密码至少 6 位")
        }

        const normalizedEmail = normalizeEmail(input.email)
        const passwordHash = await hashPassword(input.password)

        const existing = await this.repo.findOne({
            where: { normalizedEmail },
        })

        if (existing) {
            if (existing.status === MemberStatus.ACTIVE) {
                throw new MemberError("EMAIL_TAKEN", "邮箱已被占用")
            }
            existing.status = MemberStatus.ACTIVE
            existing.passwordHash = passwordHash
            existing.displayEmail = input.email.trim()
            return this.repo.save(existing)
        }

        const member = this.repo.create({
            normalizedEmail,
            displayEmail: input.email.trim(),
            passwordHash,
            status: MemberStatus.ACTIVE,
        })
        try {
            return await this.repo.save(member)
        } catch (error) {
            // 并发注册时唯一索引兜底：重新读取，按注销复活 / 活跃占用处理。
            if (
                error instanceof QueryFailedError &&
                (error.driverError as { code?: number })?.code ===
                    SQLITE_UNIQUE_CONSTRAINT
            ) {
                const raced = await this.repo.findOneOrFail({
                    where: { normalizedEmail },
                })
                if (raced.status === MemberStatus.DEACTIVATED) {
                    raced.status = MemberStatus.ACTIVE
                    raced.passwordHash = passwordHash
                    raced.displayEmail = input.email.trim()
                    return this.repo.save(raced)
                }
                throw new MemberError("EMAIL_TAKEN", "邮箱已被占用")
            }
            throw error
        }
    }

    /** 登录：仅活跃行可登录；邮箱大小写不敏感。 */
    async login(email: string, password: string): Promise<Member> {
        const member = await this.repo.findOne({
            where: { normalizedEmail: normalizeEmail(email) },
        })
        if (!member || member.status !== MemberStatus.ACTIVE) {
            throw new MemberError("LOGIN_FAILED", "邮箱或密码错误")
        }
        const ok = await verifyPassword(password, member.passwordHash)
        if (!ok) {
            throw new MemberError("LOGIN_FAILED", "邮箱或密码错误")
        }
        return member
    }

    /**
     * 注销：软删除，行保留并置为 deactivated。
     * 注销后该邮箱可以重新注册（register 走复活分支）。
     */
    async deactivate(email: string): Promise<void> {
        const normalizedEmail = normalizeEmail(email)
        const result = await this.repo.update(
            { normalizedEmail, status: MemberStatus.ACTIVE },
            { status: MemberStatus.DEACTIVATED },
        )
        if (!result.affected) {
            throw new MemberError("MEMBER_NOT_FOUND", "账号不存在或已注销")
        }
    }

    /** 客户列表：默认只返回可登录账号，运营按人头数不会多出注销行。 */
    async listActive(): Promise<Member[]> {
        return this.repo.find({
            where: { status: MemberStatus.ACTIVE },
            order: { id: "ASC" },
        })
    }

    /** 含注销行的全量视图，供客服排查（默认列表不展示）。 */
    async listAll(): Promise<Member[]> {
        return this.repo.find({ order: { id: "ASC" } })
    }

    /**
     * 导出全量明细：每个规范化邮箱只有一行，天然一人一行，
     * 不需要在导出层做去重。
     */
    async exportMembers(): Promise<
        Pick<Member, "id" | "normalizedEmail" | "displayEmail" | "status">[]
    > {
        return this.repo.find({
            select: {
                id: true,
                normalizedEmail: true,
                displayEmail: true,
                status: true,
            },
            order: { id: "ASC" },
        })
    }
}
