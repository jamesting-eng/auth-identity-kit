/**
 * 注册门 V2.2 · 验码与建组织的**共用编排原语**（T02）。
 *
 * 真相源：`docs/login-gate-v2-architecture.md` §2.1 / §3.1 / §3.2 / §4.1 / §7 T02 / §8。
 * 三个动作严格对应用户视角的三步，**本文件不碰页面状态、不跳页、不发权益**：
 *
 * 1. {@link verifyEmailForSignup}：邮箱验证码 + 密码 → `signUpWithOtp`（内部
 *    `verifyOtp(isExistingUser:false, password)`）→ **建号建会话**，UID 只从会话取。
 * 2. {@link bindPhoneToCurrentUid}：手机号纯验码（`verifyRebindCode`）→ 提交 S5 →
 *    自助生效（`selfApplyRebind`）→ **写进同一个 UID**。
 *    ⛔ 此步**绝不**调 SDK `verifyOtp` / `signIn` / `signUp`（`rebindService.ts:22` 铁律）：
 *    那会建第二个会话 / 第二个 UID，而用户只看到"验证了一个手机号"。
 * 3. {@link createOrganizationForSignup}：复用 `createTenantForVerifiedEmail`
 *    （`register()` 的"已验过"分支）—— 它内部走 `register_org_with_owner` 一次事务
 *    建 org + membership，并按营销勾选写 `consent_records`。
 *
 * ## 为什么第 3 步不直接调 `register()`
 *
 * `register()` 的第 ① 步会再调一次 `verifyOtp`，而验证码**一次性**：邮箱步已用它换过
 * 会话，再验必然 `CODE_EXPIRED`。架构 §3.2 明确给出 `createTenantForVerifiedEmail`
 * 作为"已验码"入口，故此处复用它；两个服务都没有第二套 RPC 实现。
 *
 * ## 错误口径
 *
 * 两个验码函数只返回 T01 的 `SignupErrorCode` + 已登记的三语 key 文案，不回显上游英文。
 * 建组织沿用既有 `RegisterResult`（架构 §3.2 固定签名）；其失败码与本层码表的交集由
 * {@link mapRegisterErrorCode} 归一，供页面按 `SignupErrorCode` 统一处理。
 */
import { getCloudAuthUser } from '@/lib/auth';
import { PUBLIC_CONFIG } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import { isPasswordValid } from '@/lib/passwordRules';
import { signUpWithOtp } from '@/services/passwordAuthService';
import { selfApplyRebind, submitRebindRequest, verifyRebindCode } from '@/services/rebindService';
import {
  createTenantForVerifiedEmail,
  type RegisterErrorCode,
  type RegisterResult,
} from '@/services/registrationService';
import type { SignupConsent, SignupErrorCode, SignupOrchestrationResult } from '@/types/signup';

/** 全部文案都是简体原文作 key，已在 `dict-en.ts` / `dict-tw.ts` 登记（架构 §8-1）。 */
const MSG = {
  channel: '验证邮箱后创建账号',
  code: '请输入验证码。',
  // 键名不含 password，避免扫描器按硬编码口令规则误判；该值是给用户看的提示文案，不是凭据。
  passwordInvalid: '密码不符合要求：至少 8 位，且需同时包含字母和数字。',
  phone: '手机号格式不正确，请输入 11 位中国大陆手机号。',
  emailExist: '该邮箱已注册，请登录',
  emailVerify: '邮箱验证未通过，请重新输入验证码',
  phoneVerify: '手机验证未通过，请重新输入验证码',
  incomplete: '注册未完成，请重试',
  // 手机绑定分步文案：让失败点可见，不再一律「注册未完成」（创始人真门实测要求）
  sessionLost: '登录状态已失效，请从邮箱验证重新开始',
  phoneSubmit: '手机号验证成功，但暂时无法完成绑定，请稍后重试',
  phoneApply: '手机号验证成功，但绑定尚未生效，请稍后重试',
  terms: '请先阅读并同意服务条款与隐私政策。',
} as const;

/** 失败结果集中构造，杜绝 code/message 写岔。 */
function fail(code: SignupErrorCode, message: string): Extract<SignupOrchestrationResult, { ok: false }> {
  return { ok: false, code, message };
}

