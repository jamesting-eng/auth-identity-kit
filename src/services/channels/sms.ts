/**
 * 短信通道（V6-T4b）· **全仓唯一一处"会碰外部短信能力"的代码**。
 *
 * ## 为什么一个函数里同时有 send 与 verify
 *
 * §14 要求"一通道一文件、一文件一导出"。真实短信服务商的 API 形状也是**两跳**
 * （发送 + 校验，因为码的真相源在服务端，前端不能自己比）。把两者拆成两个文件，
 * 会让"补齐通道"变成改两处 —— 恰好破坏这条规范要保护的东西。
 *
 * 所以这里导出**唯一函数** `smsChannel(request)`，用 `op` 区分两个动作；
 * 将来接入真实通道时，**只替换这一个函数体**，调用方一行不改。
 * （它即 §14 外部通道台账里写的 `sendSmsCode()` 的完整载体，名字更准确地反映了
 * "send + verify 同属一个通道"这件事。）
 *
 * ## 当前实现 = stub（模拟），且它**必须自证**
 *
 * 返回值带 `provenance: 'real' | 'simulated'`（§14 原则 4：stub 必须自证）。
 * 模拟时 `devCode` 会把码**明着给出来** —— 这不是漏洞，而是"诚实"的唯一可行形态：
 * 既然没有真短信可收，就**必须**告诉演示者码是多少，否则他无法走完流程，
 * 而"悄悄放一个万能码"会让流程说谎。UI 在 `provenance === 'simulated'` 时会把它
 * 以「开发模式」标注渲染出来。
 *
 * ## ⛔ 红线：stub **只在 demo 走通**（L197 起口径修正）
 *
 * 进入函数第一件事就是问 `channelAvailability('sms')`，**只有 `simulated` 才往下走**：
 * - `simulated` → 走下面的 stub 逻辑（只有 `demo` 模式会给到这个值）；
 * - `not_provisioned` / `available` → 一律 `NOT_PROVISIONED`（本文件**只在演示环境可用**）。
 * 这条判定就是"假验证码 → 真的受保护数据可用"这条链被切断的位置。
 *
 * ## L197：生产环境的手机验证码**不经过本文件**
 *
 * `CHANNEL_PROVISIONED.sms` 已是 `true`，依据是**平台云 auth 自己提供手机验证码**
 * （`auth.sendOtp({ phone })` / `auth.verifyOtp({ phone, … })`，见
 * `services/otpService.ts` 的两条 phone 分支）—— **不是**自办短信服务商。
 * 于是 cloud 下 `channelAvailability('sms') === 'available'`，而本文件的 stub
 * 仍在非 demo 一律 `NOT_PROVISIONED`：**通道可用 ≠ stub 可用于生产**。
 */
import { channelAvailability } from '@/services/channels/availability';
import { findByCode, isSmsSupported, isValidNationalPhone } from '@/lib/countryCodes';

/** 通道动作：发码 / 校验。 */
export type SmsOp = 'send' | 'verify';

/** 通道请求（判别联合：`verify` 必须带 `code`）。 */
export type SmsRequest =
  | { op: 'send'; countryCode: string; phone: string }
  | { op: 'verify'; countryCode: string; phone: string; code: string };

/** 通道错误码（四类用户可见错误态 + 两个通道级错误）。 */
export type SmsErrorCode =
  /**
   * 通道未接入 / **本 stub 在非 demo 不可用**。
   *
   * L197 起它的含义是"当前模式下本 stub 没有资格给出答案"：cloud（已发布域名）下
   * 手机验证码由平台云 auth 提供，**不经过本文件**。
   */
  | 'NOT_PROVISIONED'
  /** 号码格式不合法（国家码不在表中 / 位数不对）。 */
  | 'INVALID_PHONE'
  /** 请求过频（重发间隔未到）。 */
  | 'RATE_LIMITED'
  /** 验证码已过期（TTL 到期，或从未发过码）。 */
  | 'CODE_EXPIRED'
  /** 验证码不匹配。 */
  | 'CODE_MISMATCH'
  /** 通道侧请求失败（将来接真实通道时用）。 */
  | 'SEND_FAILED';

