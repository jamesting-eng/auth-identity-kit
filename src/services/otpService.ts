/**
 * Requires WorkBuddy managed cloud platform; deployed on EdgeOne. Other providers untested.
 * 验证码服务（V6-T2 / **V6-T4b 按创始人口径升级**）· 邮箱 + 手机号两条通道。
 *
 * ## 口径变更（v1 · §14「一·附」）
 *
 * 旧口径是"手机号在**类型层面不可表达**"（让 `{ kind: 'phone' }` 编译不过）。
 * 创始人把它推翻了：**「假的就用假的，但我们的功能要做成真的」** —— 那等于"能力先不做"，
 * 而他要的是"功能先做全，只有通道可以是假的"。
 *
 * 所以现在的分工是：
 *
 * | 层 | 谁负责 | 现在的做法 |
 * |---|---|---|
 * | **功能面**（业务语言） | 本文件 | 两条通道都**完整**：发码 / 校验 / 有效期 / 重发间隔 / 四类错误码 |
 * | **通道面**（外部依赖） | `cloud` → **平台云 auth**（两条通道都是）；`demo` → `services/channels/sms.ts`（stub） | 手机号的真实发码/验码在 cloud 下**不经过** stub |
 * | **三态可用性** | `services/channels/availability.ts` | `available` / `simulated` / `not_provisioned` |
 *
 * ## L197：手机号验证码改走**平台云 auth**（不再需要有自办短信服务商）
 *
 * | 模式 | 手机号发码 / 验码走哪 | `provenance` | 会话 |
 * |---|---|---|---|
 * | `cloud` | `getCloudClient().auth.sendOtp({ phone })` / `auth.verifyOtp({ phone, … })` | `'real'` | **建立**（`setCloudAuthState`） |
 * | `demo` | `channels/sms.ts` 的 stub | `'simulated'` | **不建立**（`user: null`） |
 *
 * 类型层保留下来的技巧**方向反过来了**（§14 原话）：
 * 从"**证明做不到**"改为"**证明没说谎**" —— 发码结果的 `provenance: 'real' | 'simulated'`
 * 是**必需字段**，所以"我发了一条真短信"这句话在 stub 里仍然**写不出来**。
 *
 * ## 三条仍然守着的边界
 *
 * 1. **stub 绝不铸造生产会话**：手机号通道在 `cloud` 下**不经过 stub**（见上表），
 *    stub 自己也在 `services/channels/sms.ts` 的门里非 demo 一律 `NOT_PROVISIONED`，
 *    所以"假验证码 → 真的受保护数据可用"这条链在生产环境上**断在第一环**。
 * 2. **demo 下邮箱仍不发真码**（返回 `DEMO_MODE`）：本地演示门不校验凭据，
 *    给它发真码没有意义（且本地域名没有 Auth Origin）。手机号在 demo 下走 stub。
 * 3. **不猜上游**：`isExistingUser` 由发码时的上游判定带出，本文件不推断。
 */
import type { AuthUser } from '@/lib/session';
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import { setCloudAuthState } from '@/lib/auth';
import { isSmsSupported } from '@/lib/countryCodes';
import {
  SMS_RESEND_SECONDS,
  e164,
  isValidPhone,
  smsChannel,
  type SmsErrorCode,
} from '@/services/channels/sms';

/** 通道类型（与 `OtpTarget.kind` 同域）。 */
export type OtpChannel = 'email' | 'phone';

/**
 * 发码目标。**两条通道都是完整功能**（V6-T4b 起手机号不再被排除）。
 *
 * 手机号必须带 `countryCode`（国家码是格式校验的一部分，不是可选的展示字段）。
 */
export type OtpTarget =
  | { kind: 'email'; value: string }
  | { kind: 'phone'; countryCode: string; value: string };

/**
 * 发码 / 验码的失败码。
 *
 * `NOT_PROVISIONED` / `INVALID_PHONE` / `RATE_LIMITED` / `CODE_EXPIRED` / `CODE_MISMATCH`
 * 是 V6-T4b 新增的**用户可见错误态**（§14 要求"四类错误态"全做真）。
 */
