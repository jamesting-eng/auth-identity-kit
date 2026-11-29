/**
 * 密码登录流程的唯一 service 包装（密码登录整套 T02）。
 *
 * ## 职责边界
 *
 * 本文件只做三件事：**调平台 SDK / 归一错误 / 投影身份**。状态机、就地展开、
 * 跳页、条款闸口、登出时机都在页面层（T03），这里一概不做。
 *
 * | 导出函数 | SDK 能力 | 失败码 |
 * |---|---|---|
 * | {@link passwordSignIn} | `auth.signInWithPassword` | `SIGNIN_FAILED` |
 * | {@link signUpWithOtp} | `otpService.verifyOtp(isExistingUser:false, password)` | `VERIFY_FAILED` |
 * | {@link signInWithOtpForExisting} | `otpService.verifyOtp(isExistingUser:true)` | `VERIFY_FAILED` |
 * | {@link beginPasswordReset} | `auth.resetPasswordForEmail` | `SEND_FAILED` |
 * | {@link completePasswordReset} | `challenge.updateUser`（由调用方传入） | `RESET_FAILED` / `INVALID_PASSWORD` |
 *
 * ## 三条不能破的纪律（架构 §6 / lead Q3/Q5）
 *
 * 1. **Q5 不赌错误码**：`passwordSignIn` 的**任何**失败（含 `PASSWORD_NOT_SET`/4029、
 *    账号不存在、密码错、网络错、SDK throw）都折叠成同一个 `SIGNIN_FAILED`，
 *    不读上游 `code`/`message` 做业务分支，不回显上游英文原文。调用方据此就地展开验码栏。
 * 2. **demo 零副作用**：五个函数在 demo 下**不发网络、不构造 cloud client、不写会话**，
 *    一律返回 `DEMO_MODE`（本地与 CI 唯一可跑的模式不被云端流程污染）。
 * 3. **Q3 登出不在本层**：`challenge.updateUser` 成功后 SDK **会自动登录**，但本文件
 *    **不调用 `signOut()`、不跳页、不写导航**；由忘记密码页显式 `signOut()` 后回 `/login`。
 */
import type { CloudUser } from '@example/cloud-sdk';
import type { AuthUser } from '@/lib/session';
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import { setCloudAuthState } from '@/lib/auth';
import { verifyOtp } from '@/services/otpService';
import { isPasswordValid } from '@/lib/passwordRules';

/** 密码流程的全部失败码（架构 §3.5 逐字）。 */
export type PasswordFlowFailureCode =
  | 'DEMO_MODE'
  | 'SIGNIN_FAILED'
  | 'SEND_FAILED'
  | 'VERIFY_FAILED'
  | 'RESET_FAILED'
  | 'INVALID_PASSWORD'
  | 'NOT_CLOUD';

/** 判别联合结果：成功时把 `T` 展开在同一层（`{ ok: true, user }`）。 */
export type PasswordFlowResult<T = undefined> =
  | ({ ok: true } & T)
  | { ok: false; code: PasswordFlowFailureCode; message: string };

/** 失败分支的别名，避免每个函数重复写三字段。 */
type PasswordFlowFailure = Extract<PasswordFlowResult, { ok: false }>;

/** 全部对外文案都是中文通用话术：不回显上游英文、不暴露内部错误码。 */
const MESSAGE = {
  demo: '演示模式不支持密码流程，请在真实域名环境使用。',
  notCloud: '云端环境暂时不可用，请稍后再试。',
  signIn: '登录未完成，请检查邮箱与密码后重试，或使用验证码登录。',
  send: '重置邮件发送失败，请稍后再试。',
  verify: '验证码核验未通过，请检查验证码后重试。',
  reset: '密码重设未完成，请重试。',
  invalidPassword: '密码不符合要求：至少 8 位，且需同时包含字母和数字。',
} as const;

/**
 * 造一个失败结果（集中一处，保证 code/message 不写岔）。
 */
function fail(code: PasswordFlowFailureCode, message: string): PasswordFlowFailure {
  return { ok: false, code, message };
}

/**
 * 取 cloud auth 模块；客户端不可用时返回 `null`（由调用方归一成 `NOT_CLOUD`）。
 *
 * 这里刻意 `try/catch`：`getCloudClient()` 在配置缺失或非 cloud 模式会抛
 * `CloudUnavailableError`，不能让异常穿透到页面。
 */
function getAuthOrNull(): ReturnType<typeof getCloudClient>['auth'] | null {
  try {
    return getCloudClient().auth;
  } catch {
    return null;
  }
}

/**
 * SDK 用户 → `AuthUser`（与 `lib/session.ts` 的 `toAuthUser` 同口径：只有 id / email）。
 *
 * 不在这里加 phone 字段：平台身份投影的真相源是 `AuthUser`，加字段等于承诺
 * 一个不存在的身份属性。
 */
function projectUser(user: CloudUser): AuthUser {
  return { id: user.id, email: user.email ?? '' };
}

/**
 * 邮箱 + 密码登录（cloud 主路径）。
 *
 * **任何**失败都返回同一个 `SIGNIN_FAILED`：不 match `code`、不读 `message`、
 * 不 throw。调用方只需看 `ok === false` 就就地展开验码栏（Q5）。
 * 成功时同步写登录态快照，使 `isAuthed()` 立刻为真（与 otpService 的验码成功一致）。
 */
