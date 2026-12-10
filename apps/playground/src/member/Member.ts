import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from "typeorm"

export enum MemberStatus {
    /** 可登录 */
    ACTIVE = "active",
    /** 已注销：行保留、不可登录，同一邮箱可再次注册复用该行 */
    DEACTIVATED = "deactivated",
}

@Entity("member")
export class Member {
    @PrimaryGeneratedColumn()
    id!: number

    /**
     * 规范化邮箱（全小写）。
     * 全表唯一：同一邮箱在系统中自始至终只有一行，
     * 无论大小写变体还是注销后重新注册都不会产生第二个账号。
     */
    @Index({ unique: true })
    @Column({ type: "varchar", length: 320 })
    normalizedEmail!: string

    /** 最近一次注册/重新注册时用户输入的原始写法，仅用于展示 */
    @Column({ type: "varchar", length: 320 })
    displayEmail!: string

    @Column({ type: "varchar", length: 200 })
    passwordHash!: string

    @Column({ type: "varchar", length: 50, default: MemberStatus.ACTIVE })
    status!: MemberStatus

    @CreateDateColumn()
    createdAt!: Date

    @UpdateDateColumn()
    updatedAt!: Date
}