export type OtpErrorCode =
  /** 该通道平台未开放（保留：给"通道被平台明确排除"这一类用的兜底）。 */
  | 'CHANNEL_NOT_AVAILABLE'
  /**
   * 通道未接入 / **stub 在非 demo 不可用**。
   *
   * ⚠️ L197 起它**不再是**"生产环境下手机号的答案"：cloud 下手机验证码走平台云 auth
   * （`provenance: 'real'`）。现在能落到这里的只有"有人绕过 UI 直调 demo 专用 stub"。
   */
  | 'NOT_PROVISIONED'
  /** 演示模式：邮箱通道不发真实验证码。 */
  | 'DEMO_MODE'
  /** 手机号格式不合法。 */
  | 'INVALID_PHONE'
  /**
   * 国家码格式合法、位数也对，但该国家/地区**尚未开通短信验证**（当前仅 +86）。
   *
   * 在调 SDK 之前由本层拦下：平台只收 +86，而 SDK 的 normalizePhone 会把
   * `+1 2025550100` 误改写成 `+86 12025550100`（绝不能让它发生）。
   */
  | 'COUNTRY_NOT_SUPPORTED'
  /** 请求过频（重发间隔未到）。 */
  | 'RATE_LIMITED'
  /** 验证码已过期 / 未发过。 */
  | 'CODE_EXPIRED'
  /** 验证码不匹配。 */
  | 'CODE_MISMATCH'
  /** 发码请求失败（网络 / 上游拒绝）。 */
  | 'SEND_FAILED'
  /**
   * 本次发码**没能带回继续验证所需的凭据**（L199 留下的兜底分流）。
   *
   * 语义与 `SEND_FAILED` 不同：验证邮件**可能已经投递**，只是本次响应没有带回
   * verificationId，本页因此无法完成验证。所以对外不能说"发码失败"（与事实相反，
   * 会诱发反复重发），而要如实告知"邮件已发出、请重新获取验证码后再试"。
   *
   * 去掉 `emailRedirectTo` 后平台正常走验证码邮件、这条已不再由常规路径触发；
   * 保留它只是为了平台偶发抽风时仍如实呈现，不把"没拿到凭据"伪装成成功。
   *
   * ⚠️ 这只是**呈现层**的分流：成功路径一行未改，凭据回来时照旧 `ok: true`。
   */
  | 'EMAIL_VERIFICATION_UNAVAILABLE'
  /**
   * 邮箱换绑时目标邮箱已被其他 UID 注册；发码阶段就拦下，不返回 challenge。
   * 与 `SEND_FAILED` 区分：不是网络/上游故障，是明确的数据完整性拒绝，用户需换邮箱。
   */
  | 'EMAIL_TAKEN'
  /**
   * 手机号换绑时目标号码已被其他 UID 注册；发码阶段就拦下，不返回 challenge。
   * 与 `EMAIL_TAKEN` 对称；两条通道的 is_user:true 回执都触发占用守卫。
   */
  | 'PHONE_TAKEN'
  /** 验码失败（码错 / 过期 / 上游拒绝）。 */
  | 'VERIFY_FAILED';

/**
 * 发码成功。
 *
 * ⚠️ `provenance` 是**必需**字段（stub 自证）：取 `'simulated'` 表示**没有真的发出**，
 * UI **必须**据此显示「开发模式：未真实发送」标注。省略它编译不过，
 * 这正是"把'证明做不到'改成'证明没说谎'"的落法。
 *
 * ⚠️ `resendAfter` 也是必需：倒计时与频控是同一件事，UI 不得自己编一个数字。
 */