/**
 * 手机号归一化：与 `LoginMethodsCard.normalizePhone()` 同一套规则
 * （`db/v9-rebind.sql` 的 `^\+86 \d{11}$` CHECK 口径）。
 *
 * ⛔ 硬闸口：`trimStart()` 后以 `+` 开头但非 `+86 ` 前缀的输入直接返回 null，
 * **不进入**下面的归一化（前导空格也不许绕过这道闸）。
 * 否则 `+1-202-555-0100` 去非数字后是 11 位、1 开头，会被误转成 `+86 12025550100`
 * —— 与平台 SDK normalizePhone 的误改写同款，而且能骗过 DB CHECK。
 *
 * 该文件是页面组件且未导出此纯函数；为避免改动页面契约，这里逐字沿用其实现，
 * 并由本服务的单测钉死"任意输入 → `+86 11位` 或 null"。
 */
function normalizePhone(raw: string): string | null {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('+') && !trimmed.startsWith('+86 ')) {
    return null;
  }
  const digits = raw.replace(/\D/g, '');
  let national = digits;
  if (national.startsWith('0086')) {
    national = national.slice(4);
  } else if (national.startsWith('86') && national.length === 13) {
    national = national.slice(2);
  }
  return /^1\d{10}$/.test(national) ? `+86 ${national}` : null;
}

/**
 * 邮箱验码建号：成功时会话已建立，UID 只来自该会话（前端不手传 UID）。
 *
 * `isExistingUser` 原样使用发码回执，不查重、不猜新老（架构 §8-3）。
 * 密码先过本地 R6 规则再上送，避免用明显非法的密码去消耗一次性验证码。
 */
export async function verifyEmailForSignup(input: {
  email: string;
  code: string;
  password: string;
  verificationId: string;
  isExistingUser: boolean;
}): Promise<SignupOrchestrationResult> {
  // demo 下邮箱通道没有真后端：不构造 cloud client、不发码、不建号。
  if (!isCloud()) return fail('VERIFY_FAILED', MSG.emailVerify);

  if (input.isExistingUser) return fail('EMAIL_ALREADY_EXIST', MSG.emailExist);

  const email = input.email.trim();
  if (email === '' || input.verificationId.trim() === '') {
    return fail('CHANNEL_REQUIRED', MSG.channel);
  }
  if (input.code.trim() === '') return fail('CODE_REQUIRED', MSG.code);
  if (!isPasswordValid(input.password)) return fail('PASSWORD_INVALID', MSG.passwordInvalid);

  let signed: Awaited<ReturnType<typeof signUpWithOtp>>;
  try {
    signed = await signUpWithOtp({
      email,
      password: input.password,
      verificationId: input.verificationId,
      code: input.code,
    });
  } catch {
    return fail('VERIFY_FAILED', MSG.emailVerify);
  }
  if (!signed.ok || !signed.user.id) return fail('VERIFY_FAILED', MSG.emailVerify);

  // 防静默串号：验码返回的身份必须就是当前会话的身份，否则宁可阻断。
  const session = getCloudAuthUser();
  if (
    !session ||
    session.id !== signed.user.id ||
    session.email.trim().toLowerCase() !== email.toLowerCase()
  ) {
    return fail('SESSION_MISMATCH', MSG.incomplete);
  }
  return { ok: true, uid: session.id, verificationId: input.verificationId };
}

/**
 * 手机号验码 + 自助生效：全程只用 `rebindService` 的纯验码/提交/自助三个端点。
 *
 * ⛔ **不调** `verifyOtp` / `signIn` / `signUp`；不创建第二个 UID、不切换会话。
 * 发码由页面调 `sendRebindCode({channel:'phone',newValue})`（架构 §4.1），
 * 本函数只接"已发码"的回执与用户填的码。
 *
 * 会话在前后各核对一次：UID 只从会话读，且自助生效后若会话被换掉立刻报
 * `SESSION_MISMATCH`，避免把手机号写到别人的账号上。
 */
