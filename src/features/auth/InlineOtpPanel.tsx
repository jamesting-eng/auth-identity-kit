/**
 * 登录卡片内**就地展开**的验码区（密码登录 T03 · R3 / Q5 / R10）。
 *
 * ## 为什么是独立组件
 *
 * 展开区必须作为登录卡片的**子节点**条件渲染：URL 逐字不变、无 reload、无路由 push、
 * 页面其余节点引用不变。把它单独成件后，LoginPage 只需一个 `cardMode` 本地态即可
 * 控制挂载/卸载，既有的 `step`（邮件回跳/换邮箱）一条线完全不受污染。
 *
 * ## 三道不能破的纪律
 *
 * 1. **Q5 分流只看 `sendOtp` 的 `isExistingUser`**：新用户显示密码框（平台验码时
 *    `signUp(token + password)` 才会设密码），老账号隐藏密码框（平台验码一律走
 *    `signIn(verification_token)` 并忽略 password，T2）。
 * 2. **条款闸口（防呆）**：未勾条款时按钮**可点**，handler 里调 `onTermsBlocked`
 *    让父级给明确提示 + 高亮条款框，然后 return（不发码不验码）；不静默禁用按钮。
 *    `termsAgreed` 由父级按模式给值（cloud 才拦，demo 恒 true）。
 * 3. **忙态只在 finally 复位**：发码/验码任何出口（成功、ok:false、throw、提前 return）
 *    都把按钮放回来；失败给人话，不静默。
 *
 * 文案一律单参 `t('简体原文')` + 双词典登记；不出现"验码即设密码"这类平台做不到的承诺。
 *
 * ## T04 保留项（不得回退）
 *
 * 顶部三段式提示（未发码中性 / 新邮箱"验证后自动创建账号" / 老邮箱"尚未设置密码"）
 * 与密码连错 5 次的 `forceResetHint` 横幅是已验收口径，本轮只在上方加显式入口标题，
 * 不改变任何分支条件。新用户验码仍走注册通道（`signUpWithOtp` → `verifyOtp`），
 * 成功即建会话；本组件不碰纯验码（`rebindService`）语义。
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';

import { useLang } from '@/i18n/lang';
import { cn } from '@/lib/cn';
import { logger } from '@/lib/logger';
import { isPasswordValid } from '@/lib/passwordRules';
import {
  signInWithOtpForExisting,
  signUpWithOtp,
} from '@/services/passwordAuthService';
import { sendOtp } from '@/services/otpService';
import { PasswordFields } from '@/ui/PasswordFields';

/** 架构 §3.5 的 InlineOtpPanel 接口，逐字实现。 */
export interface InlineOtpPanelProps {
  email: string;
  /**
   * 验码 Tab 直接选邮箱时，上方密码 Tab 没填过邮箱 ⇒ 需要本组件自绘邮箱输入框。
   * 默认 false 保持既有（密码失败就地展开）调用不变。
   */
  showEmailInput?: boolean;
  /**
   * 条款闸口是否放行。父级传 `cloud ? acceptTerms : true`：只在 cloud 下拦，demo 维持原样。
   * 未放行时按钮仍可点击，点下由 {@link onTermsBlocked} 给提示+高亮，不发码不验码。
   */
  termsAgreed?: boolean;
  /** 未同意条款点发码/验码时回调父级（写 termsWarn + 错误文案）；本组件只负责拦截。 */
  onTermsBlocked?: () => void;
  /** 发码回执回来后才知道是否新用户；新用户显示密码+强度，老用户隐藏 */
  onExistingKnown?: (isExistingUser: boolean) => void;
  /**
   * 验码成功回执。`passwordWasSet` 是显式意图：新用户走 signUp(token+password) 为 true，
   * 老用户走 signIn(verification_token) 为 false —— 上层据此决定是否写「建议设密码」提示。
   */
  onVerified: (result: { isExistingUser: boolean; email: string; passwordWasSet: boolean }) => void;
  onCollapse: () => void;
  onGoResetPassword: (email: string) => void;
  /**
   * 密码连续输错达到阈值（5 次）时由 LoginPage 传入：此时用户是"有密码但忘了/可能泄露"，
   * 顶部文案改为「立即重设密码」引导，而不是谎称"尚未设置密码"，也不能引导换邮箱。
   */
  forceResetHint?: boolean;
}

/** R10：连续失败到这个次数才给提示，不打扰正常一次输错的用户。 */
const FAIL_HINT_THRESHOLD = 3;

/**
 * 就地验码面板。
 *
 * @param props 见 {@link InlineOtpPanelProps}
 * @returns 卡片内的验码区 DOM
 */