export interface OtpSendSuccess {
  ok: true;
  channel: OtpChannel;
  /** 提示值不是平台契约（平台不回传有效期）；UI **不得**当作精确契约展示。 */
  expiresIn: number;
  /** 多久后可重发（秒）。与通道层的频控窗口**同源**。 */
  resendAfter: number;
  /** 本次发送的真相。`simulated` = 未真实发出（UI 必须标注）。 */
  provenance: 'real' | 'simulated';
  /**
   * 上游发码凭据。**必须回传**，否则验码那一步无从下手。
   *
   * cloud：`verificationId` 是平台云 auth 真发的凭据（手机号与邮箱同一个字段名）。
   * demo（手机号 stub）：没有上游凭据，用 `sim-<e164>` 作为本地的交互句柄
   * （它不是任何凭据，只是把"这一次发码"和"这一次验码"对上）。
   */
  challenge: { verificationId: string; isExistingUser: boolean };
  /**
   * ⚠️ 仅 `provenance === 'simulated'` 时存在：本次模拟的验证码。
   *
   * 为什么敢把码给出来：没有真短信可收时，**必须**让演示者拿到码，否则他走不完流程；
   * 而"悄悄放一个万能码"才是真的在说谎。UI 会把它渲染在「开发模式」标注之下。
   */
  devCode?: string;
  /** 演示/调试用的补充说明（可选）。 */
  devHint?: string;
}

/** 发码失败。 */
export interface OtpSendFailure {
  ok: false;
  code: OtpErrorCode;
  message: string;
}

export type OtpSendResult = OtpSendSuccess | OtpSendFailure;

/**
 * 验码输入（判别联合：两条通道的字段不同，写错编译不过）。
 *
 * T02：`password?` 只在**验码**那一步透传（发码的 `sendOtp` 没有该字段）。平台按
 * `isExistingUser` 分流——新用户 signUp 会用它设密码，老用户 signIn 忽略它。
 * 不传时 SDK 收到 `undefined`，既有 OTP 登录行为不变。
 */
export type OtpVerifyInput =
  | {
      kind: 'email';
      email: string;
      token: string;
      isExistingUser: boolean;
      verificationId: string;
      password?: string;
    }
  | {
      kind: 'phone';
      countryCode: string;
      phone: string;
      token: string;
      isExistingUser: boolean;
      verificationId: string;
      password?: string;
    };

/**
 * 验码结果。
 *
 * ⚠️ `user: AuthUser | null` 是**刻意的**：`user === null` 只出现在**手机号 + demo**
 * （stub）这一种组合上 —— 那是**"演示身份"**（`provenance: 'simulated'`），
 * **不是**真实租户身份。UI 必须按 `provenance` 分流：`'simulated'` 时只进演示环境，
 * 不得声称已登录真实账号。
 *
 * cloud 下（邮箱 & 手机号都是真通道）`user` 一定非 null，`provenance` 为 `'real'`。
 */
export type OtpVerifyResult =
  | {
      ok: true;
      user: AuthUser | null;
      isExistingUser: boolean;
      provenance: 'real' | 'simulated';
      channel: OtpChannel;
    }
  | { ok: false; code: OtpErrorCode; message: string };

/**
 * 通道未开放的**权威文案**（保留常量名以免打断既有引用）。
 *
 * ⚠️ 措辞在 L197 改过：**手机号通道已由平台云 auth 提供**，所以这句不能再点名
 * "短信通道暂未开放"（那是假话）。现在它是**通道级通用**文案，由
 * `availability.ts` 的 `CHANNEL_NOTICE.not_provisioned` 统一给出（UI 应优先消费它，
 * 本常量只是那套文案的一个稳定别名）。
 */
export const CHANNEL_NOT_AVAILABLE_MESSAGE = '该通道暂未开放（平台未提供该能力，功能已就绪）';

/**
 * 国家码未开通短信的**权威文案**（简体原文作 key，en/tw 已在两本词典登记）。
 *
 * ⚠️ 这不是"格式错"：号码位数可能完全合法，只是该国家/地区当前没接线。
 * 文案明确给出唯一可用路径（中国大陆 +86），不把用户引到必然 400 的路上。
 */
export const COUNTRY_NOT_SUPPORTED_MESSAGE =
  '该国家/地区暂未开通短信验证，请使用中国大陆 +86 手机号。';

/**
 * 验证码有效期提示值（秒）。**平台不回传该值** —— 它只是 UI 量级参考。
 *
 * 邮箱通道与 cloud 下的手机号通道都用它；demo 下的手机号通道由通道层
 * （`SMS_CODE_TTL_SECONDS`）说了算。
 */
