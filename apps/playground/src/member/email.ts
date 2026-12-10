/**
 * 邮箱规范化：
 * - 去掉首尾空白
 * - 整体转小写（@ 前后都转），保证 A@X.COM 与 a@x.com 落到同一个 key
 * 邮箱的大小写不敏感由本地部分（@ 前）与域名部分统一小写保证，
 * 规范化后的邮箱是系统中唯一的账号标识。
 */
export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase()
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isValidEmail(email: string): boolean {
    return EMAIL_PATTERN.test(email.trim())
}
