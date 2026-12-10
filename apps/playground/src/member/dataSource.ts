import "reflect-metadata"
import { DataSource } from "typeorm"
import { Member } from "./Member.js"
import { LEGACY_DDL } from "./migration.js"

/**
 * 会员服务数据源。
 * 沿用 playground 的 sql.js 驱动（纯内存 SQLite，无原生依赖），
 * 实际生产换成 better-sqlite3 / postgres 时实体与 SQL 无需改动。
 *
 * synchronize 只负责建 member 表；legacy_member 由迁移模块的 DDL 显式创建。
 */
export function createMemberDataSource(): DataSource {
    return new DataSource({
        type: "sqljs",
        synchronize: true,
        logging: false,
        entities: [Member],
    })
}

/** 建老结构表（无唯一约束），供造数与迁移使用。 */
export async function ensureLegacyTable(dataSource: DataSource): Promise<void> {
    await dataSource.query(LEGACY_DDL)
}
