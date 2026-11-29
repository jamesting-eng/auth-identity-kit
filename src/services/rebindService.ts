/**
 * 自动化换绑（A 方案）· 前端数据服务 —— **T04 已接线**（T03 纯逻辑骨架保留）。
 *
 * 真相源：`docs/rebind-flow-architecture.md` §3.4 / §6.2 / §6.3 / §5.2 T03。
 * 共享类型一律 `import type` 自 `@/types/rebind`，本文件不复制任何契约定义。
 *
 * ## 本片（T03）实现到哪一步
 *
 * | 类别 | 函数 | 状态 |
 * |---|---|---|
 * | 纯逻辑 | `maskContact` / `mapStatusToView` / `buildSubmitEnvelope` | **真实现**，是三闸守卫的被测对象 |
 * | 网络/库 | `sendRebindCode` / `verifyRebindCode` / `submitRebindRequest` / `listMyRequests` | **T04 已接线**：直调平台端点 + 直插我方表 |
 * | 管理通道 | `listAuditForAdmin` | 仍为未接线桩（查不到平台管理员读通道），显式抛错不假成功 |
 *
 * ## 三闸在本文件的位置
 *
 * - 闸 1（UID 服务端注入，纵深防御）：`buildSubmitEnvelope` 用**白名单逐字段取值**，
 *   绝不 `...input` 展开；白名单外的字段（目标 UID / 状态 / 完整 token / 明文验证码 / 时间戳等）
 *   即使被 `as any` 塞进来也原样丢弃。落库行同样只由白名单 envelope 映射成 DDL 列名。
 * - 闸 2（A 方案）：本文件**有纯验码路径** —— `verification/verify` 只验码、不建会话，
 *   成功只取 token 的 SHA-256 指纹前/后 8 位，完整 token 用完即弃，绝不落库/进日志/进回执。
 *   ⛔ 绝不调 SDK `verifyOtp` / `signIn` / `signUp`（会建会话，源码守卫会咬）。
 * - 闸 3（时效）与独立复核：**不在前端**。24h 窗口与完整性核对都在产品外执行器（automation）；
 *   前端只记录 `verifiedAt` 上送。本文件没有时效判定、没有平台用户表写路径。
 *
 * 浏览器**不手写 `Origin` 头**（规范禁止）。内部地址与 `PUBLIC_CONFIG.endpoint` 同 host，
 * 浏览器自动带 Origin、同源成立；正式域名则经同源云函数代理转发（见 `authApiBase`）。
 * `x-wb-webapp-access-key` 触发的预检也由浏览器/代理处理。
 */
import type {
  RebindAuditRow,
  RebindChannel,
  RebindReasonCode,
  RebindRequestRow,
  RebindSubmitInput,
  RebindSubmitResult,
  RebindTarget,
  RebindViewState,
} from '@/types/rebind';
import {
  COUNTRY_NOT_SUPPORTED_MESSAGE,
  EMAIL_RESEND_SECONDS,
  OTP_TTL_HINT_SECONDS,
  type OtpSendResult,
} from '@/services/otpService';
import { SMS_RESEND_SECONDS } from '@/services/channels/sms';
import { getCloudClient, isOfficialDomain, PUBLIC_CONFIG } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';

/** 未接线桩的可辨识错误码；测试直接断言它，防止有人偷偷塞假实现。 */
export const REBIND_NOT_WIRED = 'REBIND_NOT_WIRED' as const;

/**
 * 统一抛出"尚未接线"错误。
 *
 * 返回类型 `never` 让调用方无法把它当成正常结果继续用（编译期就断掉）。
 */
function notWired(operation: string): never {
  throw new Error(`${REBIND_NOT_WIRED}: ${operation} 尚未接线（由 T04 替换本桩）`);
}

/**
 * 换绑同值判定（创始人 v3 拍板）：新联系方式若等于当前已绑定值，
 * 就不该发码/提交——用户填"新"值时填了旧值，是误操作，不是换绑。
 * - 邮箱大小写不敏感（邮箱本地部分大小写语义虽未统一，产品口径按不敏感处理）；
 * - 手机按归一化后的字符串逐字比（调用方负责把 +86 格式统一）；
 * - 任一侧为空一律返回 false（没有基准就不拦，交给格式校验与后端）。
 */
