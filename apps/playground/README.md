# TypeORM SQLite Example

Steps to run this project:

1. Run `npm i` command
2. Run `npm start` command

## Notes

This is an ESM (ECMAScript Modules) example using TypeORM with SQLite. It demonstrates:

- ESM module usage
- Modern async/await patterns
- Proper database connection handling with cleanup
- TypeScript decorators and entity definitions

The example uses `sql.js` as the database driver, which creates an in-memory SQLite database.

## Available Commands

```bash
# Start the application
npm start

# Build the TypeScript code
npm run build

# Run TypeORM commands (if needed)
npm run typeorm
```

## What the Demo Does

When you run `npm start`, the application will:

- Initialize an in-memory SQLite database
- Create the User table with columns for id, firstName, lastName, email, and isActive
- Insert a sample user (John Doe)
- Retrieve and display the user data

## Project Structure

```
src/
  ├── entity/
  │   └── User.ts         # User entity definition
  ├── index.ts            # Main application code
  └── ormconfig.ts        # Database configuration
```

## Note

Since this project uses an in-memory database, all data is temporary and will be cleared when the application stops. This makes it perfect for testing and development purposes.

The use of sql.js makes this project compatible with browser environments like Stackblitz, as it doesn't require any native dependencies.

## 会员注册链路（`src/member`）

针对上线前会员链路的三个问题实现：注销邮箱无法再注册、导出一人两行、大小写邮箱建双号。

核心规则：**一个规范化邮箱在系统中自始至终只有一行**。

- `email.ts`：邮箱统一 `trim + toLowerCase`，`A@X.COM` 与 `a@x.com` 落到同一个 key。
- `Member.ts`：`normalizedEmail` 上建唯一索引，数据库层面兜底一人一行。
- `MemberService.ts`：
    - 注册：无行则新建；注销行则原地复活（复用同一 id，不新增账号）；活跃行报 `EMAIL_TAKEN`。
    - 注销：软删除（置 `deactivated`），行保留，客户列表默认只看活跃账号。
    - 登录：仅活跃行可登录，邮箱大小写不敏感。
    - 并发注册撞唯一索引时重读处理，不会产生第二行。
- `migration.ts`：老数据一次性规范化 + 去重。事务内摘唯一索引 → 集合式 `INSERT ... SELECT lower(trim(email))` 灌数 → 窗口函数 `row_number()` 排名删除非保留行 → 重建唯一索引。
    - 保留规则（确定性）：活跃优先 → `updated_at` 最新 → id 最大，不需要人工判断删哪个。
- `seed.ts`：造 12 万行老数据，覆盖活跃/注销并存、大小写双号、同写法重复三类问题。

### 命令

```bash
npm run member:test   # 功能测试（10 个用例，含并发竞争与迁移去重）
npm run member:demo   # 注册→大小写拦截→注销→同邮箱复活→导出 全链路演示
npm run member:bench  # 12 万行迁移 / 注册接口 / 导出 性能基准与硬阈值验收
```

### 验收指标（基准脚本自动判定）

| 项目             | 实测                                   | 目标       | 硬上限     |
| ---------------- | -------------------------------------- | ---------- | ---------- |
| 12 万行迁移      | 约 0.3–0.8 s（朴素逐行 ORM 约 7–11 s） | ≤ 4 s      | 8 s        |
| 注册接口平均耗时 | 约 22–28 ms（P95 < 40 ms）             | ≤ 80 ms    | P95 150 ms |
| 全量导出         | 9.6 万行约 0.4 s，一人一行             | 不增人即可 | —          |