export function InlineOtpPanel({
  email,
  showEmailInput = false,
  termsAgreed = true,
  onTermsBlocked,
  onExistingKnown,
  onVerified,
  onCollapse,
  onGoResetPassword,
  forceResetHint = false,
}: InlineOtpPanelProps): ReactElement {
  const { t } = useLang();

  /** 自绘邮箱输入框时的本地值；初始取外部传入（可能有预填） */
  const [localEmail, setLocalEmail] = useState(email);
  const activeEmail = showEmailInput ? localEmail : email;

  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  /** 新用户设密码需两次输入（与注册页一致）；一致性纯前端校验，service 只收一个 password。 */
  const [confirmPassword, setConfirmPassword] = useState('');
  const [challenge, setChallenge] = useState<{
    verificationId: string;
    isExistingUser: boolean;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  /** 防呆：空邮箱点了发码 → 高亮输入框，输入后自动清。 */
  const [emailWarn, setEmailWarn] = useState(false);
  const [busy, setBusy] = useState(false);
  /** R10 重发倒计时，初值来自 sendOtp 的 resendAfter（秒）。 */
  const [secondsLeft, setSecondsLeft] = useState(0);
  /** R10 连续输码失败次数。 */
  const [failCount, setFailCount] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /** 组件卸载（ LoginPage 收起展开区 ）时清掉定时器，杜绝 set-state-on-unmounted。 */
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearInterval(timerRef.current);
    };
  }, []);

  /** 启动/重启重发倒计时；resendAfter 是平台给的同源窗口，不自己写死 60。 */
  function startCountdown(seconds: number): void {
    if (timerRef.current !== null) clearInterval(timerRef.current);
    setSecondsLeft(seconds);
    timerRef.current = setInterval(() => {
      setSecondsLeft((left) => {
        if (left <= 1) {
          if (timerRef.current !== null) clearInterval(timerRef.current);
          timerRef.current = null;
          return 0;
        }
        return left - 1;
      });
    }, 1000);
  }

  /** 发码（或重发）：未勾条款先给防呆提示再 return；其余闸口在按钮与 handler 两处各守一次。 */
  async function handleSend(): Promise<void> {
    if (!termsAgreed) {
      onTermsBlocked?.();
      return;
    }
    if (activeEmail.trim() === '') {
      setEmailWarn(true);
      setErrorMsg(t('请输入邮箱地址后再获取验证码'));
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await sendOtp({ kind: 'email', value: activeEmail.trim() });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      setChallenge(res.challenge);
      onExistingKnown?.(res.challenge.isExistingUser);
      setFailCount(0);
      startCountdown(res.resendAfter);
    } catch (err) {
      logger.error('[InlineOtpPanel] sendOtp threw', err);
      setErrorMsg(t('发送验证码时出错，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  }

  /** 验码：新用户带密码走 signUp，老用户不带密码走 signIn（Q5 唯一分流信号）。 */
  async function handleVerify(): Promise<void> {
    if (!termsAgreed) {
      onTermsBlocked?.();
      return;
    }
    if (!challenge) {
      setErrorMsg(t('请先发送验证码。'));
      return;
    }
    if (code.trim() === '') {
      setErrorMsg(t('请输入验证码'));
      return;
    }
    // R6 前端拦一道：新用户密码不合法就不发请求，service 层还有第二道。
    if (!challenge.isExistingUser && !isPasswordValid(password)) {
      setErrorMsg(t('密码不符合要求：至少 8 位，且需同时包含字母和数字。'));
      return;
    }
    // 新用户设密码必须两次一致（与注册页同口径）；拦在发请求前，service 签名不变。
    if (!challenge.isExistingUser && password !== confirmPassword) {
      setErrorMsg(t('两次密码输入不一致'));
      return;
    }

    setBusy(true);
    setErrorMsg('');
    try {
      const res = challenge.isExistingUser
        ? await signInWithOtpForExisting({
            email: activeEmail.trim(),
            verificationId: challenge.verificationId,
            code: code.trim(),
          })
        : await signUpWithOtp({
            email: activeEmail.trim(),
            password,
            verificationId: challenge.verificationId,
            code: code.trim(),
          });
      if (!res.ok) {
        setFailCount((count) => count + 1);
        setErrorMsg(res.message);
        return;
      }
      // 回执带 isExistingUser 与"本次是否真设了密码"供上层（非阻断提示）使用；本片只传不消费。
      onVerified({
        isExistingUser: challenge.isExistingUser,
        email: activeEmail.trim(),
        passwordWasSet: !challenge.isExistingUser,
      });
    } catch (err) {
      logger.error('[InlineOtpPanel] verify threw', err);
      setErrorMsg(t('验证时出错，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid="inline-otp-panel"
      className={showEmailInput ? undefined : 'mt-4 rounded-lg border border-border bg-bg-base p-3'}
    >
      {/*
        T04 · 显式入口标识：本面板只由登录页「验证码登录/注册」入口在用户主动点击后挂载，
        密码失败不再自动展开。标题明说「验证码登录/注册」，下面三段式提示与
        5 次改密横幅的文案和判定逻辑一行不动。
      */}
      {showEmailInput ? null : (
        <p className="text-xs font-medium text-text-secondary" data-testid="inline-otp-entry">
          {t('验证码登录/注册')}
        </p>
      )}

      {forceResetHint ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3" data-testid="inline-otp-force-reset-hint">
          <p className="text-xs font-medium text-warning-hover">
            {t('密码连错多次，请改用验证码登录并立即重设密码')}
          </p>
          <p className="mt-1 text-xs text-text-secondary">
            {t('这是账号安全提醒，不需要更换邮箱。')}
          </p>
          <button
            type="button"
            data-testid="inline-otp-reset-now"
            onClick={() => onGoResetPassword(activeEmail)}
            className="mt-2 text-xs font-medium text-accent-deep underline underline-offset-2"
          >
            {t('立即重设密码')}
          </button>
        </div>
      ) : null}

      {showEmailInput ? (
        <div className="mt-3">
          <label className="block text-sm text-text-secondary mb-1" htmlFor="inline-otp-email">
            {t('邮箱地址')}
          </label>
          <input
            id="inline-otp-email"
            data-testid="inline-otp-email"
            type="email"
            value={localEmail}
            onChange={(e) => {
              setLocalEmail(e.target.value);
              if (e.target.value.trim() !== '') setEmailWarn(false);
            }}
            placeholder="you@example.com"
            aria-invalid={emailWarn}
            className={`w-full ${emailWarn ? 'ring-1 ring-danger' : ''}`}
          />
        </div>
      ) : null}

      {/* 未发码时不显示提示小字（对齐手机号侧干净布局）；发码后的两段式状态提示保留 */}
      {forceResetHint ? null : challenge === null ? null : (
        <p className="text-xs text-text-secondary" data-testid="inline-otp-hint">
          {challenge.isExistingUser
            ? t('该邮箱尚未设置密码，请在下方获取验证码完成核验后登录')
            : t('该邮箱尚未注册，验证后会自动创建账号')}
        </p>
      )}

      <button
        type="button"
        data-testid="inline-otp-send"
        disabled={busy || secondsLeft > 0}
        onClick={() => void handleSend()}
        className={cn(
          'mt-3 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white',
          'transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60',
        )}
      >
        {secondsLeft > 0
          ? `${secondsLeft} ${t('秒后可重发')}`
          : challenge
            ? t('重新发送')
            : t('获取验证码')}
      </button>

      {challenge ? (
        <>
          <label className="block text-sm text-text-secondary mb-1 mt-3" htmlFor="inline-otp-code">
            {t('邮箱验证码')}
          </label>
          <input
            id="inline-otp-code"
            data-testid="inline-otp-code"
            type="text"
            inputMode="numeric"
            value={code}
            disabled={busy}
            onChange={(e) => setCode(e.target.value)}
            placeholder={t('请填写邮件里的验证码')}
            className="mb-1"
          />

          {/* 老账号验码时平台忽略 password（T2）⇒ 连框都不给，免得用户以为设上了密码。 */}
          {!challenge.isExistingUser ? (
            <div className="mt-2">
              <PasswordFields
                password={password}
                confirmPassword={confirmPassword}
                onPasswordChange={setPassword}
                onConfirmChange={(v) => {
                  setConfirmPassword(v);
                  setErrorMsg('');
                }}
                passwordTestId="inline-otp-password"
                confirmTestId="inline-otp-password-confirm"
                disabled={busy}
              />
            </div>
          ) : null}

          <button
            type="button"
            data-testid="inline-otp-verify"
            disabled={busy || code.trim() === ''}
            onClick={() => void handleVerify()}
            className="mt-3 w-full rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white cursor-pointer disabled:opacity-60"
          >
            {t('验证并登录')}
          </button>

          {challenge.isExistingUser ? (
            <button
              type="button"
              data-testid="inline-otp-go-reset"
              onClick={() => onGoResetPassword(activeEmail.trim())}
              className="mt-2 w-full text-xs text-accent hover:underline cursor-pointer"
            >
              {t('去设置密码')}
            </button>
          ) : null}
        </>
      ) : null}

      {failCount >= FAIL_HINT_THRESHOLD ? (
        <p data-testid="inline-otp-fail-hint" className="mt-2 text-xs text-warning-deep">
          {t('验证码连续输错多次，请检查邮箱后重新获取验证码。')}
        </p>
      ) : null}

      {errorMsg ? (
        <div data-testid="inline-otp-error" role="alert" className="mt-2 text-xs text-danger">
          {errorMsg}
        </div>
      ) : null}

      {showEmailInput ? null : (
        <button
          type="button"
          data-testid="inline-otp-collapse"
          onClick={onCollapse}
          className="mt-2 w-full text-xs text-text-secondary hover:text-text-primary cursor-pointer"
        >
          {t('收起，返回密码登录')}
        </button>
      )}
    </div>
  );
}