export function isSameRebindValue(channel: RebindChannel, newValue: string, currentValue: string | null | undefined): boolean {
  const next = newValue.trim();
  const current = (currentValue ?? '').trim();
  if (next === '' || current === '') return false;
  return channel === 'email' ? next.toLowerCase() === current.toLowerCase() : next === current;
}

/**
 * 提交 envelope：与落库列对应的**白名单**字段集合。
 *
 * 刻意比 `RebindSubmitInput` 少一个 `verificationCode`（明文码永不出前端内存）。
 * `oldValue` 是可选字段，调用方没给就不出现在产出对象里（键集合可被精确断言）。
 */
export interface RebindSubmitEnvelope {
  channel: RebindChannel;
  newValue: string;
  oldValue?: string;
  verificationId: string;
  tokenFingerprint: string;
  verifiedAt: string;
  keyFingerprint: string;
}

/**
 * 闸 1 的运行期守卫：白名单式构造提交 envelope。
 *
 * 实现纪律（变异自证会检查）：
 * 1. 逐字段显式取值，**不展开入参**（没有 `...input`）；
 * 2. 不读取任何白名单外的键，因此 `as any` 注入的额外字段根本不会进入产出对象；
 * 3. `Object.keys()` 的键集合是稳定且可枚举的，测试用精确排序数组对账。
 *
 * 这里不做"发现额外字段就抛错"的黑名单校验——那会把守卫变成对调用方的强耦合，
 * 且需求明确要求"丢弃"而非"拒绝"。静默丢弃才是纵深防御的预期行为。
 */
export function buildSubmitEnvelope(input: RebindSubmitInput): RebindSubmitEnvelope {
  const envelope: RebindSubmitEnvelope = {
    channel: input.channel,
    newValue: input.newValue,
    verificationId: input.verificationId,
    tokenFingerprint: input.tokenFingerprint,
    verifiedAt: input.verifiedAt,
    keyFingerprint: input.keyFingerprint,
  };
  if (input.oldValue !== undefined) {
    envelope.oldValue = input.oldValue;
  }
  return envelope;
}

/**
 * 联系方式脱敏（架构 §6.2：email 保留本地部分首字符，phone 形如 `1******8000`）。
 *
 * - email：`alice@example.com` → `a***@example.com`；无 `@` 时退化为 `***`，不回显原文。
 * - phone：先剥离分隔符与国家码 `86`，再取号码首位 + `******` + 末 4 位；
 *   位数不足 4 位时一律 `****`，避免短串被反推。
 *
 * 返回串**永不包含完整联系方式**，供用户侧与一般后台展示。
 */
export function maskContact(value: string, channel: RebindChannel): string {
  if (channel === 'phone') {
    const digits = value.replace(/\D/g, '');
    const national = digits.length === 13 && digits.startsWith('86') ? digits.slice(2) : digits;
    if (national.length < 4) {
      return '****';
    }
    return `${national.slice(0, 1)}******${national.slice(-4)}`;
  }

  const at = value.indexOf('@');
  if (at <= 0) {
    return '***';
  }
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  return `${local.slice(0, 1)}***@${domain}`;
}

/**
 * 库中状态 → 九态视图（架构 §6.3）。
 *
 * 库中无行 ⇒ `S0`（未申请）；S0–S4 只存在于组件本地 state，不可能从库里读出来。
 * S7/S8 的 `reason` 只影响文案，不改变视图状态。
 */
export function mapStatusToView(row: RebindRequestRow | null): RebindViewState {
  return row === null ? 'S0' : row.status;
}

// ─────────────────────────────────────────────────────────────────────────────
// T04：平台端点直调 + 我方表直插（签名与架构 §3.4 逐字一致）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 用户可见的通用文案（简体原文作 key，已在两本词典登记）。
 *
 * 刻意不回显上游英文原文：上游错误里可能带凭据片段，也读不懂；
 * 机器可判定的部分由各函数的 `code` 字段承载。
 */