export const OTP_TTL_HINT_SECONDS = 300;

/** 邮箱通道的重发间隔（秒）。平台没有这个概念，是我们给 UI 的一个合理值。 */
export const EMAIL_RESEND_SECONDS = 60;

/** 把通道错误码翻译成业务错误码（两张码表一一对应，不合并：它们是不同层的词汇）。 */
function fromSmsError(code: SmsErrorCode): OtpErrorCode {
  switch (code) {
    case 'NOT_PROVISIONED':
      return 'NOT_PROVISIONED';
    case 'INVALID_PHONE':
      return 'INVALID_PHONE';
    case 'RATE_LIMITED':
      return 'RATE_LIMITED';
    case 'CODE_EXPIRED':
      return 'CODE_EXPIRED';
    case 'CODE_MISMATCH':
      return 'CODE_MISMATCH';
    case 'SEND_FAILED':
    default:
      return 'SEND_FAILED';
  }
}

/**
 * 发送验证码（两条通道的**唯一入口**）。
 *
 * - 邮箱：`demo` → `DEMO_MODE`（本地演示门不校验凭据）；`cloud` → Auth 的 `sendOtp`。
 *   **不传 `emailRedirectTo`**：平台因此走「验证码邮件」而非「确认邮件链接」，才会回传
 *   `verificationId` / `isExistingUser`；用户在本页输码即可完成验证（旧链接换不到会话）。
 *   有一类响应（已投递、但没带回继续验证所需凭据）按 `EMAIL_VERIFICATION_UNAVAILABLE`
 *   如实呈现，其余失败仍是 `SEND_FAILED`；凭据正常返回时与以前完全一致。
 * - 手机号（L197）：
 *   - `cloud` → **平台云 auth** 的 `sendOtp({ phone })`（`provenance: 'real'`）；
 *     **不经过** `channels/sms.ts` 的 stub。
 *   - `demo` → `channels/sms.ts` 的 stub（`provenance: 'simulated'` + `devCode`），
 *     **不联网**。
 *
 * ⚠️ 本函数**不产生会话**（两条通道都是）。拿它当登录结果是错的。
 */
