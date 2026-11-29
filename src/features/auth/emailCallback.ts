/**
 * 邮箱验证邮件的**回跳参数**解析（登录页 / 注册页共用）。
 *
 * ## 它接的是什么
 *
 * 用户点开验证邮件 → 平台把浏览器送到 `/_auth?...`（静态落地页，
 * 见 `public/_auth/index.html`）→ 落地页把参数转成
 * `<站点>/?sharecode=…#/login?email=…&vc=…&code=…&isUser=…`。
 * 本文件负责最后这一段：把地址里的查询串解析成**可验证的凭据**。
 *
 * | 参数 | 含义 |
 * |---|---|
 * | `email` | 收件邮箱（`verifyOtp` 的身份标识，必须与发码时一致） |
 * | `vc` / `verificationCode` | 6 位验证码（`verifyOtp` 的 `token`） |
 * | `code` / `verificationId` | 本次验证的凭据（`verifyOtp` 的 `verificationId`） |
 * | `isUser` / `is_user` | 发码时上游的判定：`1`/`true` = 已注册过 |
 *
 * ## 为什么写成纯函数
 *
 * 页面里直接读 `location` 的写法没法单测（`jsdom` 的地址只能整页设一次），
 * 而这段逻辑恰恰最容易错在边界上（少一个参数、多一个 `&`、大小写）。
 * 所以入参是**字符串**，页面负责把 `location.search` 或 `#` 里的查询串递进来。
 *
 * ## 缺参数一律返回 `null`
 *
 * 宁可让页面走"请重新获取验证邮件"的正常路径，也不要用半截凭据去调验码 ——
 * 那只会换回一个说得不清不楚的上游错误。**缺失 ≠ 空串**，两者都不接受。
 */

/** 一次邮箱验证回调带回来的凭据。 */
export interface EmailCallbackParams {
  email: string;
  /** `verifyOtp` 的 `token`（邮件里的 6 位码）。 */
  verificationCode: string;
  /** `verifyOtp` 的 `verificationId`。 */
  verificationId: string;
  /** 发码时上游的判定：`true` = 这个邮箱已注册过。 */
  isExistingUser: boolean;
}

/** 从任意"含查询串的地址片段"里取出一个参数（取不到给空串）。 */
function readParam(params: URLSearchParams, names: string[]): string {
  for (const name of names) {
    const value = params.get(name);
    if (value !== null && value.trim() !== '') return value.trim();
  }
  return '';
}

/**
 * 解析邮箱验证回跳参数。
 *
 * @param input 可以是 `?email=…&vc=…`、`#/login?email=…&vc=…`、`/login?…` ——
 *   只要含有 `?`，就把它后面的部分当成查询串解析（其它部分忽略）。
 * @returns 三个必需参数齐全时返回凭据；否则 `null`（含完全没有 `?` 的畸形输入）。
 */
export function parseEmailCallback(input: string): EmailCallbackParams | null {
  if (!input) return null;
  const queryIndex = input.indexOf('?');
  if (queryIndex < 0) return null;

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(input.slice(queryIndex + 1));
  } catch {
    return null;
  }

  const email = readParam(params, ['email']);
  const verificationCode = readParam(params, ['vc', 'verificationCode']);
  const verificationId = readParam(params, ['code', 'verificationId']);

  // 三个都缺一不可：少任何一个都没法验码（宁可当作"链接不完整"）。
  if (!email || !verificationCode || !verificationId) return null;
  // 邮箱至少要有 `@`：畸形地址不该被带到验码那一步。
  if (!email.includes('@')) return null;

  const rawFlag = readParam(params, ['isUser', 'is_user']).toLowerCase();
  const isExistingUser = rawFlag === '1' || rawFlag === 'true';

  return { email, verificationCode, verificationId, isExistingUser };
}
