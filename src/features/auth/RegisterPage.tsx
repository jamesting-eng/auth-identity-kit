/**
 * 注册页 V2.2 · 一步到位主路径（T03）。
 *
 * 真相源：`docs/login-gate-v2-architecture.md` §4.1 时序图 1 / §7 T03 / §8；
 * `docs/login-gate-v2-prd.md` v2.2 §3.2.1 / §3.3 / §3.4 AC3–AC11。
 *
 * ## 一屏填全 + 两个独立验码动作
 *
 * 1. 邮箱：点「验证邮箱」发码（`sendOtp`）→ 填码 → 点确认 →
 *    `verifyEmailForSignup(...)` 验码 + 设密码。通过即建号建会话，**UID 在这一刻产生**；
 *    失败当场阻断、账号建不出来。发码回执 `isExistingUser=true` 时不调验码服务，直接引导登录。
 * 2. 手机号：点「验证手机号」发码（`sendRebindCode`）→ 填码 → 点确认 →
 *    `bindPhoneToCurrentUid(...)` 纯验码 + 自助写回同一 UID。失败当场阻断；
 *    这一步**绝不**产生第二个账号（页面只调服务，不碰 SDK 的建会话方法）。
 *
 * 两个动作把发码回执的 `verificationId` / `isExistingUser` **原样**存进各自的 `VerifyAttempt`：
 * 前端不查重、不猜新老。最后按钮只建组织 + 触发权益；权益失败不阻断进工作台。
 *
 * ## 对用户只说"正在注册"
 *
 * 用户全程只看到「正在注册 / 邮箱已验证 / 手机号已验证」；内部写回步骤不出现在任何
 * 可见文案里（本文件的注释与 UI 都不出现那个歧义词）。三个勾选框：协议必选，
 * 体验改进计划与营销邮件各自独立、默认不勾；体验项只采集不宣称已登记。
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Radar } from 'lucide-react';
import { COUNTRY_CODES, findByIso, isSmsSupported } from '@/lib/countryCodes';
import { getCloudAuthUser } from '@/lib/auth';
import { markPasswordSet, setAccountShapeFlag } from '@/lib/phoneAccount';
import { isCloud } from '@/lib/mode';
import { logger } from '@/lib/logger';
import { isPasswordValid } from '@/lib/passwordRules';
import { useLang } from '@/i18n/lang';
import { sendOtp } from '@/services/otpService';
import { sendRebindCode } from '@/services/rebindService';
import {
  bindPhoneToCurrentUid,
  createOrganizationForSignup,
  verifyEmailForSignup,
} from '@/services/signupService';
import { grantSignupTrial } from '@/services/signupRewardService';
import { refreshOrgContext } from '@/services/registrationService';
import { acceptTermsForCurrentUser } from '@/services/termsService';
import { isVerifyAttemptPassed, type VerifyAttempt } from '@/types/signup';
import { PasswordFields } from '@/ui/PasswordFields';
import { Modal } from '@/ui/Modal';
import { CountryCodeSelect } from '@/ui/CountryCodeSelect';
import {
  getDocBody,
  getDocTitle,
  renderMarkdown,
  type LegalDoc,
} from '@/features/auth/legalDocStub';

/** 新建一个空的验码动作状态（两通道各一份，互不串号）。 */
function emptyAttempt(): VerifyAttempt {
  return { phase: 'idle', verificationId: '', isExistingUser: false, error: null };
}

/** 失败时的人话：服务返回的 message 已是简体原文作 key，单参 `t()` 呈现。 */
function attemptFailed(prev: VerifyAttempt, message: string): VerifyAttempt {
  return { ...prev, phase: 'failed', error: message };
}

