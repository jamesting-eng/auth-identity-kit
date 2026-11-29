/**
 * 账号安全设置向导（个人中心安全设置区内嵌，**只做绑定邮箱一步**）。
 *
 * 创始人 v3 明确定稿：手机号验证码建号的用户没有密码，先在此绑邮箱；
 * 绑定成功后**跳转 /forgot-password** 走邮件重设密码，不再在同一个组件里
 * 收第二次验证码（用户反馈"反复输两次验码反人类"）。这里是"二次验码前"的
 * 回退状态——不就地设密码、不发密码重置码、不持有任何密码 state。
 *
 * 绑定邮箱复用换绑链路 `sendRebindCode → verifyRebindCode → submitRebindRequest → selfApplyRebind`。
 * 成功后：① 发 `oo-contacts-changed` 让上方「登录方式」卡刷新已绑定展示；
 *         ② 刷新会话快照（与 LoginMethodsCard 同一口径）；
 *         ③ 显示「去设置密码」跳 /forgot-password?email=...。
 *
 * 职责边界：不重写任何 service、不发第二套网络请求、不在此收密码或密码验证码。
 * i18n：用户可见文案一律三语内联 `t(简, en, tw)`，不新增词典 key。
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';

import { useLang } from '@/i18n/lang';
import { setCloudAuthState } from '@/lib/auth';
import { PUBLIC_CONFIG } from '@/lib/cloud';
import { getSession } from '@/lib/session';
import {
  selfApplyRebind,
  sendRebindCode,
  submitRebindRequest,
  verifyRebindCode,
} from '@/services/rebindService';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AccountSetupWizardProps {
  /** 当前已绑邮箱（手机号建号用户为空）；非空则直接显示"去设置密码"。 */
  initialEmail: string;
}

