/**
 * 忘记密码独立公开页（密码登录 T03 · R5 / Q3）。
 *
 * ## 流程（架构 §2.4）
 *
 * 勾条款 → 输邮箱 → `beginPasswordReset(email)` 发重置邮件 → 收邮件验证码 →
 * 输 nonce + 新密码（R6 实时强度）→ `completePasswordReset({updateUser,nonce,newPassword})`。
 *
 * ## Q3：成功必须显式登出
 *
 * 平台 `challenge.updateUser` 成功后会 **自动登录并建立会话**。若直接回 `/login`，
 * 用户会看到「已登录却显示登录页」的冲突态。所以成功分支固定先 `signOut()`，
 * 然后停留本页显示成功提示；跳 `/login` 只由用户主动点按钮触发，顺序由测试钉住。
 *
 * ## 边界
 *
 * - 不用 `resetPasswordForOld`（用户忘了旧密码），不调独立 `updateUser`（平台没有）；
 * - 条款闸口与登录页同一语义：发码前勾、改密时也查（发码后取消勾选照样拦）；
 * - 常驻双出口「返回登录」/「返回官网」；中途退出也只去 `/login`，绝不误进 `/app`；
 * - 忙态只在 finally 复位，失败给中文人话，不静默。
 */
import { useRef, useState, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Radar } from 'lucide-react';

import { useLang } from '@/i18n/lang';
import { getCloudAuthUser, signOut } from '@/lib/auth';
import { markPasswordSet } from '@/lib/phoneAccount';
import { cn } from '@/lib/cn';
import { logger } from '@/lib/logger';
import { isPasswordValid } from '@/lib/passwordRules';
import {
  beginPasswordReset,
  completePasswordReset,
  type PasswordFlowResult,
} from '@/services/passwordAuthService';
import { PasswordFields } from '@/ui/PasswordFields';

/** 发码回执里的 challenge 回调；只存在页面内存里，不落库、不写全局 store。 */
type UpdateUser = (input: { nonce: string; password: string }) => Promise<PasswordFlowResult>;

/**
 * 重置密码页。公开路由，未登录可达（路由三处同改见 routes / publicRoute / appPublicRoute.test）。
 *
 * @returns 页面 DOM
 */