export function RegisterPage() {
  const navigate = useNavigate();
  const cloud = isCloud();
  const { t, lang } = useLang();

  /* ── 一屏字段 ── */
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  /** 手机号国家/地区：ISO 唯一标识（美/加同为 +1）；默认中国大陆。 */
  const [countryIso, setCountryIso] = useState(COUNTRY_CODES[0].iso);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [orgName, setOrgName] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [phoneCode, setPhoneCode] = useState('');

  /* ── 三个勾选框：协议必选；两个可选各自独立、默认不勾（D6） ── */
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptMarketing, setAcceptMarketing] = useState(false);
  const [acceptExperience, setAcceptExperience] = useState(false);

  /* ── 两个独立验码动作 ── */
  const [emailAttempt, setEmailAttempt] = useState<VerifyAttempt>(emptyAttempt);
  const [phoneAttempt, setPhoneAttempt] = useState<VerifyAttempt>(emptyAttempt);
  /** 邮箱发码回执说"已注册"：不调验码服务，直接引导登录（查重安全，发码后才知）。 */
  const [emailExists, setEmailExists] = useState(false);

  const [sendingEmail, setSendingEmail] = useState(false);
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const [sendingPhone, setSendingPhone] = useState(false);
  const [verifyingPhone, setVerifyingPhone] = useState(false);
  const [creating, setCreating] = useState(false);
  const busy = sendingEmail || verifyingEmail || sendingPhone || verifyingPhone || creating;
  const [errorMsg, setErrorMsg] = useState('');
  const [passwordError, setPasswordError] = useState('');
  /** 协议全文在本页弹窗看，不跳 /legal（与登录页一致）。 */
  const [openDoc, setOpenDoc] = useState<LegalDoc | null>(null);

  const emailPassed = isVerifyAttemptPassed(emailAttempt);
  const phonePassed = isVerifyAttemptPassed(phoneAttempt);

  const selectedCountry = findByIso(countryIso) ?? COUNTRY_CODES[0];
  const countryCode = selectedCountry.code;
  const smsUnsupportedMsg = t(
    '该国家/地区暂未开通短信验证，请选择中国大陆 +86',
    'SMS verification is not available for this country/region. Please select Chinese mainland +86.',
    '該國家/地區暫未開通簡訊驗證，請選擇中國大陸 +86。',
  );

  /** 顶部进度随阶段递进；内部写回步骤不出现在文案里。 */
  const progressText = busy && emailPassed && phonePassed
    ? t('正在创建组织', 'Creating your organization…', '正在建立組織…')
    : phonePassed
      ? t('手机号已验证', 'Phone number verified', '手機號已驗證')
      : emailPassed
        ? t('邮箱已验证', 'Email verified', '信箱已驗證')
        : t('正在注册');

  /* ───────────────────────── 动作① · 邮箱 ───────────────────────── */

  /** 发码：回执的 verificationId / isExistingUser 原样入 attempt，不猜新老。 */
  const sendEmailCode = async () => {
    if (email.trim() === '') {
      setErrorMsg(t('请填写邮箱'));
      return;
    }
    // 发码前先校验密码：两次不一致/不合法就不白发码（创始人真门实测发现的坑）
    if (!isPasswordValid(password)) {
      const msg = t('密码不符合要求：至少 8 位，且需同时包含字母和数字。');
      setPasswordError(msg);
      setErrorMsg(msg);
      return;
    }
    if (password !== confirmPassword) {
      const msg = t('两次密码输入不一致');
      setPasswordError(msg);
      setErrorMsg(msg);
      return;
    }
    setPasswordError('');
    setSendingEmail(true);
    setErrorMsg('');
    try {
      const res = await sendOtp({ kind: 'email', value: email.trim() });
      if (!res.ok) {
        setErrorMsg(t(res.message));
        return;
      }
      setEmailAttempt({
        phase: 'sent',
        verificationId: res.challenge.verificationId,
        isExistingUser: res.challenge.isExistingUser,
        error: null,
      });
      setEmailCode('');
      if (res.challenge.isExistingUser) {
        setEmailExists(true);
        setErrorMsg(t('该邮箱已注册，请登录'));
      } else {
        setEmailExists(false);
      }
    } catch (err) {
      logger.error('[RegisterPage] email send threw', err);
      setErrorMsg(t('注册未完成，请重试'));
    } finally {
      setSendingEmail(false);
    }
  };

  /**
   * 验码 + 设密码：`verifyOtp(isExistingUser:false + password)` 在 T02 服务内完成。
   * 任何一步失败都当场 return，不放行手机步、不建组织、不发权益。
   */
  const verifyEmail = async () => {
    if (emailExists || emailAttempt.isExistingUser) {
      // 发码回执已说"已注册"：绝不调建号服务，直接引导登录（服务也会返回 EMAIL_ALREADY_EXIST）。
      const msg = t('该邮箱已注册，请登录');
      setEmailAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    if (emailAttempt.phase !== 'sent') {
      const msg = t('注册未完成，请重试');
      setEmailAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    if (emailCode.trim() === '') {
      const msg = t('请输入邮箱验证码');
      setEmailAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    if (!isPasswordValid(password)) {
      const msg = t('密码不符合要求：至少 8 位，且需同时包含字母和数字。');
      setEmailAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    if (password !== confirmPassword) {
      const msg = t('两次密码输入不一致');
      setEmailAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    setVerifyingEmail(true);
    setEmailAttempt((prev) => ({ ...prev, phase: 'verifying', error: null }));
    setErrorMsg('');
    try {
      const res = await verifyEmailForSignup({
        email: email.trim(),
        code: emailCode.trim(),
        password,
        verificationId: emailAttempt.verificationId,
        isExistingUser: emailAttempt.isExistingUser,
      });
      if (!res.ok) {
        setEmailAttempt((prev) => attemptFailed(prev, res.message));
        setErrorMsg(t(res.message));
        return; // 当场阻断：不放行手机步
      }
      setEmailAttempt((prev) => ({ ...prev, phase: 'passed', error: null }));
    } catch (err) {
      logger.error('[RegisterPage] email verify threw', err);
      setEmailAttempt((prev) => attemptFailed(prev, t('注册未完成，请重试')));
      setErrorMsg(t('注册未完成，请重试'));
    } finally {
      setVerifyingEmail(false);
    }
  };

  /* ───────────────────────── 动作② · 手机号 ───────────────────────── */

  /** 手机号发码走 rebind 通道（架构 §4.1）；前置必须邮箱已通过（会话已在）。 */
  const sendPhoneCode = async () => {
    if (!emailPassed) {
      const msg = t('注册未完成，请重试');
      setPhoneAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    // ⛔ 国家码闸门：非 +86 只给提示、绝不调用 sendRebindCode / 不碰 SDK。
    if (!isSmsSupported(countryCode)) {
      setPhoneAttempt((prev) => attemptFailed(prev, smsUnsupportedMsg));
      setErrorMsg(smsUnsupportedMsg);
      return;
    }
    if (phone.trim() === '') {
      const msg = t('请输入手机号', 'Please enter your phone number', '請輸入手機號');
      setPhoneAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    setSendingPhone(true);
    setSendingPhone(true);
    setErrorMsg('');
    try {
      const res = await sendRebindCode({ channel: 'phone', newValue: phone.trim() });
      if (!res.ok) {
        setErrorMsg(t(res.message));
        return;
      }
      setPhoneAttempt({
        phase: 'sent',
        verificationId: res.challenge.verificationId,
        isExistingUser: res.challenge.isExistingUser,
        error: null,
      });
      setPhoneCode('');
    } catch (err) {
      logger.error('[RegisterPage] phone send threw', err);
      setErrorMsg(t('注册未完成，请重试'));
    } finally {
      setSendingPhone(false);
    setSendingPhone(false);
    }
  };

  /** 纯验码 + 自助写回同一 UID（T02 服务内完成）；失败当场阻断。 */
  const verifyPhone = async () => {
    if (!emailPassed) {
      const msg = t('注册未完成，请重试');
      setPhoneAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    if (phoneAttempt.phase !== 'sent') {
      const msg = t('注册未完成，请重试');
      setPhoneAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    if (phoneCode.trim() === '') {
      const msg = t('请输入手机验证码');
      setPhoneAttempt((prev) => attemptFailed(prev, msg));
      setErrorMsg(msg);
      return;
    }
    setVerifyingPhone(true);
    setErrorMsg('');
    try {
      const res = await bindPhoneToCurrentUid({
        phone: phone.trim(),
        code: phoneCode.trim(),
        verificationId: phoneAttempt.verificationId,
      });
      if (!res.ok) {
        setPhoneAttempt((prev) => attemptFailed(prev, res.message));
        setErrorMsg(t(res.message));
        return; // 当场阻断：不建组织、不发权益
      }
      setPhoneAttempt((prev) => ({ ...prev, phase: 'passed', error: null }));
    } catch (err) {
      logger.error('[RegisterPage] phone verify threw', err);
      setPhoneAttempt((prev) => attemptFailed(prev, t('注册未完成，请重试')));
      setErrorMsg(t('注册未完成，请重试'));
    } finally {
      setVerifyingPhone(false);
    }
  };

  /* ───────────────────────── 最后按钮 · 只建组织 + 权益 ───────────────────────── */

  const submitCreateOrg = async () => {
    if (!emailPassed || !phonePassed) {
      setErrorMsg(t('注册未完成，请重试'));
      return;
    }
    if (!isPasswordValid(password) || password !== confirmPassword) {
      setErrorMsg(t('两次密码输入不一致'));
      return;
    }
    if (orgName.trim() === '') {
      setErrorMsg(t('请填写组织名称'));
      return;
    }
    if (!acceptTerms) {
      setErrorMsg(t('请先阅读并同意服务条款与隐私政策。'));
      return;
    }
    setCreating(true);
    setErrorMsg('');
    try {
      const result = await createOrganizationForSignup({
        orgName: orgName.trim(),
        // 页面不收 displayName：服务侧回退到 orgName（T02 既有语义）。
        displayName: '',
        email: email.trim(),
        consent: { acceptTerms, acceptMarketing, acceptExperience },
      });
      if (!result.ok) {
        setErrorMsg(t(result.message));
        return;
      }

      // 组织上下文就绪 → 条款同意（既有硬约束不回退）→ 权益（失败不阻断）。
      await refreshOrgContext(result.orgId);
      const terms = await acceptTermsForCurrentUser();
      if (!terms.ok) {
        logger.error('[RegisterPage] terms consent write failed', terms);
        setErrorMsg(
          t(
            '条款同意未能保存，请重试。',
            'Your terms acceptance could not be saved. Please try again.',
            '條款同意未能儲存，請重試。',
          ),
        );
        return;
      }

      // 完整注册路径已经把 password 传给邮箱验码建号（见本页 verifyEmailForSignup），
      // 因此**不写**「建议设密码」flag——否则工作台会误弹设密码提示卡、个人中心会误显示
      // 「首次设置密码」引导。只写建号形态 'email'，与手机号验码建号的 'phone' 严格互斥，
      // 供个人中心按形态判断该用户不需要首次设密码。uid 为空时标记函数自行静默跳过。
      setAccountShapeFlag(getCloudAuthUser()?.id ?? '', 'email');
      // 完整注册已经设过密码，落持久标记，避免个人中心再显示首次设密码引导。
      markPasswordSet(getCloudAuthUser()?.id ?? '');

      let notice = '';
      const grant = await grantSignupTrial();
      if (grant.ok) {
        // 幂等命中（granted=false）不报错、也不显示"已到账"。
        if (grant.granted) notice = t('7 天试用权益已到账');
      } else {
        notice = t('权益到账稍后重试');
      }
      navigate('/app/onboarding', { state: { signupTrialNotice: notice } });
    } catch (err) {
      logger.error('[RegisterPage] org create threw', err);
      setErrorMsg(
        t(
          '创建组织时出错，请稍后重试。',
          'Something went wrong while creating the organization. Please try again.',
          '建立組織時發生錯誤，請稍後再試。',
        ),
      );
    } finally {
      setCreating(false);
    }
  };

  /* ───────────────────────── demo：不做假注册 ───────────────────────── */
  if (!cloud) {
    return (
      <Shell title={t('创建账号')}>
        <p className="text-sm text-text-secondary" data-testid="reg-demo-notice">
          {t(
            '演示环境不支持真实注册：一步到位注册需要真实邮箱验码建号，请在已发布站点完成。',
            'Demo mode does not support real sign-up: the one-step flow needs real email verification. Please use the published site.',
            '示範環境不支援真實註冊：一步到位註冊需要真實信箱驗碼建號，請在已發布站點完成。',
          )}
        </p>
        <div className="mt-5 flex items-center gap-3">
          <Link
            to="/login"
            className="rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('立即登录')}
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> {t('返回官网')}
          </Link>
        </div>
      </Shell>
    );
  }

  return (
    <Shell title={t('创建账号')}>
      <div
        data-testid="reg-progress"
        className="mb-4 rounded-lg bg-bg-base px-3 py-2 text-xs text-text-secondary"
      >
        {progressText}
      </div>

      {/* ── 输入邮箱在前：先填身份，再设密码，最后发验证码 ── */}
      {/* ── 邮箱动作① ── */}
      <section className="mb-5">
        <h2 className="mb-2 text-sm font-medium text-text-primary">{t('输入您的邮箱', 'Enter your email', '輸入您的信箱')}</h2>
        <label className="mb-1 block text-xs text-text-secondary" htmlFor="reg-email">
          {t('邮箱地址')}
        </label>
        <input
          id="reg-email"
          data-testid="reg-email"
          type="email"
          value={email}
          disabled={emailPassed}
          onChange={(e) => {
            setEmail(e.target.value);
            setErrorMsg('');
          }}
          placeholder="you@example.com"
          className="mb-2"
        />
      </section>

      {/* ── 密码区：SDK 验码需同时拿到密码，故插在邮箱与发码之间 ── */}
      <section className="mb-5">
        <h2 className="mb-2 text-sm font-medium text-text-primary">{t('设置密码', 'Set your password', '設定密碼')}</h2>
        <PasswordFields
          password={password}
          confirmPassword={confirmPassword}
          onPasswordChange={(v) => {
            setPassword(v);
            setPasswordError('');
            setErrorMsg('');
          }}
          onConfirmChange={(v) => {
            setConfirmPassword(v);
            setPasswordError('');
            setErrorMsg('');
          }}
          passwordTestId="reg-password"
          confirmTestId="reg-password-confirm"
          disabled={emailPassed}
          autoCompletePassword="new-password"
        />
        {passwordError ? (
          <p data-testid="reg-password-error" className="mt-2 text-xs text-danger">
            {passwordError}
          </p>
        ) : null}
      </section>

      {/* ── 邮箱验码：发码 + 填码 + 验证 ── */}
      <section className="mb-5">
        <div className="mb-2 flex gap-2">
          <button
            type="button"
            data-testid="reg-email-send"
            disabled={sendingEmail || emailPassed}
            onClick={() => void sendEmailCode()}
            className="flex-1 rounded-lg border border-border px-3 py-2 text-xs text-text-secondary transition-colors hover:bg-bg-hover cursor-pointer disabled:opacity-60"
          >
            {sendingEmail ? t('发送中…', 'Sending…', '發送中…') : t('发送验证码')}
          </button>
        </div>
        {emailAttempt.phase !== 'idle' && !emailExists ? (
          <>
            <label className="mb-1 block text-xs text-text-secondary" htmlFor="reg-email-code">
              {t('请输入邮箱验证码')}
            </label>
            <input
              id="reg-email-code"
              data-testid="reg-email-code"
              type="text"
              inputMode="numeric"
              value={emailCode}
              disabled={emailPassed}
              onChange={(e) => {
                setEmailCode(e.target.value);
                setErrorMsg('');
              }}
              className="mb-2"
            />
            <button
              type="button"
              data-testid="reg-email-verify"
              disabled={verifyingEmail || emailPassed}
              onClick={() => void verifyEmail()}
              className="w-full rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60"
            >
              {emailAttempt.phase === 'verifying' || verifyingEmail
                ? t('验证中…', 'Verifying…', '驗證中…')
                : t('验证邮箱')}
            </button>
          </>
        ) : null}
        {emailAttempt.error ? (
          <p data-testid="reg-email-error" className="mt-2 text-xs text-danger">
            {t(emailAttempt.error)}
          </p>
        ) : null}
        {emailPassed ? (
          <p data-testid="reg-email-ok" className="mt-2 text-xs text-success-hover">
            {t('邮箱已验证', 'Email verified.', '信箱已驗證。')}
          </p>
        ) : null}
      </section>

      {/* ── 手机号动作② ── */}
      <section className="mb-5">
        <h2 className="mb-2 text-sm font-medium text-text-primary">{t('输入您的手机号', 'Enter your phone number', '輸入您的手機號')}</h2>
        <div className="mb-2 flex items-center gap-2">
          <div className="w-24 flex-shrink-0">
            <CountryCodeSelect
              value={countryIso}
              onChange={(iso) => {
                setCountryIso(iso);
                setErrorMsg(isSmsSupported(findByIso(iso)?.code ?? '') ? '' : smsUnsupportedMsg);
              }}
              testId="reg-phone-country"
              flagTestId="reg-phone-country-flag"
              disabled={phonePassed}
              ariaLabel={t('国家 / 地区', 'Country / Region', '國家 / 地區')}
            />
          </div>
          <input
            id="reg-phone"
            data-testid="reg-phone"
            type="tel"
            aria-label={t('手机号', 'Phone Number', '手機號')}
            value={phone}
            disabled={phonePassed}
            onChange={(e) => {
              setPhone(e.target.value);
              setErrorMsg('');
            }}
            placeholder="13800000000"
            className="flex-1"
          />
        </div>
        <div className="mb-2 flex gap-2">
          <button
            type="button"
            data-testid="reg-phone-send"
            disabled={sendingPhone || !emailPassed || phonePassed}
            onClick={() => void sendPhoneCode()}
            className="flex-1 rounded-lg border border-border px-3 py-2 text-xs text-text-secondary transition-colors hover:bg-bg-hover cursor-pointer disabled:opacity-60"
          >
            {sendingPhone ? t('发送中…', 'Sending…', '發送中…') : t('发送验证码')}
          </button>
        </div>
        {!emailPassed ? (
          <p data-testid="reg-phone-gate-hint" className="mb-2 text-xs text-text-tertiary">
            {t('请先验证邮箱', 'Please verify your email first', '請先驗證信箱')}
          </p>
        ) : null}
        {phoneAttempt.phase !== 'idle' ? (
          <>
            <label className="mb-1 block text-xs text-text-secondary" htmlFor="reg-phone-code">
              {t('请输入手机验证码')}
            </label>
            <input
              id="reg-phone-code"
              data-testid="reg-phone-code"
              type="text"
              inputMode="numeric"
              value={phoneCode}
              disabled={phonePassed}
              onChange={(e) => {
                setPhoneCode(e.target.value);
                setErrorMsg('');
              }}
              className="mb-2"
            />
            <button
              type="button"
              data-testid="reg-phone-verify"
              disabled={verifyingPhone || !emailPassed || phonePassed}
              onClick={() => void verifyPhone()}
              className="w-full rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60"
            >
              {t('验证手机号')}
            </button>
          </>
        ) : null}
        {phoneAttempt.error ? (
          <p data-testid="reg-phone-error" className="mt-2 text-xs text-danger">
            {t(phoneAttempt.error)}
          </p>
        ) : null}
        {phonePassed ? (
          <p data-testid="reg-phone-ok" className="mt-2 text-xs text-success-hover">
            {t('手机号已验证')}
          </p>
        ) : null}
      </section>

      {/* ── 组织名称 ── */}
      <section className="mb-5">
        <h2 className="mb-2 text-sm font-medium text-text-primary" data-testid="reg-org-title">
          {t('设置您的组织名称', 'Name your organization', '設定您的組織名稱')}
        </h2>
        <input
          id="reg-org"
          data-testid="reg-org"
          type="text"
          value={orgName}
          onChange={(e) => {
            setOrgName(e.target.value);
            setErrorMsg('');
          }}
          placeholder={t('例如：Acme 旗舰店', 'e.g. Acme Flagship Store', '例如：Acme 旗艦店')}
        />
      </section>

      {/* ── 三个勾选框：必选单独一组，可选成组且默认不勾（视觉上明确区分） ── */}
      <section className="mb-4 space-y-3">
        <label className="flex cursor-pointer items-start gap-2">
          <input
            id="reg-terms"
            data-testid="reg-terms"
            type="checkbox"
            checked={acceptTerms}
            onChange={(e) => {
              setAcceptTerms(e.target.checked);
              setErrorMsg('');
            }}
            className="mt-0.5"
          />
          <span className="text-xs text-text-secondary">
            <span className="mr-1.5 rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-white">
              {t('必选', 'Required', '必選')}
            </span>
            {t('我已阅读并同意', 'I have read and agree to the ', '我已閱讀並同意')}
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                setOpenDoc('user-agreement');
              }}
              className="mx-1 text-accent hover:underline cursor-pointer"
            >
              {t('用户协议')}
            </button>
            {t('与', 'and', '與')}
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                setOpenDoc('privacy-policy');
              }}
              className="mx-1 text-accent hover:underline cursor-pointer"
            >
              {t('隐私政策')}
            </button>
          </span>
        </label>

        <div className="rounded-lg border border-border bg-bg-base p-3">
          <p className="mb-2 text-[11px] font-medium text-text-tertiary">
            {t('可选设置', 'Optional', '可選設定')}
          </p>
          <div className="space-y-3">
        <label className="flex cursor-pointer items-start gap-2">
          <input
            id="reg-experience"
            data-testid="reg-experience"
            type="checkbox"
            checked={acceptExperience}
            onChange={(e) => setAcceptExperience(e.target.checked)}
            className="mt-0.5"
          />
          <span className="text-xs text-text-secondary">
            <span className="mr-1.5 rounded bg-bg-soft px-1.5 py-0.5 text-[10px] font-medium text-text-tertiary">
              {t('可选', 'Optional', '可選')}
            </span>
            {t('用户体验改进计划')}
            <span className="mt-0.5 block text-text-tertiary">
              {t(
                '帮助我们改进产品，让功能更贴合你的需要。',
                'Help us improve the product so it fits your needs better.',
                '幫助我們改善產品，讓功能更貼合你的需要。',
              )}{' '}
              <button
                type="button"
                data-testid="reg-experience-learn-more"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenDoc('experience-improvement');
                }}
                className="text-accent hover:underline"
              >
                {t('了解更多')}
              </button>
            </span>
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-2">
          <input
            id="reg-consent"
            data-testid="reg-consent"
            type="checkbox"
            checked={acceptMarketing}
            onChange={(e) => setAcceptMarketing(e.target.checked)}
            className="mt-0.5"
          />
          <span className="text-xs text-text-secondary">
            <span className="mr-1.5 rounded bg-bg-soft px-1.5 py-0.5 text-[10px] font-medium text-text-tertiary">
              {t('可选', 'Optional', '可選')}
            </span>
            {t('智能推荐服务')}
            <span className="mt-0.5 block text-text-tertiary">
              {t(
                '根据你的使用情况，推荐你可能感兴趣的功能与技巧。',
                'Recommend features and tips that may interest you, based on your use.',
                '依據你的使用情況，推薦你可能感興趣的功能與技巧。',
              )}
            </span>
          </span>
        </label>
          </div>
        </div>
      </section>

      {errorMsg ? (
        <div className="mt-3 text-xs text-danger" role="alert">
          {errorMsg}
        </div>
      ) : null}

      <button
        type="button"
        data-testid="reg-submit"
        disabled={creating || !emailPassed || !phonePassed}
        onClick={() => void submitCreateOrg()}
        className="mt-4 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60"
      >
        {creating ? t('正在创建…', 'Creating…', '正在建立…') : t('创建组织')}
      </button>

      <p className="mt-3 text-center text-xs text-text-tertiary">
        {t('已有账号？去登录')}
        <Link to="/login" className="ml-1 text-accent hover:underline">
          {t('立即登录')}
        </Link>
      </p>
      <div className="mt-3 flex items-center justify-between">
        <Link
          to="/login"
          data-testid="register-back-to-login"
          className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> {t('返回登录')}
        </Link>
        <Link
          to="/"
          className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
        >
          {t('返回官网')}
        </Link>
      </div>

      <Modal
        open={openDoc !== null}
        onClose={() => setOpenDoc(null)}
        title={getDocTitle(openDoc ?? 'user-agreement', lang)}
      >
        <div className="max-h-[70vh] overflow-y-auto">
          {renderMarkdown(getDocBody(openDoc ?? 'user-agreement', lang))}
        </div>
      </Modal>
    </Shell>
  );
}

/** 页面外壳（与登录页同一套浅色商务风：白卡 + border-border + shadow-default）。 */
function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  const { t } = useLang();
  return (
    <div className="min-h-dvh bg-bg-base flex items-center justify-center p-6">
      <div className="bg-white rounded-lg border border-border shadow-default p-8 w-full max-w-md">
        <div className="mb-1 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-white">
            <Radar className="h-4 w-4" />
          </span>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">{title}</h1>
        </div>
        <p className="mb-5 text-xs text-text-tertiary">
          {t('Acme Auth Demo · 新品开发决策中台', 'Acme Auth Demo · New Product Decision Platform', 'Acme Auth Demo · 新品開發決策中台')}
        </p>
        {children}
      </div>
    </div>
  );
}
