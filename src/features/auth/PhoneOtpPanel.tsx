/**
 * 手机号验证码面板（V6-T4c）· 登录与注册**共用**的手机号全流程。
 *
 * ## 它做完了哪些"功能面"（§14 原则 1：功能全真做）
 *
 * 国家码 → 号码格式校验 → 发送 → **倒计时** → **重发** → 6 位数字输入与校验 →
 * **四类错误态**（号格式错 / 请求过频 / 码过期 / 码错）→ 成功回调。
 * 一条都不少，且全部可在 `demo` 模式下**真的走一遍**。
 *
 * ## 它按三态渲染（§14 原则 3：诚实）
 *
 * | 三态 | 渲染 |
 * |---|---|
 * | `simulated`（demo） | 表单可用 + 显式「开发模式：未真实发送」标注 + 发码后**把模拟码显示出来** |
 * | `not_provisioned` | 表单**可见但禁用** + 「暂未开放」+ "缺什么"的说明（**不隐藏入口**） |
 * | `available`（L197 起 cloud 的手机号就是这一态） | 正常表单，真通道 = 平台云 auth |
 *
 * ⛔ **`not_provisioned` 时【禁止】用条件渲染把入口藏起来** ——
 * "未接入就整个不渲染"是最容易把原则 1（功能全真做）悄悄违反掉的方式，
 * 而且**它不会让任何测试变红**。所以本组件**永远渲染**三个输入 + 两个按钮，
 * 未接入时把交互元素置为 `disabled` + `aria-disabled`，并挂上「暂未开放」标注。
 * `PhoneOtpPanel.test.tsx` 断言 2 把"可见 + 禁用 + 有标注"三件事逐条钉住。
 *
 * ⚠️ 两条容易写错的细节：
 *
 * 1. **倒计时的秒数来自通道返回的 `resendAfter`，不是页面上写的 60** ——
 *    频控的真相源在通道层；UI 自己编一个数字，改通道参数时就会两边不一致。
 * 2. **`provenance` 必须原样传给父级**：父级据此决定"进演示环境"还是"进真实会话"。
 *    本组件**不建立会话**（那是 `otpService` 与父级的事），它只负责"这一跳走通了"。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { sendOtp, verifyOtp, type OtpErrorCode } from '@/services/otpService';
import {
  CHANNEL_MISSING,
  CHANNEL_NOTICE,
  channelAvailability,
} from '@/services/channels/availability';
import { cn } from '@/lib/cn';
import { useLang } from '@/i18n/lang';
import { COUNTRY_CODES, findByIso, isSmsSupported } from '@/lib/countryCodes';
import { CountryCodeSelect } from '@/ui/CountryCodeSelect';

/** 校验通过后交给父级的信息。 */
export interface PhoneVerifiedPayload {
  countryCode: string;
  phone: string;
  token: string;
  verificationId: string;
  /** 本次通道的真相：`simulated` = 走的是 stub（父级不得据此建立真实会话）。 */
  provenance: 'real' | 'simulated';
  /**
   * 发码时**上游给出的**判定（`true` = 这个号已注册过）。
   *
   * ⚠️ 必须原样传下去，父级据此决定"这是登录还是注册"。写死 `false` 会让已注册用户
   * 在真通道下被当成新用户走注册（L197 修的那个 bug）—— demo 下它如实为 `false`
   * （本地没有账号体系，不猜）。
   */
  isExistingUser: boolean;
}