export function AccountSetupWizard({ initialEmail }: AccountSetupWizardProps): ReactElement {
  const { t } = useLang();

  const [boundEmail, setBoundEmail] = useState(initialEmail.trim());
  /** 第一步：新邮箱 / 换绑验证码。 */
  const [email, setEmail] = useState('');
  const [verificationId, setVerificationId] = useState('');
  const [bindCode, setBindCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [notice, setNotice] = useState('');

  /** 会话快照的 500ms 轮询后来才读到邮箱时，同步已绑定状态。 */
  useEffect(() => {
    const fresh = initialEmail.trim();
    if (fresh !== '') setBoundEmail(fresh);
  }, [initialEmail]);

  /** 刷新登录态快照：失败只静默（换绑本身已成功），不让加分项阻断主流程。 */
  const refreshAuthSnapshot = async () => {
    try {
      const refreshed = await getSession();
      if (refreshed) setCloudAuthState(refreshed);
    } catch {
      /* 快照刷新失败不阻断成功提示 */
    }
  };

  const unexpected = () =>
    t(
      '操作未完成，请稍后重试。',
      'Could not complete the operation. Please try again.',
      '操作未完成，請稍後重試。',
    );

  const handleSendBindCode = async () => {
    if (busy) return;
    const normalized = email.trim();
    if (!EMAIL_RE.test(normalized)) {
      setMsg(
        t(
          '邮箱格式不正确，请检查后重试。',
          'Invalid email address. Please check and try again.',
          '信箱格式不正確，請檢查後重試。',
        ),
      );
      return;
    }
    setBusy(true);
    setMsg('');
    setNotice('');
    try {
      const result = await sendRebindCode({ channel: 'email', newValue: normalized });
      if (!result.ok) {
        setMsg(t(result.message));
        return;
      }
      setVerificationId(result.challenge.verificationId);
      setNotice(
        t(
          '验证码已发送，请查收后填写。',
          'Verification code sent. Please check your inbox.',
          '驗證碼已寄出，請查收後填寫。',
        ),
      );
    } catch {
      setMsg(unexpected());
    } finally {
      setBusy(false);
    }
  };

  const handleBind = async () => {
    if (busy) return;
    const normalized = email.trim();
    if (!EMAIL_RE.test(normalized)) {
      setMsg(
        t(
          '邮箱格式不正确，请检查后重试。',
          'Invalid email address. Please check and try again.',
          '信箱格式不正確，請檢查後重試。',
        ),
      );
      return;
    }
    if (verificationId === '') {
      setMsg(
        t(
          '请先发送验证码。',
          'Please request a verification code first.',
          '請先發送驗證碼。',
        ),
      );
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      const verified = await verifyRebindCode({
        channel: 'email',
        verificationId,
        code: bindCode.trim(),
        newValue: normalized,
      });
      if (!verified.ok) {
        setMsg(t(verified.message));
        return;
      }
      const submitted = await submitRebindRequest({
        channel: 'email',
        newValue: normalized,
        oldValue: initialEmail.trim() === '' ? undefined : initialEmail.trim(),
        verificationId,
        tokenFingerprint: verified.tokenFingerprint,
        verifiedAt: verified.verifiedAt,
        // publishableKey 后 8 位从 cloud.ts 的 PUBLIC_CONFIG 现算，不硬编码。
        keyFingerprint: PUBLIC_CONFIG.publishableKey.slice(-8),
      });
      if (!submitted.ok) {
        setMsg(t(submitted.message));
        return;
      }
      const applied = await selfApplyRebind(submitted.requestId, normalized);
      if (!applied.ok || applied.status !== 'S6') {
        setMsg(
          applied.message
            ? t(applied.message)
            : t(
                '邮箱绑定尚未生效，请稍后重试。',
                'Email binding is not active yet. Please try again later.',
                '信箱綁定尚未生效，請稍後重試。',
              ),
        );
        return;
      }
      await refreshAuthSnapshot();
      setBoundEmail(normalized);
      setBindCode('');
      setNotice('');
      // 让上方「登录方式」卡重新读取已绑定邮箱（事件模式与昵称同步一致，不造新机制）。
      window.dispatchEvent(new Event('oo-contacts-changed'));
    } catch {
      setMsg(unexpected());
    } finally {
      setBusy(false);
    }
  };

  const bound = boundEmail.trim() !== '';

  return (
    <div
      id="account-setup"
      data-testid="account-setup"
      className="scroll-mt-6 rounded-lg border border-border bg-bg-soft p-3"
    >
      <p className="text-sm font-medium text-text-primary">
        {t('账号安全设置', 'Account security setup', '帳號安全設定')}
      </p>

      {!bound ? (
        <div className="mt-2 space-y-2">
          <p className="text-xs leading-relaxed text-text-secondary">
            {t(
              '请先绑定邮箱，再去设置密码。绑定后立即生效。',
              'Bind your email first, then set a password. Binding takes effect immediately.',
              '請先綁定信箱，再去設定密碼。綁定後立即生效。',
            )}
          </p>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-text-secondary">
              {t('新邮箱地址', 'New email address', '新信箱地址')}
            </span>
            <input
              className="w-full"
              data-testid="wizard-email"
              type="email"
              value={email}
              disabled={busy}
              placeholder={t('请输入新邮箱地址', 'Enter your new email', '請輸入新信箱地址')}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="wizard-send"
              disabled={busy}
              onClick={() => void handleSendBindCode()}
              className="inline-flex items-center rounded bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:bg-accent-hover disabled:opacity-60"
            >
              <span data-testid="wizard-first-password">
                {t('发送验证码', 'Send code', '發送驗證碼')}
              </span>
            </button>
          </div>
          <input
            className="w-full"
            data-testid="wizard-bind-nonce"
            type="text"
            inputMode="numeric"
            value={bindCode}
            disabled={busy}
            placeholder={t('请输入邮箱收到的验证码', 'Enter the email verification code', '請輸入信箱收到的驗證碼')}
            onChange={(event) => setBindCode(event.target.value)}
          />
          <button
            type="button"
            data-testid="wizard-bind-submit"
            disabled={busy}
            onClick={() => void handleBind()}
            className="inline-flex items-center rounded bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:bg-accent-hover disabled:opacity-60"
          >
            {t('验证并绑定', 'Verify and bind', '驗證並綁定')}
          </button>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-3" data-testid="wizard-bound">
          <p role="status" className="text-xs text-text-secondary">
            {t('邮箱已绑定', 'Email bound', '信箱已綁定')}：{boundEmail}
            {' '}
            {t('。现在去新页面里点重设链接设置密码。', 'Go to the new page and click the reset link to set a password.', '。現在去新頁面裡點重設連結設定密碼。')}
          </p>
          <Link
            to={`/forgot-password?email=${encodeURIComponent(boundEmail)}`}
            data-testid="wizard-set-password"
            className="inline-flex items-center rounded bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:bg-accent-hover"
          >
            {t('去设置密码', 'Set password', '去設定密碼')} →
          </Link>
        </div>
      )}

      {notice !== '' && !bound ? (
        <p data-testid="wizard-notice" className="mt-2 text-xs text-text-secondary">
          {notice}
        </p>
      ) : null}
      {msg !== '' ? (
        <p data-testid="wizard-error" role="alert" className="mt-2 text-xs text-danger">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