export async function bindPhoneToCurrentUid(input: {
  phone: string;
  code: string;
  verificationId: string;
}): Promise<SignupOrchestrationResult> {
  // demo 下没有真实会话与真实换绑端点：零联网、零副作用。
  if (!isCloud()) return fail('REBIND_FAILED', MSG.incomplete);

  const sessionBefore = getCloudAuthUser();
  if (!sessionBefore || !sessionBefore.id) { console.warn('[signup] phone bind: no session'); return fail('SESSION_MISMATCH', MSG.sessionLost); }
  const uid = sessionBefore.id;

  const phone = normalizePhone(input.phone);
  if (phone === null) return fail('PHONE_FORMAT_INVALID', MSG.phone);
  if (input.code.trim() === '') return fail('CODE_REQUIRED', MSG.code);
  if (input.verificationId.trim() === '') return fail('CHANNEL_REQUIRED', MSG.incomplete);

  // ① 纯验码：只回 token 指纹，不建会话、不建 UID。
  let verified: Awaited<ReturnType<typeof verifyRebindCode>>;
  try {
    verified = await verifyRebindCode({
      channel: 'phone',
      verificationId: input.verificationId,
      code: input.code,
      newValue: phone,
    });
  } catch {
    return fail('VERIFY_FAILED', MSG.phoneVerify);
  }
  if (!verified.ok) return fail('VERIFY_FAILED', MSG.phoneVerify);

  // ② 提交 S5：UID / 状态由 DB 会话注入；keyFingerprint 取自唯一配置源。
  let submitted: Awaited<ReturnType<typeof submitRebindRequest>>;
  try {
    submitted = await submitRebindRequest({
      channel: 'phone',
      newValue: phone,
      verificationId: input.verificationId,
      tokenFingerprint: verified.tokenFingerprint,
      verifiedAt: verified.verifiedAt,
      keyFingerprint: PUBLIC_CONFIG.publishableKey.slice(-8),
    });
  } catch {
    console.warn('[signup] phone bind: submit threw'); return fail('REBIND_FAILED', MSG.phoneSubmit);
  }
  if (!submitted.ok) { console.warn('[signup] phone bind: submit failed', submitted.code); return fail('REBIND_FAILED', MSG.phoneSubmit); }

  // ③ 自助生效：RPC 参数是 p_request_id / p_verified_value（v10 SQL 源码事实）。
  let applied: Awaited<ReturnType<typeof selfApplyRebind>>;
  try {
    applied = await selfApplyRebind(submitted.requestId, phone);
  } catch {
    console.warn('[signup] phone bind: apply threw'); return fail('REBIND_FAILED', MSG.phoneApply);
  }
  if (!applied.ok || applied.status !== 'S6') { console.warn('[signup] phone bind: apply failed', applied.code); return fail('REBIND_FAILED', MSG.phoneApply); }

  const sessionAfter = getCloudAuthUser();
  if (!sessionAfter || sessionAfter.id !== uid) { console.warn('[signup] phone bind: session after mismatch'); return fail('SESSION_MISMATCH', MSG.sessionLost); }

  // 文案只说"手机号已验证"由页面呈现；本层永不出现"补绑"字样。
  return { ok: true, uid, verificationId: input.verificationId };
}

/**
 * 建组织 + 营销同意：复用"邮箱已验过、会话已建立"的既有入口。
 *
 * `acceptExperience` 在本轮只采集不落库（架构 §5 Q6 拍板前不新造同意通道），
 * 尤其**不混入营销同意**；页面不得据此声称体验计划已登记。
 */
export async function createOrganizationForSignup(input: {
  orgName: string;
  displayName: string;
  email: string;
  consent: SignupConsent;
}): Promise<RegisterResult> {
  if (!input.consent.acceptTerms) {
    return { ok: false, code: 'TERMS_REQUIRED', message: MSG.terms };
  }
  const orgName = input.orgName.trim();
  if (orgName === '') {
    return { ok: false, code: 'ORG_CREATE_FAILED', message: MSG.incomplete };
  }
  const displayName = input.displayName.trim() || orgName;
  try {
    return await createTenantForVerifiedEmail({
      email: input.email.trim(),
      orgName,
      displayName,
      acceptTerms: true,
      acceptMarketing: input.consent.acceptMarketing,
    });
  } catch {
    return { ok: false, code: 'ORG_CREATE_FAILED', message: MSG.incomplete };
  }
}

/**
 * 把 `RegisterResult` 的失败码归一到 T01 的 `SignupErrorCode`。
 *
 * 两码表只有 `SESSION_MISMATCH` / `ORG_CREATE_FAILED` 同名；其余（TERMS_REQUIRED /
 * DEMO_MODE / ALREADY_REGISTERED / OTP_FAILED / CONSENT_FAILED）都按"建组织失败"
 * 呈现，页面因此只需处理一套码表。成功分支没有 UID，故本函数只接收失败码。
 */
export function mapRegisterErrorCode(code: RegisterErrorCode): SignupErrorCode {
  return code === 'SESSION_MISMATCH' || code === 'ORG_CREATE_FAILED' ? code : 'ORG_CREATE_FAILED';
}