interface PhoneOtpPanelProps {
  /** 校验通过。**父级负责后续动作**（demo 进演示环境 / 真实会话）。 */
  onVerified: (payload: PhoneVerifiedPayload) => void;
  /** 按钮文案（登录 / 注册不同）。 */
  submitLabel?: string;
  /** 父级是否正忙（提交组织信息等）。 */
  busy?: boolean;
  /**
   * 条款闸口是否放行。父级传 `cloud ? acceptTerms : true`：只在 cloud 下拦，demo 维持原样。
   * 未放行时按钮仍可点击，点下由 {@link onTermsBlocked} 给提示+高亮，不发码不验码。
   */
  termsAgreed?: boolean;
  /** 未同意条款点发码/验码时回调父级（写 termsWarn + 错误文案）；本组件只负责拦截。 */
  onTermsBlocked?: () => void;
  /**
   * 密码连续输错达到阈值（5 次）时由 LoginPage 传入（与邮箱侧 InlineOtpPanel 一视同仁）：
   * 顶部渲染账号安全提示，引导「先用验证码登录，并尽快设置密码」。
   *
   * ⚠️ 纯文字、**不给跳转按钮**：此时用户尚未登录，`/app/profile` 会被 RequireAuth 打回；
   * 手机号账号没有邮箱，跳 `/forgot-password` 会造出一个收不到码的死按钮。
   * 横幅下方就是发码/验码表单，登录后由 PhoneSecurityGuide 引导绑邮箱再设密码。
   */
  forceResetHint?: boolean;
}