/** 通道结果。 */
export type SmsResult =
  | {
      ok: true;
      op: 'send';
      /** **本次发送的真相**（stub 自证）：`simulated` = 没有真的发出短信。 */
      provenance: 'real' | 'simulated';
      /** 验证码有效期（秒）。 */
      expiresIn: number;
      /** 多久之后才能重发（秒）。 */
      resendAfter: number;
      /** ⚠️ 仅 `provenance === 'simulated'` 时存在：本次模拟的码（UI 必须显式标注后展示）。 */
      devCode?: string;
    }
  | { ok: true; op: 'verify'; provenance: 'real' | 'simulated' }
  | { ok: false; op: SmsOp; code: SmsErrorCode; message: string };

/** 验证码有效期（秒）。**平台契约里没有这个值**（我们自己的 stub 定的）。 */
export const SMS_CODE_TTL_SECONDS = 300;
/** 重发间隔（秒）。 */
export const SMS_RESEND_SECONDS = 60;

/** stub 的码存储（`e164 → { code, expiresAt, sentAt }`）。模块级 = 会话级，刷新即清。 */
interface StubRecord {
  code: string;
  expiresAt: number;
  sentAt: number;
}
const stubStore = new Map<string, StubRecord>();

/** 仅供测试：清空 stub 存储（生产代码不得调用）。 */
export function __resetSmsStubForTest(): void {
  stubStore.clear();
}

/**
 * 归一化成 E.164（国家码 + 纯数字）。
 *
 * ⚠️ **导出**是为了让 `services/otpService.ts` 的 cloud 分支用**同一套**归一化
 * （它把号码交给平台云 auth）。**不允许**在别处复制一份归一化逻辑 ——
 * 两个真相源迟早会漂。
 */
export function e164(countryCode: string, phone: string): string {
  return `${countryCode}${phone.replace(/\D/g, '')}`;
}

/**
 * 该国家码当前是否**真正开通短信通道**。单一真相源 = `lib/countryCodes.ts`
 * 的 `smsSupported`（当前仅 +86 为 true）。
 *
 * ⚠️ **必须与 {@link isValidPhone} 分开调用**：位数对 ≠ 能发码。未开通的国家码
 * 交给平台只会被 400，更糟的是 SDK 会把 `+1 2025550100` 误改写成 `+86 12025550100`。
 * 真发码路径（`otpService.ts` 调 SDK 前、`rebindService.ts` 发 fetch 前）必须先过这一闸；
 * 本文件的 stub 只在 demo 下运行，不重复拦截。
 */
export function isSmsChannelAvailable(countryCode: string): boolean {
  return isSmsSupported(countryCode);
}

/**
 * 校验号码格式：国家码必须在统一表里，且号码是**该国长度的纯数字**。
 *
 * 注意：**未开通短信的国家码也可能格式合法**（如美国号 10 位）——
 * 这里只回答"位数对不对"，"能不能发"由 {@link isSmsChannelAvailable} 回答。
 * 把两件事混成一个判断，就是把 SDK 误改写的门敞开。
 *
 * 说明：这里**不做"号码是否真实存在"的判断**（那需要运营商接口，属通道能力）。
 * 所以格式合法 ≠ 号码可用 —— 这条边界不写清楚，后人会以为校验"漏了"。
 *
 * ⚠️ **导出**理由同 {@link e164}：cloud 分支（走平台云 auth）与 demo 分支（走 stub）
 * 必须是**同一条**格式规则，否则同一个人换个模式就被拒 / 被放行。
 */
export function isValidPhone(countryCode: string, phone: string): boolean {
  return isValidNationalPhone(countryCode, phone);
}

/** 生成 6 位数字验证码（stub 用；真通道由服务端生成）。 */
function randomCode(): string {
  return String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
}

/**
 * 短信通道（**唯一导出**）。`send` 发码、`verify` 校验码。
 *
 * 调用方（`services/otpService.ts`）负责把结果翻译成业务语言；
 * 本函数只管"通道怎么说"，不管"业务怎么用"。
 */