export function ForgotPasswordPage(): ReactElement {
  const { t } = useLang();
  const navigate = useNavigate();
  const location = useLocation();
  /** T04 非阻断提示卡跳来时会带 ?email=…，预填邮箱；没有也不报错。 */
  const prefilledEmail = new URLSearchParams(location.search).get('email') ?? '';

  const [email, setEmail] = useState(prefilledEmail);
  const [nonce, setNonce] = useState('');
  const [newPassword, setNewPassword] = useState('');
  /** 新密码二次确认（与注册页 / 验码页同一套共享输入区，提交前做一致性校验）。 */
  const [confirmPassword, setConfirmPassword] = useState('');
  const [termsChecked, setTermsChecked] = useState(false);
  const [challengeReady, setChallengeReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const updateUserRef = useRef<UpdateUser | null>(null);

  /** 第一步：发重置邮件。fail closed：未勾条款零调用。 */
  async function handleSend(): Promise<void> {
    if (!termsChecked) return;
    if (email.trim() === '') {
      setErrorMsg(t('请输入邮箱'));
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setHint('');
    try {
      const res = await beginPasswordReset(email.trim());
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      updateUserRef.current = res.updateUser;
      setChallengeReady(true);
      setHint(t('重置邮件已发送，请查收后填写验证码。'));
    } catch (err) {
      logger.error('[ForgotPasswordPage] beginPasswordReset threw', err);
      setErrorMsg(t('发送验证码时出错，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  }

  /** 第二步：验邮件验证码 + 新密码重设；成功先登出，再停留本页等用户主动回登录页（Q3）。 */
  async function handleSubmit(): Promise<void> {
    if (!termsChecked) {
      setErrorMsg(t('请先阅读并同意服务条款，再完成验证。'));
      return;
    }
    if (!challengeReady || !updateUserRef.current) {
      setErrorMsg(t('请先发送验证码。'));
      return;
    }
    if (nonce.trim() === '') {
      setErrorMsg(t('请输入验证码'));
      return;
    }
    // R6 前端拦一道（service 层同规则第二道）：不给提交、明确说出缺什么。
    if (!isPasswordValid(newPassword)) {
      setErrorMsg(t('密码不符合要求：至少 8 位，且需同时包含字母和数字。'));
      return;
    }
    // 与注册页 / 验码页同口径：两次输入不一致就不发请求（复用已有词典 key，三语自动生效）。
    if (newPassword !== confirmPassword) {
      setErrorMsg(t('两次密码输入不一致'));
      return;
    }

    setBusy(true);
    setErrorMsg('');
    try {
      const res = await completePasswordReset({
        updateUser: updateUserRef.current,
        nonce: nonce.trim(),
        newPassword,
      });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      // 重置成功 = 这个账号已经有密码；uid 必须在 signOut 清会话前取，先落标记再登出。
      markPasswordSet(getCloudAuthUser()?.id ?? '');
      // Q3 顺序：SDK 已自动登录，必须先显式登出；不自动跳，跳转只由用户点按钮触发。
      signOut();
      setConfirmPassword('');
      setResetDone(true);
    } catch (err) {
      logger.error('[ForgotPasswordPage] completePasswordReset threw', err);
      setErrorMsg(t('验证时出错，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-dvh bg-bg-base flex items-center justify-center p-6">
      <div className="bg-white rounded-lg border border-border shadow-default p-8 w-full max-w-sm">
        <div className="flex items-center gap-2 mb-1">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-white">
            <Radar className="h-4 w-4" />
          </span>
          <h1 className="text-lg font-semibold text-text-primary tracking-tight">
            {t('重置密码')}
          </h1>
        </div>
        {/* 副标题只在流程态出现；成功终态隐藏，避免「请先核验身份再设置新密码」与「重置成功」同屏自相矛盾。 */}
        {!resetDone ? (
          <p className="text-xs text-text-tertiary mb-5">
            {t('请先通过邮箱验证码核验身份，再设置新密码')}
          </p>
        ) : null}

        {/* 成功态是终态：发码流程整段不渲染，避免「发送重置邮件」与「重置成功」同屏打架。 */}
        {!resetDone ? (
          <>
            <label className="block text-sm text-text-secondary mb-1" htmlFor="forgot-email">
              {t('邮箱')}
            </label>
            <input
              id="forgot-email"
              data-testid="forgot-email"
              type="email"
              value={email}
              disabled={challengeReady || busy}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mb-1"
            />

            <button
              type="button"
              data-testid="forgot-send"
              disabled={busy || !termsChecked || email.trim() === ''}
              onClick={() => void handleSend()}
              className="mt-3 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60"
            >
              {t('发送重置邮件')}
            </button>

            {hint ? (
              <p data-testid="forgot-hint" className="mt-2 text-xs text-text-secondary">
                {hint}
              </p>
            ) : null}
          </>
        ) : null}

        {challengeReady && !resetDone ? (
          <>
            <label className="block text-sm text-text-secondary mb-1 mt-4" htmlFor="forgot-nonce">
              {t('验证码')}
            </label>
            <input
              id="forgot-nonce"
              data-testid="forgot-nonce"
              type="text"
              inputMode="numeric"
              value={nonce}
              disabled={busy}
              onChange={(e) => setNonce(e.target.value)}
              placeholder={t('请填写邮件里的验证码')}
              className="mb-1"
            />

            <div className="mt-3">
              <PasswordFields
                password={newPassword}
                confirmPassword={confirmPassword}
                onPasswordChange={setNewPassword}
                onConfirmChange={setConfirmPassword}
                passwordTestId="forgot-password"
                confirmTestId="forgot-password-confirm"
                passwordLabel={t('新密码')}
                disabled={busy}
              />
            </div>

            <button
              type="button"
              data-testid="forgot-submit"
              disabled={busy || !termsChecked || nonce.trim() === ''}
              onClick={() => void handleSubmit()}
              className="mt-4 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60"
            >
              {t('确认重置')}
            </button>
          </>
        ) : null}

        {/* 成功态：停留本页，跳转只由用户主动点按钮触发；同时隐藏验证码/新密码表单防重复提交。 */}
        {resetDone ? (
          <div data-testid="forgot-done" className="mt-4">
            <p role="status" className="text-sm text-text-primary">
              {t(
                '密码重置成功，可以使用新密码登录',
                'Password reset successful. You can now sign in with your new password.',
                '密碼重設成功，可以使用新密碼登入',
              )}
            </p>
            <button
              type="button"
              data-testid="forgot-done-login"
              onClick={() => navigate('/login', { replace: true })}
              className="mt-4 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer"
            >
              {t('返回登录', 'Back to sign in', '返回登入')}
            </button>
          </div>
        ) : null}

        {/* 条款闸口同样只在流程态出现；成功终态无需再同意。 */}
        {!resetDone ? (
          <>
            <label className="flex items-start gap-2 cursor-pointer mt-4">
              <input
                id="forgot-terms"
                data-testid="forgot-terms"
                type="checkbox"
                checked={termsChecked}
                disabled={busy}
                onChange={(e) => {
                  setTermsChecked(e.target.checked);
                  setErrorMsg('');
                }}
                className="mt-0.5"
              />
              <span className="text-xs text-text-secondary">{t('我已阅读并同意服务条款')}</span>
            </label>

            {/* 发码后取消勾选同样拦改密：按钮禁用之外给一句人话。 */}
            {challengeReady && !termsChecked ? (
              <p data-testid="forgot-terms-hint" className="mt-2 text-xs text-warning-deep">
                {t('请先阅读并同意服务条款，再完成验证。')}
              </p>
            ) : null}
          </>
        ) : null}

        {errorMsg ? (
          <div data-testid="forgot-error" role="alert" className="mt-3 text-xs text-danger">
            {errorMsg}
          </div>
        ) : null}

        {/* 双出口常驻：页面任何阶段都能离开，且去向固定。 */}
        <div className="mt-5 flex items-center justify-between border-t border-border pt-3">
          <Link
            to="/login"
            data-testid="forgot-back-login"
            className={cn('inline-flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary')}
          >
            <ArrowLeft className="w-3.5 h-3.5" /> {t('返回登录')}
          </Link>
          <Link
            to="/"
            data-testid="forgot-back-home"
            className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
          >
            {t('返回官网')}
          </Link>
        </div>
      </div>
    </div>
  );
}