const MSG = {
  DEMO_SEND: '当前为演示环境，不会发送真实验证码。',
  SEND_FAILED: '发码请求失败，请稍后重试。',
  SEND_INCOMPLETE: '发码回执缺少必要字段，请重试。',
  CODE_REQUIRED: '请输入验证码。',
  DEMO_VERIFY: '当前为演示环境，不能完成真实验码。',
  CODE_INVALID: '验证码不正确或已过期，请重新获取验证码。',
  VERIFY_NETWORK: '验码服务暂时不可用，请稍后重试。',
  NO_TOKEN: '验码未返回可用凭证，请重新获取验证码。',
  NO_DIGEST: '当前环境不支持安全摘要计算，无法完成验码。',
  DEMO_SUBMIT: '当前为演示环境，不会提交换绑申请。',
  INVALID_SUBMIT: '提交信息不完整，请重新走一遍验证流程。',
  DB_FAILED: '申请未能写入，请稍后重试。',
  LIST_FAILED: '读取申请记录失败，请稍后重试。',
  EMAIL_TAKEN: '该邮箱已绑定其他账号，请换一个邮箱。若确为你本人所有，请联系后台工作人员处理。',
  PHONE_TAKEN: '该手机号已绑定其他账号，请换一个手机号。若确为你本人所有，请联系后台工作人员处理。',
} as const;

/**
 * 平台 auth 数据面基址。
 * 正式域名必须走同源 `/api/cloud/auth`（EdgeOne 云函数服务端转发，不带浏览器 Origin），
 * 否则手写 fetch 直连平台云会被公钥 Origin 白名单挡下（CORS 403 → Failed to fetch）。
 * 内部地址继续直连平台云（其 Origin 在白名单内）。与 SDK 走的是同一条同源代理。
 */
function authApiBase(): string {
  if (isOfficialDomain()) {
    return `${window.location.origin}/api/cloud/auth`;
  }
  return `${PUBLIC_CONFIG.endpoint.replace(/\/+$/, '')}/.cloud/auth`;
}

/**
 * 平台端点统一请求头。
 *
 * ⚠️ **不手写 `Origin`**：浏览器禁止脚本设置该头，它只能由浏览器按当前页面来源自动带。
 * 内部地址与 `PUBLIC_CONFIG.endpoint` 同 host，同源成立；正式域名走同源云函数代理
 * （见 `authApiBase`），由服务端转发、不带浏览器 Origin。
 * `x-wb-webapp-access-key` 是自定义头会触发浏览器预检，同样由浏览器/代理处理。
 * 实验脚本手写 Origin 只是 Node 直调的特殊需要，产品代码不能照抄。
 */
function platformPostInit(body: Record<string, unknown>): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-wb-webapp-access-key': PUBLIC_CONFIG.publishableKey,
    },
    body: JSON.stringify(body),
  };
}