export async function sendOtp(target: OtpTarget): Promise<OtpSendResult> {
  if (target.kind === 'phone') {
    /* ── cloud：走平台云 auth（L197）。号码格式与归一化复用通道层的**同一套**规则 ── */
    if (isCloud()) {
      /* ⛔ 国家码硬闸口（必须先于下方 SDK 调用）：
       * 平台只收 +86，SDK 的 normalizePhone 会把 `+1 2025550100`（去非数字 11 位、1 开头）
       * 误改写成 `+86 12025550100`。未开通国家码在此直接返回，号码绝不交给平台。 */
      if (!isSmsSupported(target.countryCode)) {
        return {
          ok: false,
          code: 'COUNTRY_NOT_SUPPORTED',
          message: COUNTRY_NOT_SUPPORTED_MESSAGE,
        };
      }
      if (!isValidPhone(target.countryCode, target.value)) {
        return {
          ok: false,
          code: 'INVALID_PHONE',
          message: `手机号格式不正确：${target.countryCode} 号码位数不符（请填写带国家码的完整手机号）`,
        };
      }
      const { data, error } = await getCloudClient().auth.sendOtp({
        phone: e164(target.countryCode, target.value),
      });
      if (error || !data) {
        return {
          ok: false,
          code: 'SEND_FAILED',
          message: error?.message ?? '发码失败：上游未返回凭据',
        };
      }
      return {
        ok: true,
        channel: 'phone',
        // 平台不回传有效期 —— 这只是 UI 量级参考（与邮箱通道同一个常量）
        expiresIn: OTP_TTL_HINT_SECONDS,
        // 频控窗口与通道层的演示实现**同源**，UI 不得自己另编一个数字
        resendAfter: SMS_RESEND_SECONDS,
        // 手机号在 cloud 下是真的由平台发出去的（不是 stub）
        provenance: 'real',
        challenge: { verificationId: data.verificationId, isExistingUser: data.isExistingUser },
      };
    }

    /* ── demo：本地 stub，不联网、如实自证 simulated ── */
    const res = await smsChannel({
      op: 'send',
      countryCode: target.countryCode,
      phone: target.value,
    });
    if (!res.ok) {
      return { ok: false, code: fromSmsError(res.code), message: res.message };
    }
    if (res.op !== 'send') {
      // 通道层不该在这里回 verify（内部契约破裂时如实报错，不猜）
      return { ok: false, code: 'SEND_FAILED', message: '通道返回了非预期的动作（内部契约破裂）' };
    }
    return {
      ok: true,
      channel: 'phone',
      expiresIn: res.expiresIn,
      resendAfter: res.resendAfter,
      // stub 自证：这个值直接来自通道层，本层**不得**改写（改写就是撒谎）
      provenance: res.provenance,
      challenge: {
        // 通道没有上游 verificationId（stub 是本地的），用本地句柄把两次调用对上
        verificationId: `sim-${target.countryCode}${target.value.replace(/\D/g, '')}`,
        // demo 下没有真实账号体系，无法判定"是否已注册" → 如实给 false，
        // 调用方（登录页/注册页）按自己的场景用，不去"猜一个更像真的"值
        isExistingUser: false,
      },
      ...(res.devCode ? { devCode: res.devCode } : {}),
    };
  }

  if (!isCloud()) {
    return {
      ok: false,
      code: 'DEMO_MODE',
      message: '演示模式不发送真实验证码：本地登录走演示门，注册走真实域名环境。',
    };
  }
  // 只传 email：带 `emailRedirectTo` 时平台改走「确认邮件链接」流程，不再回 verificationId，
  // 页面内也就无从验码（L199 那次探测的真相）。不带时平台发 6 位验证码邮件并回传凭据，
  // 这正是登录页「填码 → verifyOtp → 会话」这条真路径的前提。
  const { data, error } = await getCloudClient().auth.sendOtp({ email: target.value });
  if (error || !data) {
    // 有一类响应是「邮件投递已完成，但本次没有带回继续验证所需的凭据」。
    // 此时说"发码失败"是假话：用户会反复点发送、收到多封用不上的邮件。
    // 因此单独分流 —— 对外只讲事实（邮件已发出）+ 下一步（重新获取验证码），
    // 不写内部原因；其余错误仍按 SEND_FAILED 原样带出上游 message。
    const upstreamMessage = error?.message ?? '';
    if (upstreamMessage.includes('no verification_id')) {
      return {
        ok: false,
        code: 'EMAIL_VERIFICATION_UNAVAILABLE',
        // ⚠️ 常规路径已改为验证码邮件、本页**能**输码；这条只是平台偶发抽风时的兜底。
        // 不再引导"点邮件链接"（那条换不到会话），如实说这次没验成、让他重取验证码。
        message:
          '验证邮件已发出，但本次没能完成验证，请重新获取验证码后再试；仍然收不到时可改用手机号验证码登录。',
      };
    }
    return {
      ok: false,
      code: 'SEND_FAILED',
      message: error?.message ?? '发码失败：上游未返回凭据',
    };
  }
  return {
    ok: true,
    channel: 'email',
    expiresIn: OTP_TTL_HINT_SECONDS,
    resendAfter: EMAIL_RESEND_SECONDS,
    // 邮箱通道在 cloud 下是真的走 Auth 发出去的
    provenance: 'real',
    challenge: { verificationId: data.verificationId, isExistingUser: data.isExistingUser },
  };
}

/**
 * 校验验证码。
 *
 * - 邮箱：`cloud` 走 Auth 的 `verifyOtp`，成功后把身份写进 `lib/auth.ts` 的内存快照
 *   （使同步的 `isAuthed()` 立刻为真）。
 * - 手机号：
 *   - `cloud`（L197）→ 平台云 auth 的 `verifyOtp({ phone, … })`，成功后**建立会话**
 *     （`provenance: 'real'`，`user` 非 null）；
 *   - `demo` → `channels/sms.ts` 的 stub。⚠️ 通过后**不建立会话**（`user: null`，
 *     `provenance: 'simulated'`）—— 红线：stub 不得铸造生产会话。
 *
 * 刻意**不做**"先试登录失败再试注册"的兜底（SDK 文档明确否掉该写法）。
 */