export async function passwordSignIn(
  email: string,
  password: string,
): Promise<PasswordFlowResult<{ user: AuthUser }>> {
  if (!isCloud()) return fail('DEMO_MODE', MESSAGE.demo);
  const auth = getAuthOrNull();
  if (!auth) return fail('NOT_CLOUD', MESSAGE.notCloud);

  let result: Awaited<ReturnType<typeof auth.signInWithPassword>>;
  try {
    result = await auth.signInWithPassword({ email, password });
  } catch {
    return fail('SIGNIN_FAILED', MESSAGE.signIn);
  }
  if (result.error || !result.data) {
    return fail('SIGNIN_FAILED', MESSAGE.signIn);
  }

  const user = projectUser(result.data.user);
  setCloudAuthState(user);
  return { ok: true, user };
}

/**
 * 新用户：验码走 `otpService.verifyOtp` 且**带 password**，`isExistingUser: false`
 * 让 SDK 内部走 `signUp(verificationToken + password)`（T1/T2）。
 *
 * 复用 otpService 而不是自己再调一遍 SDK：验码成功后的登录态快照写入只有一处，
 * 重复实现会出现「SDK 已登录、同步快照却是未登录」的两份真相。
 */
export async function signUpWithOtp(input: {
  email: string;
  password: string;
  verificationId: string;
  code: string;
}): Promise<PasswordFlowResult<{ user: AuthUser }>> {
  if (!isCloud()) return fail('DEMO_MODE', MESSAGE.demo);

  let result: Awaited<ReturnType<typeof verifyOtp>>;
  try {
    result = await verifyOtp({
      kind: 'email',
      email: input.email,
      token: input.code,
      verificationId: input.verificationId,
      isExistingUser: false,
      password: input.password,
    });
  } catch {
    return fail('VERIFY_FAILED', MESSAGE.verify);
  }
  if (!result.ok || !result.user) {
    return fail('VERIFY_FAILED', MESSAGE.verify);
  }
  return { ok: true, user: result.user };
}

/**
 * 老用户：验码带 `isExistingUser: true`，**不传 password**（平台验码忽略它），
 * SDK 内部走 `signIn(verification_token)` 建立会话（T2）。
 */
export async function signInWithOtpForExisting(input: {
  email: string;
  verificationId: string;
  code: string;
}): Promise<PasswordFlowResult<{ user: AuthUser }>> {
  if (!isCloud()) return fail('DEMO_MODE', MESSAGE.demo);

  let result: Awaited<ReturnType<typeof verifyOtp>>;
  try {
    result = await verifyOtp({
      kind: 'email',
      email: input.email,
      token: input.code,
      verificationId: input.verificationId,
      isExistingUser: true,
    });
  } catch {
    return fail('VERIFY_FAILED', MESSAGE.verify);
  }
  if (!result.ok || !result.user) {
    return fail('VERIFY_FAILED', MESSAGE.verify);
  }
  return { ok: true, user: result.user };
}

/**
 * 忘记密码第一步：发重置邮件，返回 challenge 包装器交给页面持有。
 *
 * ⚠️ 此处**不发验证码邮件以外的任何请求**、不登录、不跳页；challenge 只是回调闭包。
 * SDK 的 `challenge.updateUser` 成功后会自动登录，但那是调用它时才发生的事（Q3）。
 */
export async function beginPasswordReset(
  email: string,
): Promise<
  PasswordFlowResult<{
    updateUser: (input: { nonce: string; password: string }) => Promise<PasswordFlowResult>;
  }>
> {
  if (!isCloud()) return fail('DEMO_MODE', MESSAGE.demo);
  const auth = getAuthOrNull();
  if (!auth) return fail('NOT_CLOUD', MESSAGE.notCloud);

  let result: Awaited<ReturnType<typeof auth.resetPasswordForEmail>>;
  try {
    result = await auth.resetPasswordForEmail(email);
  } catch {
    return fail('SEND_FAILED', MESSAGE.send);
  }
  if (result.error || !result.data) {
    return fail('SEND_FAILED', MESSAGE.send);
  }
  const challenge = result.data;

  const updateUser = async (input: {
    nonce: string;
    password: string;
  }): Promise<PasswordFlowResult> => {
    try {
      const updated = await challenge.updateUser({ nonce: input.nonce, password: input.password });
      if (updated.error || !updated.data) {
        return fail('RESET_FAILED', MESSAGE.reset);
      }
      /*
       * 架构 §3.5 的 `PasswordFlowResult<T = undefined>` 默认泛型下成功分支
       * （`{ ok: true } & undefined`）会被 TS 折叠成 never。这里保持**导出签名逐字不变**，
       * 只在唯一一处「无载荷成功」的返回点做显式断言；运行时值与判别联合完全一致。
       */
      return { ok: true } as unknown as PasswordFlowResult;
    } catch {
      return fail('RESET_FAILED', MESSAGE.reset);
    }
  };

  return { ok: true, updateUser };
}

/**
 * 忘记密码第二步：先过 R6 规则，再调页面传进来的 challenge 包装器。
 *
 * ⚠️ **成功不在此处 `signOut()`**（lead Q3）：SDK 改密成功后会自动登录，
 * 登出与回登录页由页面显式执行，顺序由 T03 的测试钉住。
 */
export async function completePasswordReset(input: {
  updateUser: (u: { nonce: string; password: string }) => Promise<PasswordFlowResult>;
  nonce: string;
  newPassword: string;
}): Promise<PasswordFlowResult> {
  if (!isCloud()) return fail('DEMO_MODE', MESSAGE.demo);
  if (!isPasswordValid(input.newPassword)) {
    return fail('INVALID_PASSWORD', MESSAGE.invalidPassword);
  }
  try {
    return await input.updateUser({ nonce: input.nonce, password: input.newPassword });
  } catch {
    return fail('RESET_FAILED', MESSAGE.reset);
  }
}
