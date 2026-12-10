import { randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { promisify } from "node:util"

const scryptAsync = promisify(scrypt)

// 轻量参数：单次哈希毫秒级，注册接口能稳定压在 80ms 内。
const KEY_LENGTH = 32
const SALT_LENGTH = 16

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(SALT_LENGTH)
    const derived = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer
    return `${salt.toString("hex")}:${derived.toString("hex")}`
}

export async function verifyPassword(
    password: string,
    stored: string,
): Promise<boolean> {
    const [saltHex, hashHex] = stored.split(":")
    if (!saltHex || !hashHex) return false
    const salt = Buffer.from(saltHex, "hex")
    const expected = Buffer.from(hashHex, "hex")
    const derived = (await scryptAsync(
        password,
        salt,
        expected.length,
    )) as Buffer
    return (
        expected.length === derived.length && timingSafeEqual(expected, derived)
    )
}