export function PhoneOtpPanel({
  onVerified,
  submitLabel = '验证并登录',
  busy = false,
  termsAgreed = true,
  onTermsBlocked,
  forceResetHint = false,
}: PhoneOtpPanelProps) {
  const { t } = useLang();
  const availability = channelAvailability('sms');
  const notice = CHANNEL_NOTICE[availability];
  /** 未接入时**禁用但可见**（隐藏入口会让后人以为功能没做）。 */
  const blocked = availability === 'not_provisioned';

  /** ISO 而非拨号码：美/加同为 +1，用 ISO 才能保证选中的那面国旗不被改回美国。 */
  const [countryIso, setCountryIso] = useState<string>(COUNTRY_CODES[0].iso);
  const selectedCountry = findByIso(countryIso) ?? COUNTRY_CODES[0];
  const countryCode = selectedCountry.code;
  const smsUnsupportedMsg = t(
    '该国家/地区暂未开通短信验证，请选择中国大陆 +86',
    'SMS verification is not available for this country/region. Please select Chinese mainland +86.',
    '該國家/地區暫未開通簡訊驗證，請選擇中國大陸 +86。',
  );
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [errorCode, setErrorCode] = useState<OtpErrorCode | null>(null);
  const [countdown, setCountdown] = useState(0);
  /** 发码成功后拿到的通道信息（`devCode` 只在 `simulated` 下存在）。 */
  const [sent, setSent] = useState<{
    verificationId: string;
    provenance: 'real' | 'simulated';
    /** ⚠️ 上游判定必须**存下来**并原样带到验码那一步（写死 false 是 L197 修的真 bug）。 */
    isExistingUser: boolean;
    devCode?: string;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* 倒计时：一次 setTimeout 递减一格（比 setInterval 更容易在卸载时清干净）。 */
  useEffect(() => {
    if (countdown <= 0) return;
    timer.current = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [countdown]);

  /** 只保留数字：粘贴带空格 / 横线的号码也应当是合法的（归一化在通道层做第二次）。 */
  const digitsOnly = (v: string) => v.replace(/\D/g, '');

  const fail = (code: OtpErrorCode, message: string) => {
    setErrorCode(code);
    setErrorMsg(message);
  };

  const clearError = () => {
    setErrorCode(null);
    setErrorMsg('');
  };

  const doSend = useCallback(async () => {
    // 防呆：按钮不禁用，未勾条款点下发码 → 提示 + 高亮（父级负责），本组件不发码。
    if (!termsAgreed) {
      onTermsBlocked?.();
      return;
    }
    if (blocked) {
      // 双保险：即使有人把按钮的 disabled 去掉，也走不通（真正的闸门在通道层）
      fail('NOT_PROVISIONED', t(notice.label));
      return;
    }
    // ⛔ 国家码闸门：只有 +86 真能发码。非 +86 绝不调用 sendOtp / 不把号码交给 SDK
    // （SDK 的归一化会把 +1 号码误改写成 +86），只给"暂未开通"提示。
    if (!isSmsSupported(countryCode)) {
      fail('INVALID_PHONE', smsUnsupportedMsg);
      return;
    }
    if (digitsOnly(phone).length === 0) {
      fail('INVALID_PHONE', t('请填写手机号', 'Enter your phone number', '請填寫手機號'));
      return;
    }
    setSending(true);
    clearError();
    const res = await sendOtp({ kind: 'phone', countryCode, value: phone });
    setSending(false);
    if (!res.ok) {
      fail(res.code, t(res.message));
      return;
    }
    setSent({
      verificationId: res.challenge.verificationId,
      provenance: res.provenance,
      isExistingUser: res.challenge.isExistingUser,
      ...(res.devCode ? { devCode: res.devCode } : {}),
    });
    // ⚠️ 倒计时用通道给的 `resendAfter`（频控真相源），不是页面上写死的数字
    setCountdown(res.resendAfter);
    setStep('code');
  }, [blocked, countryCode, notice.label, phone, smsUnsupportedMsg, t, termsAgreed, onTermsBlocked]);

  const doVerify = async () => {
    // 防呆：按钮不禁用，未勾条款点下验码 → 提示 + 高亮（父级负责），本组件不验码。
    if (!termsAgreed) {
      onTermsBlocked?.();
      return;
    }
    if (!sent) return;
    // 校验位：6 位纯数字（不是"非空就算"）
    if (!/^\d{6}$/.test(code)) {
      fail('CODE_MISMATCH', t('请输入 6 位数字验证码', 'Enter the 6-digit verification code', '請輸入 6 位數字驗證碼'));
      return;
    }
    setSending(true);
    clearError();
    const res = await verifyOtp({
      kind: 'phone',
      countryCode,
      phone,
      token: code,
      // ⚠️ 用发码时上游给的判定，**不写死**：真通道下写死 false 会把已注册用户当成注册
      isExistingUser: sent.isExistingUser,
      verificationId: sent.verificationId,
    });
    setSending(false);
    if (!res.ok) {
      fail(res.code, t(res.message));
      return;
    }
    onVerified({
      countryCode,
      phone: digitsOnly(phone),
      token: code,
      verificationId: sent.verificationId,
      provenance: res.provenance,
      isExistingUser: res.isExistingUser,
    });
  };

  return (
    <div data-testid="phone-otp-panel">
      {/*
        账号安全提醒（与邮箱验码横幅一视同仁）：纯文字、无跳转按钮。
        此时用户未登录，`/app/profile` 会被 RequireAuth 打回；手机号账号无邮箱，
        跳 `/forgot-password` 收不到码 —— 绝不给点了没用的按钮。
        文案本身已是行动指引：先用下方表单验证码登录，登录后由 PhoneSecurityGuide 引导绑邮箱设密码。
      */}
      {forceResetHint ? (
        <div
          className="mb-3 rounded-lg border border-warning/40 bg-warning/10 p-3"
          data-testid="phone-otp-force-reset-hint"
        >
          <p className="text-xs font-medium text-warning-hover">
            {t(
              '密码连错多次，请改用验证码登录',
              'Too many wrong passwords — sign in with a code.',
              '密碼連錯多次，請改用驗證碼登入',
            )}
          </p>
          <p className="mt-1 text-xs text-text-secondary">
            {t(
              '这是账号安全提醒，不需要更换手机号。',
              "This is a security reminder — you don't need to change your phone number.",
              '這是帳號安全提醒，不需要更換手機號。',
            )}
          </p>
        </div>
      ) : null}

      {/* 三态标注：simulated / not_provisioned 都必须显式 */}
      {availability !== 'available' ? (
        <div
          className={cn(
            'mb-3 rounded-lg px-3 py-2 text-xs',
            blocked ? 'bg-bg-hover text-text-tertiary' : 'bg-warning/10 text-text-secondary',
          )}
          data-testid="channel-notice"
        >
          <span className="font-medium">{t(notice.label)}</span>
          <span className="block mt-0.5">
            {blocked
              ? `${t(notice.detail)}${t('缺少：', ' Missing: ', '缺少：')}${t(CHANNEL_MISSING.sms)}`
              : t(notice.detail)}
          </span>
        </div>
      ) : null}

      {/* 区号窄下拉 + 手机号同一行：16 国/地区全带国旗；非 +86 明确标「暂未开通」，点了只给提示不发码 */}
      <div className="mb-1 flex items-center gap-2">
        <div className="w-24 flex-shrink-0">
          <CountryCodeSelect
            value={countryIso}
            onChange={(iso) => {
              setCountryIso(iso);
              clearError();
              if (!isSmsSupported(findByIso(iso)?.code ?? '')) fail('INVALID_PHONE', smsUnsupportedMsg);
            }}
            testId="phone-country"
            flagTestId="phone-country-flag"
            disabled={blocked || step === 'code'}
            ariaLabel={t('国家 / 地区', 'Country / Region', '國家 / 地區')}
          />
        </div>
        <input
          id="phone-number"
          type="text"
          inputMode="numeric"
          autoComplete="tel"
          aria-label={t('手机号', 'Phone Number', '手機號')}
          value={phone}
          disabled={blocked || step === 'code'}
          aria-disabled={blocked || undefined}
          onChange={(e) => {
            setPhone(e.target.value);
            clearError();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && step === 'phone') void doSend();
          }}
          placeholder="13800000000"
          className={cn('flex-1', errorCode === 'INVALID_PHONE' && 'border-danger')}
          aria-invalid={errorCode === 'INVALID_PHONE' || undefined}
        />
      </div>

      {step === 'code' ? (
        <>
          <label className="block text-sm text-text-secondary mb-1 mt-3" htmlFor="phone-code">
            {t('短信验证码', 'SMS verification code', '簡訊驗證碼')}
          </label>
          <input
            id="phone-code"
            type="text"
            inputMode="numeric"
            maxLength={6}
            value={code}
            disabled={blocked}
            aria-disabled={blocked || undefined}
            onChange={(e) => {
              setCode(digitsOnly(e.target.value).slice(0, 6));
              clearError();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void doVerify();
            }}
            placeholder={t('6 位数字', '6 digits', '6 位數字')}
            className={cn('mb-1', errorCode && errorCode !== 'INVALID_PHONE' && 'border-danger')}
            aria-invalid={Boolean(errorCode) || undefined}
          />
          <p className="text-xs text-text-tertiary mb-1">
            {t('验证码已发送至 ', 'Verification code sent to ', '驗證碼已傳送至 ')}
            {countryCode} {digitsOnly(phone)}
          </p>

          {/* ⚠️ 模拟通道下把码**明着给出来**：没有真短信可收时，这是唯一诚实的做法 */}
          {sent?.provenance === 'simulated' && sent.devCode ? (
            <p className="text-xs text-text-secondary mb-1" data-testid="simulated-code">
              {t(CHANNEL_NOTICE.simulated.label)}
              {t('：本次模拟验证码 ', ': Your simulated verification code is ', '：本次模擬驗證碼 ')}
              <span className="font-medium">{sent.devCode}</span>
            </p>
          ) : null}
        </>
      ) : null}

      {errorMsg ? (
        <div className="text-xs text-danger mt-2" role="alert">
          {errorMsg}
        </div>
      ) : null}

      <button
        type="button"
        disabled={blocked || sending || busy}
        aria-disabled={blocked || undefined}
        onClick={() => (step === 'phone' ? void doSend() : void doVerify())}
        data-testid="phone-submit"
        className="mt-4 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {step === 'phone'
          ? (sending ? t('发送中…', 'Sending…', '傳送中…') : t('发送验证码', 'Send Code', '傳送驗證碼'))
          : t(submitLabel)}
      </button>

      {/*
        ⚠️ 重发是**独立动作**，倒计时只锁它、不锁上面的"提交校验"。
        早期实现把倒计时挂在主按钮上，结果是"码还没填就被锁 60 秒" —— 那是把频控错当成了校验门。
      */}
      {step === 'code' ? (
        <button
          type="button"
          disabled={blocked || sending || countdown > 0}
          aria-disabled={blocked || undefined}
          onClick={() => void doSend()}
          className="mt-2 w-full rounded-lg border border-border px-4 py-2 text-xs text-text-secondary hover:bg-bg-base cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          data-testid="resend-code"
        >
          {countdown > 0 ? `${countdown}${t(' 秒后可重发', 's before resend', ' 秒後可重發')}` : t('重新发送验证码', 'Resend Code', '重新傳送驗證碼')}
        </button>
      ) : null}
    </div>
  );
}