/** 上游 JSON 可能不是对象；统一收敛成空对象，避免误把 `null` 当凭证。 */
async function readPayload(response: Response): Promise<Record<string, unknown>> {
  try {
    const payload: unknown = await response.json();
    return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * token → SHA-256 十六进制摘要的前/后 8 位（架构 §6.2）。
 *
 * 完整 token 只作为本函数的局部参数存在，函数返回后立即离开作用域；
 * 不落库、不进日志、不进回执、不进任何对象返回。
 */
async function fingerprintToken(token: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(MSG.NO_DIGEST);
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}${hex.slice(-8)}`;
}

/**
 * SDK user 的两种形态都取 email（与 `src/lib/phoneAccount.ts` 的 `emailOfUser` 同款写法）：
 * - `getUser()` 的 `parseUser()` 把 email 放在顶层；
 * - `getSession()` 的 user 只有 `raw`，email 藏在 `raw.email`。
 *
 * 会话快照 `getCloudAuthUser()?.email` 在老账号刷新路径是空串，不能当真相源；
 * 这里只认 SDK 现场读回的两种 user 形态。
 */
type EmailBearingUser = {
  email?: string | null;
  raw?: Record<string, unknown> | null;
} | null | undefined;

function emailOfUser(user: EmailBearingUser): string | null {
  for (const candidate of [user?.email, user?.raw?.email]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return null;
}

/**
 * 当前登录账号的实时 email；**读不到就返回 null，绝不猜**。
 *
 * SDK 对无 token / 网络错误返回 `{data:null, error}` 信封而不抛异常，所以必须检查
 * `error`；`getUser()` 抛错或信封错误时只回退 `getSession()` 这一处用户形态，
 * 两处都拿不到非空 email 就 fail-closed（由调用方拒绝换绑）。
 */
async function currentAccountEmail(): Promise<string | null> {
  try {
    const result = await getCloudClient().auth.getUser();
    // 不能只靠 try/catch：SDK 的失败是 error 信封，data=null 不是"没有邮箱"。
    if (!result.error && result.data) {
      const email = emailOfUser(result.data as EmailBearingUser);
      if (email !== null) return email;
    }
  } catch {
    /* getUser 抛错也走下面的会话回退 */
  }
  try {
    const snapshot = await getCloudClient().auth.getSession();
    if (!snapshot.error && snapshot.data?.user) {
      return emailOfUser(snapshot.data.user as EmailBearingUser);
    }
  } catch {
    /* 两处都读不到才保持 null（fail-closed） */
  }
  return null;
}

/**
 * 从 SDK user 取非空 phone（与 `src/lib/phoneAccount.ts:78-83` 的 `phoneOfUser` 同款口径）。
 * - `getUser()` 的 `parseUser()` 把 `phone_number` 映射为顶层 `phone`；
 * - `getSession()` 的 user 只有 `{id, isAnonymous, raw}`，phone 在 `raw.phone_number` / `raw.phone`。
 */
type PhoneBearingUser = {
  phone?: string | null;
  raw?: Record<string, unknown> | null;
} | null | undefined;

function phoneOfUser(user: PhoneBearingUser): string | null {
  for (const candidate of [user?.phone, user?.raw?.phone_number, user?.raw?.phone]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return null;
}

/**
 * 手机号归一化：与 `maskContact` 的 phone 分支完全同口径 —— 剥离非数字，
 * 13 位且以 86 开头视为国家码 + 国内号，去掉 86 后按 11 位国内号比较。
 * 不校验位数（格式由调用方与平台负责），只保证 `+86 173...` / `+86173...` / `173...`
 * 三种写法比较结果一致。
 */
function normalizePhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  return digits.length === 13 && digits.startsWith('86') ? digits.slice(2) : digits;
}

/**
 * 当前登录账号的实时 phone；读不到就返回 null，绝不猜（与 {@link currentAccountEmail} 同构）。
 * SDK 失败是 error 信封而非抛错，故必须检查 `error`；getUser 抛错/信封错误时回退
 * `getSession()` 的 raw 形态，两处都读不到才 fail-closed。
 */
async function currentAccountPhone(): Promise<string | null> {
  try {
    const result = await getCloudClient().auth.getUser();
    if (!result.error && result.data) {
      const phone = phoneOfUser(result.data as PhoneBearingUser);
      if (phone !== null) return phone;
    }
  } catch {
    /* getUser 抛错也走下面的会话回退 */
  }
  try {
    const snapshot = await getCloudClient().auth.getSession();
    if (!snapshot.error && snapshot.data?.user) {
      return phoneOfUser(snapshot.data.user as PhoneBearingUser);
    }
  } catch {
    /* 两处都读不到才保持 null（fail-closed） */
  }
  return null;
}

/** 发码：两条通道请求体不同，与 `verify-code.cjs` / SDK `sendOtp` 逐字一致。 */
export async function sendRebindCode(target: RebindTarget): Promise<OtpSendResult> {
  if (!isCloud()) {
    // demo 绝不联网：本机与 CI 没有注册 Origin，发了也收不到可用回执。
    return { ok: false, code: 'DEMO_MODE', message: MSG.DEMO_SEND };
  }
  const newValue = target.newValue.trim();
  if (newValue === '') {
    return { ok: false, code: 'SEND_FAILED', message: MSG.SEND_FAILED };
  }

  /* ⛔ 国家码硬闸口（fetch 之前）：平台只接受 `+86 <11位>`。
   * 传进来的手机号若已带 `+` 但不是 `+86 ` 前缀，一律不发给平台 ——
   * 否则 `+1 2025550100` 会被 SDK / 平台误改写成 `+86 12025550100`。
   * 裸号仍走下方既有的 `+86 ` 归一化路径，行为不变。 */
  if (
    target.channel === 'phone' &&
    newValue.startsWith('+') &&
    !newValue.startsWith('+86 ')
  ) {
    return {
      ok: false,
      code: 'COUNTRY_NOT_SUPPORTED',
      message: COUNTRY_NOT_SUPPORTED_MESSAGE,
    };
  }

  try {
    // 平台正则要求手机号形如 `+86 13800000000`（国家码 + 空格 + 号码）；裸号和无空格都会 400。
    // 真机探测（v3）：裸号/+86无空格均 400 INVALID_ARGUMENT，带空格 200。
    const phoneValue = newValue.startsWith('+')
      ? newValue
      : `+86 ${newValue.replace(/\D/g, '')}`;
    const body =
      target.channel === 'email'
        ? { email: newValue, usage: 'EMAIL' }
        : { phone_number: phoneValue, target: 'ANY' };
    /*
     * 问题4 · 发码前占用预检（db/v12-contact-taken-precheck.sql）：
     * 平台没有任何只查不发的端点，回执 is_user 只有在码已发出后才拿得到 ——
     * 于是"被拒但仍收到码"。这里先经 SDK 调我方 SECURITY DEFINER RPC 查占用，
     * 命中就直接返回，fetch 一次都不发（零短信 / 零邮件）。
     * - fail-closed：RPC 报错（DDL 未上线 / 无权限等）时不发码；
     * - 只做一次 RPC，不新增其它网络请求；demo 早退在上面，不会走到这里；
     * - phone 用与平台、落库同口径的 `phoneValue`（裸号 → `+86 <11位>`）。
     *   不能用原始 newValue：RegisterPage 传裸号时库里已是 +86 形态，会漏检。
     * 下方 is_user 后置守卫保留作纵深防御，覆盖预检与发码之间的竞态。
     */
    const precheckArgs = {
      p_kind: target.channel,
      p_value: target.channel === 'phone' ? phoneValue : newValue,
    } as never;
    const taken = await (getCloudClient().database.rpc as unknown as (
      fn: string,
      args: Record<string, string>,
    ) => Promise<{ data?: unknown; error?: { message?: string } }>)(
      'rebind_contact_taken',
      precheckArgs,
    );
    const data = Array.isArray(taken?.data) ? taken.data[0] : taken?.data;
    if (taken?.error) {
      return { ok: false, code: 'SEND_FAILED', message: MSG.SEND_FAILED };
    }
    if (data === true) {
      return {
        ok: false,
        code: target.channel === 'email' ? 'EMAIL_TAKEN' : 'PHONE_TAKEN',
        message: target.channel === 'email' ? MSG.EMAIL_TAKEN : MSG.PHONE_TAKEN,
      };
    }

    const response = await fetch(`${authApiBase()}/v1/verification`, platformPostInit(body));
    const payload = await readPayload(response);
    const verificationId = payload.verification_id;
    const isUser = payload.is_user;
    // 真机实测：手机与邮箱通道的已注册联系方式回执**都可能带 is_user:true**
    // （手机 `{phone_number:'+86 13800000000',target:'ANY'}` 回执即带 is_user:true），
    // 所以两条通道都要做占用守卫；新联系方式回执不带该字段，缺失按新用户（false）处理。
    // 两条通道对称：只有字段**存在但不是 boolean**（如 'yes' / null）才算回执形态异常。
    const incomplete =
      typeof verificationId !== 'string' ||
      verificationId.length === 0 ||
      (isUser !== undefined && typeof isUser !== 'boolean');
    if (!response.ok || incomplete) {
      return {
        ok: false,
        code: 'SEND_FAILED',
        message: incomplete ? MSG.SEND_INCOMPLETE : MSG.SEND_FAILED,
      };
    }

    /*
     * 数据完整性闸门（真库实证：两个 UID 曾绑同一邮箱）：平台的 `is_user:true`
     * 只说明该联系方式**已被某个 UID 注册**，不代表就是当前用户。手机号账号走
     * "绑定邮箱"、邮箱账号走"绑定手机号"都能把别人的联系方式绑到自己 UID 上。
     * 两条通道对称，都在发码这一步拦住：
     * - 平台明确回执 is_user === true 时检查；
     * - 当前账号实时联系方式与目标归一化相等 = 本人重新验证自己的联系方式，放行；
     * - 当前值为空或是另一个联系方式 ⇒ 拒绝；
     * - 现场读不到当前身份（getUser / getSession 都失败）⇒ fail-closed 拒绝。
     *
     * 不返回 challenge，后续 verify / submit / selfApply 都依赖它，链路自然走不下去。
     * 不新增发码网络请求：这里只从 SDK 会话读当前用户身份。
     */
    if (target.channel === 'email' && isUser === true) {
      const currentEmail = await currentAccountEmail();
      const isOwnEmail =
        currentEmail !== null &&
        currentEmail.trim().toLowerCase() === newValue.trim().toLowerCase();
      if (!isOwnEmail) {
        return { ok: false, code: 'EMAIL_TAKEN', message: MSG.EMAIL_TAKEN };
      }
    }
    if (target.channel === 'phone' && isUser === true) {
      const currentPhone = await currentAccountPhone();
      const isOwnPhone =
        currentPhone !== null && normalizePhone(currentPhone) === normalizePhone(newValue);
      if (!isOwnPhone) {
        return { ok: false, code: 'PHONE_TAKEN', message: MSG.PHONE_TAKEN };
      }
    }

    return {
      ok: true,
      channel: target.channel,
      expiresIn: OTP_TTL_HINT_SECONDS,
      resendAfter: target.channel === 'email' ? EMAIL_RESEND_SECONDS : SMS_RESEND_SECONDS,
      provenance: 'real',
      // 只有回执明确 is_user === true 才算老用户；缺失（新邮箱 / 新手机号）按新用户处理。
      challenge: { verificationId, isExistingUser: isUser === true },
    };
  } catch {
    return { ok: false, code: 'SEND_FAILED', message: MSG.SEND_FAILED };
  }
}

/** 前端纯验码：只打一次平台验码端点，成功只回 token 指纹，绝不建会话。 */
export async function verifyRebindCode(input: {
  channel: RebindChannel;
  verificationId: string;
  code: string;
  newValue: string;
}): Promise<
  | { ok: true; tokenFingerprint: string; verifiedAt: string }
  | { ok: false; code: RebindReasonCode; message: string }
> {
  const { channel, verificationId, code, newValue } = input;
  if (
    (channel !== 'email' && channel !== 'phone') ||
    verificationId.trim() === '' ||
    code.trim() === '' ||
    newValue.trim() === ''
  ) {
    return { ok: false, code: 'CODE_EXPIRED', message: MSG.CODE_REQUIRED };
  }
  if (!isCloud()) {
    return { ok: false, code: 'LOGIN_FAILED', message: MSG.DEMO_VERIFY };
  }

  try {
    const response = await fetch(`${authApiBase()}/v1/verification/verify`, platformPostInit({
      verification_id: verificationId,
      verification_code: code,
    }));
    if (!response.ok) {
      return {
        ok: false,
        code: response.status >= 500 ? 'LOGIN_FAILED' : 'CODE_EXPIRED',
        message: response.status >= 500 ? MSG.VERIFY_NETWORK : MSG.CODE_INVALID,
      };
    }
    const payload = await readPayload(response);
    const token = payload.verification_token;
    if (typeof token !== 'string' || token.length === 0) {
      return { ok: false, code: 'LOGIN_FAILED', message: MSG.NO_TOKEN };
    }
    return { ok: true, tokenFingerprint: await fingerprintToken(token), verifiedAt: new Date().toISOString() };
  } catch (error) {
    if (error instanceof Error && error.message === MSG.NO_DIGEST) {
      return { ok: false, code: 'LOGIN_FAILED', message: MSG.NO_DIGEST };
    }
    return { ok: false, code: 'LOGIN_FAILED', message: MSG.VERIFY_NETWORK };
  }
}

/** SDK 表查询的最小形状（云端表名不在 SDK 泛型里，沿用 `consentService` 的 cast 口径）。 */
interface CloudEnvelope {
  data: unknown[] | null;
  error: { message?: string; hint?: string } | null;
}

interface RebindTable {
  insert: (row: Record<string, unknown>) => { select: (cols?: string) => Promise<CloudEnvelope> };
  select: (cols?: string) => { order: (column: string, opts: { ascending: boolean }) => Promise<CloudEnvelope> };
}

/**
 * 白名单 envelope → DDL 列名，逐字段映射（不展开、不过滤后透传）。
 *
 * ⛔ 行里没有 `user_id` / `status` / `submitted_at` / `verification_code`：
 * 前三者由 DB 默认值注入，最后一列在 A 方案恒 NULL。`source` 固定 `'settings'`。
 */
export function buildRebindDbRow(input: RebindSubmitInput, id: string): Record<string, unknown> {
  const envelope = buildSubmitEnvelope(input);
  const row: Record<string, unknown> = {
    id,
    kind: envelope.channel,
    new_value: envelope.newValue,
    verification_id: envelope.verificationId,
    verification_token_fingerprint: envelope.tokenFingerprint,
    verified_at: envelope.verifiedAt,
    key_fingerprint: envelope.keyFingerprint,
    source: 'settings',
  };
  if (envelope.oldValue !== undefined) {
    row.old_value = envelope.oldValue;
  }
  return row;
}

/** `rbq_` 前缀的请求 ID（不参与安全判定，只要碰撞概率足够低）。 */
export function newRequestId(): string {
  // 表 CHECK 要求 `^rbq_[0-9a-zA-Z]+$` —— 连字符/小数点都不合法。
  // randomUUID() 带 `-`、Math.random().toString(36) 带 `.`，必须清洗掉。
  const cryptoObj = globalThis.crypto;
  let raw: string;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    raw = cryptoObj.randomUUID();
  } else if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    raw = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    raw = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  }
  return `rbq_${raw.replace(/[^0-9a-zA-Z]/g, '')}`;
}

/** 提交前的最小格式核对：避免把明显残缺的指纹/时间写进库里污染执行器。 */
function isValidSubmission(input: RebindSubmitInput): boolean {
  return (
    (input.channel === 'email' || input.channel === 'phone') &&
    input.newValue.trim() !== '' &&
    input.verificationId.trim() !== '' &&
    /^[0-9a-f]{16}$/.test(input.tokenFingerprint) &&
    input.keyFingerprint.trim() !== '' &&
    !Number.isNaN(Date.parse(input.verifiedAt))
  );
}

/** 提交"已验证"结果落 S5：UID / 状态 / 提交时间全部由 DB 默认值注入。 */
export async function submitRebindRequest(input: RebindSubmitInput): Promise<RebindSubmitResult> {
  if (!isCloud()) {
    return { ok: false, code: 'NOT_CLOUD', message: MSG.DEMO_SUBMIT };
  }
  if (!isValidSubmission(input)) {
    return { ok: false, code: 'INVALID_INPUT', message: MSG.INVALID_SUBMIT };
  }

  const id = newRequestId();
  const row = buildRebindDbRow(input, id);
  try {
    const table = getCloudClient().database.from('rebind_requests') as unknown as RebindTable;
    /*
     * ⚠️ 必须 `insert().select()` 并验回行：PostgREST 写策略拒绝时可能**不报错但影响 0 行**。
     * 只看 `error` 会把"一条都没写进去"当成功，界面于是显示 S5、库里却什么都没有。
     */
    const result = await table.insert(row).select('id,status,submitted_at');
    const inserted = Array.isArray(result?.data) ? result.data[0] : undefined;
    if (
      result?.error ||
      inserted === undefined ||
      inserted === null ||
      typeof inserted !== 'object'
    ) {
      return { ok: false, code: 'DB_FAILED', message: MSG.DB_FAILED };
    }
    const record = inserted as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      record.status !== 'S5' ||
      typeof record.submitted_at !== 'string'
    ) {
      return { ok: false, code: 'DB_FAILED', message: MSG.DB_FAILED };
    }
    return { ok: true, requestId: record.id, status: 'S5', submittedAt: record.submitted_at };
  } catch {
    return { ok: false, code: 'DB_FAILED', message: MSG.DB_FAILED };
  }
}

/**
 * B 方案·自助即时换绑：前端验码 + 提交 S5 成功后，立即调用 `rebind_self_apply()` 自助生效。
 *
 * 安全模型在 RPC 侧（db/v10-rebind-self-apply.sql）：只能改自己的 S5 行、值必须与已验码
 * 申请行一致、24h 窗口、指纹非空、一次性幂等。这里只负责传 requestId + 已验码的新值，
 * 不传 uid / 状态 / token，也不建会话。失败一律如实上报，绝不假装"已生效"。
 */
export interface SelfApplyResult {
  ok: boolean;
  code?: string;
  message?: string;
  auditId?: string;
  status?: 'S6';
}

export async function selfApplyRebind(requestId: string, verifiedValue: string): Promise<SelfApplyResult> {
  if (!isCloud()) {
    return { ok: false, code: 'NOT_CLOUD', message: MSG.DEMO_SUBMIT };
  }
  if (requestId.trim() === '' || verifiedValue.trim() === '') {
    return { ok: false, code: 'INVALID_INPUT', message: MSG.INVALID_SUBMIT };
  }
  try {
    /*
     * SDK 的 rpc() 用 Schema['Functions'] 做类型约束，本仓未生成 DB 类型文件，
     * 故用 `as never` 收窄签名（运行时参数形状与 v10 SQL 的 function args 一致）。
     * 不要改成手写 fetch 绕过 SDK —— 那会丢 publishableKey 注入与会话管理。
     */
    const rpcArgs = { p_request_id: requestId, p_verified_value: verifiedValue } as never;
    const result = (await (getCloudClient().database.rpc as unknown as (
      fn: string,
      args: Record<string, string>,
    ) => Promise<{ data?: unknown; error?: { message?: string } }>)('rebind_self_apply', rpcArgs));
    if (result?.error) {
      return { ok: false, code: 'RPC_FAILED', message: result.error.message ?? MSG.DB_FAILED };
    }
    const data = Array.isArray(result?.data) ? result.data[0] : result?.data;
    if (data && typeof data === 'object' && (data as Record<string, unknown>).result === 'S6') {
      return { ok: true, status: 'S6', auditId: String((data as Record<string, unknown>).audit_id ?? '') };
    }
    return { ok: false, code: 'DB_FAILED', message: MSG.DB_FAILED };
  } catch {
    return { ok: false, code: 'DB_FAILED', message: MSG.DB_FAILED };
  }
}

/** 最近一次 `listMyRequests()` 的失败原因（`null` = 最近一次成功）。供 UI 就地显示，不静默。 */
let lastListError: string | null = null;

export function getLastRebindListError(): string | null {
  return lastListError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 读自己的申请：cloud 下 RLS 只放行本人的行；demo 回空数组且零联网。 */
export async function listMyRequests(): Promise<RebindRequestRow[]> {
  lastListError = null;
  if (!isCloud()) {
    return [];
  }
  try {
    const table = getCloudClient().database.from('rebind_requests') as unknown as RebindTable;
    const result = await table.select('*').order('submitted_at', { ascending: false });
    if (result?.error || !Array.isArray(result?.data)) {
      lastListError = MSG.LIST_FAILED;
      return [];
    }
    return result.data.filter(isRecord).map((row) => row as unknown as RebindRequestRow);
  } catch {
    lastListError = MSG.LIST_FAILED;
    return [];
  }
}

/**
 * 读审计明细：目前**查不到平台管理员读通道**（`platform_admins` 自证在 automation 侧，
 * 普通用户 RLS 不可读审计表）。保持显式失败，绝不返回空数组冒充"没有记录"。
 */
export async function listAuditForAdmin(_requestId: string): Promise<RebindAuditRow[]> {
  return notWired('listAuditForAdmin');
}