export async function smsChannel(request: SmsRequest): Promise<SmsResult> {
  const availability = channelAvailability('sms');

  /* ⛔ 红线闸门：**只有 demo（simulated）才走本 stub**。
   *
   * L197 起 `CHANNEL_PROVISIONED.sms` 是 `true`（= 平台云 auth 提供手机验证码），所以
   * cloud 下 `availability` 会是 `'available'` —— 那**不表示**本文件是真实实现。
   * 非 demo 一律返回 `NOT_PROVISIONED`，且**不产生任何副作用**（不生成码、不写存储）。
   *
   * 为什么用 `!== 'simulated'` 而不是逐个枚举三种态：闸门必须"默认关"。
   * 将来三态若再加一档，写成白名单的闸门会**默默放行**，而这条式子会继续拦住。
   */
  if (availability !== 'simulated') {
    return {
      ok: false,
      op: request.op,
      code: 'NOT_PROVISIONED',
      message:
        '本 stub 仅用于演示环境；生产环境手机号验证码走平台云 auth（见 services/otpService.ts）。',
    };
  }

  /* ───── 以下为 stub（simulated）：仅在 demo 模式下可达 ───── */

  const { countryCode, phone } = request;
  if (!isValidPhone(countryCode, phone)) {
    return {
      ok: false,
      op: request.op,
      code: 'INVALID_PHONE',
      message: `手机号格式不正确：${countryCode} 需要 ${findByCode(countryCode)?.nationalLength ?? '?'} 位数字`,
    };
  }

  const key = e164(countryCode, phone);
  const now = Date.now();

  if (request.op === 'send') {
    const prev = stubStore.get(key);
    // 频控：距上次发送不足 `SMS_RESEND_SECONDS` 直接拒（UI 的倒计时与此同源）
    if (prev && now - prev.sentAt < SMS_RESEND_SECONDS * 1000) {
      const wait = Math.ceil((SMS_RESEND_SECONDS * 1000 - (now - prev.sentAt)) / 1000);
      return {
        ok: false,
        op: 'send',
        code: 'RATE_LIMITED',
        message: `请求过于频繁，请 ${wait} 秒后再试`,
      };
    }
    const code = randomCode();
    stubStore.set(key, {
      code,
      expiresAt: now + SMS_CODE_TTL_SECONDS * 1000,
      sentAt: now,
    });
    return {
      ok: true,
      op: 'send',
      provenance: 'simulated',
      expiresIn: SMS_CODE_TTL_SECONDS,
      resendAfter: SMS_RESEND_SECONDS,
      devCode: code,
    };
  }

  /* op === 'verify' */
  const rec = stubStore.get(key);
  // 没发过 / 已过期 → 同一个答案（不区分"没发过"与"过期"，避免泄漏"这个号有没有发过码"）
  if (!rec || now > rec.expiresAt) {
    return {
      ok: false,
      op: 'verify',
      code: 'CODE_EXPIRED',
      message: '验证码已过期，请重新发送',
    };
  }
  if (rec.code !== request.code.trim()) {
    return {
      ok: false,
      op: 'verify',
      code: 'CODE_MISMATCH',
      message: '验证码不正确',
    };
  }
  // 一次性：校验成功后立即失效（防重放）
  stubStore.delete(key);
  return { ok: true, op: 'verify', provenance: 'simulated' };
}

/*
 * ───────────────────── 真实通道在哪（L197 起） ─────────────────────
 *
 * **不在这里。** 生产环境的手机验证码由**平台云 auth** 提供：
 * `services/otpService.ts` 的 phone 分支直接调
 * `getCloudClient().auth.sendOtp({ phone })` / `auth.verifyOtp({ phone, … })`，
 * 本 stub 只服务演示环境。这也是"平台云 auth 提供该能力 ⇒
 * `CHANNEL_PROVISIONED.sms = true`"与"本文件非 demo 一律 `NOT_PROVISIONED`"
 * 这两件事可以同时成立的原因。
 *
 * ⚠️ 若将来要换成自办短信服务商，**先改 `services/otpService.ts` 的那一条分支**，
 * 再动这里的闸门 —— 顺序反了就会出现"stub 在生产可用"的窗口。
 */
