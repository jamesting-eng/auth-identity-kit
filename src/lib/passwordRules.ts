/**
 * R6 密码规则 · 纯函数地基（零依赖 / 零副作用）。
 *
 * 口径逐字来自架构 §2.6 与 PRD R6：
 * - 合法 = 长度 ≥ 8 且含 ASCII 字母 `[A-Za-z]` 且含 ASCII 数字 `[0-9]`；
 * - 大写 / 小写 / 特殊字符一律「接受但不强制」，既不构成 issue，也不因支持它们而误判强度；
 * - 强度不是打分，是客观两维判定：先剔除非法密码，再看「长度 ≥ 12」×「字符类 ≥ 3」。
 *
 * 本文件刻意不依赖任何运行时环境：不碰浏览器存储、不发网络请求、不引 SDK 或状态库。
 * `passwordContract.guard.test.ts` 会扫源码钉住这一点。注册与重设两个场景共用这里的唯一实现。
 */

/** 缺项（可多选，顺序固定：TOO_SHORT → NO_LETTER → NO_DIGIT）。 */
export type PasswordIssue = 'TOO_SHORT' | 'NO_LETTER' | 'NO_DIGIT';

/** 强度三档；非法密码一律 low。 */
export type PasswordStrength = 'low' | 'mid' | 'high';

/** 合法密码最小长度。 */
const MIN_LENGTH = 8;

/** high 档要求的长度下界。 */
const HIGH_LENGTH = 12;

const HAS_LETTER = /[A-Za-z]/;
const HAS_DIGIT = /[0-9]/;
const HAS_LOWER = /[a-z]/;
const HAS_UPPER = /[A-Z]/;
const HAS_SPECIAL = /[^A-Za-z0-9]/;

/**
 * 列出密码未满足的规则项，顺序固定为 `TOO_SHORT` → `NO_LETTER` → `NO_DIGIT`。
 *
 * 大小写与特殊字符即使出现也不进入结果——它们只是「被接受」，不是「被要求」。
 *
 * @param pw 待检查的密码字符串
 * @returns 缺项数组；全部满足时为空数组
 */
export function passwordRuleIssues(pw: string): PasswordIssue[] {
  const issues: PasswordIssue[] = [];
  if (pw.length < MIN_LENGTH) issues.push('TOO_SHORT');
  if (!HAS_LETTER.test(pw)) issues.push('NO_LETTER');
  if (!HAS_DIGIT.test(pw)) issues.push('NO_DIGIT');
  return issues;
}

/**
 * 密码是否满足 R6：长度 ≥ 8、含字母、含数字，三者缺一不可。
 *
 * @param pw 待检查的密码字符串
 * @returns 合法为 true
 */
export function isPasswordValid(pw: string): boolean {
  return passwordRuleIssues(pw).length === 0;
}

/**
 * 密码强度：非法 → low；合法且「长度 ≥ 12 且字符类 ≥ 3」→ high；其余合法 → mid。
 *
 * 字符类按 `[a-z]` / `[A-Z]` / `[0-9]` / `[^A-Za-z0-9]` 各计 0 或 1。
 * 合法密码已至少含两类（字母 + 数字），所以合法即 ≥ mid。
 *
 * @param pw 待检查的密码字符串
 * @returns low / mid / high
 */
export function passwordStrength(pw: string): PasswordStrength {
  if (!isPasswordValid(pw)) return 'low';

  let classes = 0;
  if (HAS_LOWER.test(pw)) classes += 1;
  if (HAS_UPPER.test(pw)) classes += 1;
  if (HAS_DIGIT.test(pw)) classes += 1;
  if (HAS_SPECIAL.test(pw)) classes += 1;

  return pw.length >= HIGH_LENGTH && classes >= 3 ? 'high' : 'mid';
}