export async function verifyOtp(input: OtpVerifyInput): Promise<OtpVerifyResult> {
  if (input.kind === 'phone') {
    /* ── cloud：平台云 auth 换会话（L197） ── */
    if (isCloud()) {
      /* ⛔ 国家码硬闸口（必须先于下方 SDK 调用）：与 sendOtp 同一条规则、同一个真相源。
       * 验码路径同样会把号码交给 SDK；若发码时被绕开，这里必须再拦一次。 */
      if (!isSmsSupported(input.countryCode)) {
        return {
          ok: false,
          code: 'COUNTRY_NOT_SUPPORTED',
          message: COUNTRY_NOT_SUPPORTED_MESSAGE,
        };
      }
      if (!isValidPhone(input.countryCode, input.phone)) {
        return {
          ok: false,
          code: 'INVALID_PHONE',
          message: `手机号格式不正确：${input.countryCode} 号码位数不符（请填写带国家码的完整手机号）`,
        };
      }
      const { data, error } = await getCloudClient().auth.verifyOtp({
        verificationId: input.verificationId,
        token: input.token,
        // ⚠️ 必须与发码时**同一个**标识：上游按它换会话
        phone: e164(input.countryCode, input.phone),
        isExistingUser: input.isExistingUser,
        // T02：新用户验码顺带设密码；老用户上游会忽略此字段
        password: input.password,
      });
      if (error || !data) {
        return {
          ok: false,
          code: 'VERIFY_FAILED',
          message: error?.message ?? '验码失败：未取得会话',
        };
      }
      // 身份投影只有 id / email（`AuthUser` 没有 phone 字段 —— §14 判断 3：身份真相源在
      // Auth，别在投影里加字段）。纯手机号账号的 email 可能为空，投影如实给空串。
      const user: AuthUser = { id: data.user.id, email: data.user.email ?? '' };
      setCloudAuthState(user);
      return {
        ok: true,
        user,
        isExistingUser: input.isExistingUser,
        provenance: 'real',
        channel: 'phone',
      };
    }

    /* ── demo：本地 stub，通过后**不建立会话** ── */
    const res = await smsChannel({
      op: 'verify',
      countryCode: input.countryCode,
      phone: input.phone,
      code: input.token,
    });
    if (!res.ok) {
      return { ok: false, code: fromSmsError(res.code), message: res.message };
    }
    if (res.op !== 'verify') {
      return { ok: false, code: 'VERIFY_FAILED', message: '通道返回了非预期的动作（内部契约破裂）' };
    }
    // ⚠️ 这里**刻意不调用 setCloudAuthState**：demo 下走的是 stub，
    // 而"演示身份"不该冒充真实会话（§14 红线）。返回 user: null 让 UI 无从误判。
    return {
      ok: true,
      user: null,
      isExistingUser: input.isExistingUser,
      provenance: res.provenance,
      channel: 'phone',
    };
  }

  if (!isCloud()) {
    return { ok: false, code: 'DEMO_MODE', message: '演示模式不支持真实验码。' };
  }
  const { data, error } = await getCloudClient().auth.verifyOtp({
    verificationId: input.verificationId,
    token: input.token,
    email: input.email,
    isExistingUser: input.isExistingUser,
    // T02：新用户验码顺带设密码；老用户上游会忽略此字段
    password: input.password,
  });
  if (error || !data) {
    return {
      ok: false,
      code: 'VERIFY_FAILED',
      message: error?.message ?? '验码失败：未取得会话',
    };
  }
  const user: AuthUser = { id: data.user.id, email: data.user.email ?? input.email };
  setCloudAuthState(user);
  return {
    ok: true,
    user,
    isExistingUser: input.isExistingUser,
    provenance: 'real',
    channel: 'email',
  };
}
