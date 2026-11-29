/**
 * 登录页 + 路由守卫（V6-T2 · 按运行模式分流；**V2.2 BugFix：两 Tab 分离**）。
 *
 * ## 页面形态（创始人真门实测后拍板）
 *
 * 顶部只有两个语义清晰的 Tab：**「密码登录」** / **「验证码登录/注册」**。
 * 绝不再把密码表单和验码表单上下叠在同一屏，也不再有"邮箱/手机号"两个名不副实的 Tab。
 *
 * - **密码登录 Tab**：一个通用输入框支持邮箱或手机号；手机号形态时显示国家/地区选择
 *   （校验与 `PhoneOtpPanel` 同源 `isValidPhone`），邮箱形态隐藏；密码 + 登录 + 忘记密码。
 *   密码失败明确报"密码错误"，**不自动展开验码区**（架构 §4.3）；连错 5 次给出改密引导。
 * - **验证码登录/注册 Tab**：国家/地区 + 联系方式（手机号或邮箱，Tab 内二选一）+ 发码 + 验码，
 *   新用户验码即注册（保底通道）。复用现有 `PhoneOtpPanel` / `InlineOtpPanel`，不新造验码逻辑。
 * - **注册入口两处**：页首导航 + 登录按钮下方，均直达 `/register`。
 *
 * 其余不变：demo 演示门、邮件回跳自动验码、条款闸口、会话收尾、权益发放、RequireAuth。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Radar } from 'lucide-react';
import { COUNTRY_CODES, findByIso, isSmsSupported } from '@/lib/countryCodes';
import { isAuthed, getCloudAuthUser, signIn } from '@/lib/auth';
import { isCloud } from '@/lib/mode';
import { verifyOtp } from '@/services/otpService';
import { isValidPhone } from '@/services/channels/sms';
import { parseEmailCallback } from '@/features/auth/emailCallback';
import { PhoneOtpPanel } from '@/features/auth/PhoneOtpPanel';
import { InlineOtpPanel } from '@/features/auth/InlineOtpPanel';
import { passwordSignIn } from '@/services/passwordAuthService';
import { grantSignupTrial } from '@/services/signupRewardService';
import { markPasswordSet, setAccountShapeFlag, setPasswordPromptFlag } from '@/lib/phoneAccount';
import { cn } from '@/lib/cn';
import { useLang } from '@/i18n/lang';
import { orgNameSuffixForLang } from '@/i18n/langStorage';
import { logger } from '@/lib/logger';
import {
  consumeTermsPendingEmail,
  hasAcceptedTerms,
  acceptTermsForCurrentUser,
  setTermsPendingEmail,
} from '@/services/termsService';
import { Modal } from '@/ui/Modal';
import { CountryCodeSelect } from '@/ui/CountryCodeSelect';
import {
  getDocBody,
  getDocTitle,
  renderMarkdown,
  type LegalDoc,
} from '@/features/auth/legalDocStub';

/** 邮件回跳的"发码前已勾选协议"意愿标记前缀（按邮箱隔离，防旧链接自动落同意）。 */
const TERMS_INTENT_PREFIX = 'orbit:terms-intent:';
const termsIntentKey = (email: string) => `${TERMS_INTENT_PREFIX}${email.trim().toLowerCase()}`;

/** 发码成功时记下"用户在发码前主动勾过协议"；隐私模式下静默（回跳会因此不自动验码，fail closed）。 */
function markTermsIntent(email: string): void {
  try {
    localStorage.setItem(termsIntentKey(email), String(Date.now()));
  } catch {
    /* 隐私模式下静默 */
  }
}

/** 回跳自动验码前检查意愿标记；没勾过就没资格自动落同意。 */
function hasTermsIntent(email: string): boolean {
  try {
    return localStorage.getItem(termsIntentKey(email)) !== null;
  } catch {
    return false;
  }
}

/** 验码成功后清掉标记：同一条旧邮件链接不能再自动走一次。 */
function clearTermsIntent(email: string): void {
  try {
    localStorage.removeItem(termsIntentKey(email));
  } catch {
    /* 隐私模式下静默 */
  }
}

/** 邮箱形态判据：只按用户输入里有没有 @ 分流，不猜账号是否已注册（§8 查重安全）。 */
function isEmailLike(value: string): boolean {
  return value.includes('@');
}

/** 邮箱格式的最低校验（只挡明显非法输入，不替代服务端验码）。 */
function isEmailFormatValid(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

type TermsCheckState = 'checking' | 'allowed' | 'blocked';

/**
 * 路由守卫：未登录 → 登录页；cloud 已登录但**条款库未同意 / 查询失败** → 同样回条款闸口。
 *
 * 这是进后台所有路径（刷新、深链、SPA 内 hash 跳转）的单一入口：只在登录页验码后查条款
 * 会漏掉"平台老用户已有组织、直接敲 #/app"这条路，所以这里必须再查一次。
 */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const cloud = isCloud();
  const authed = isAuthed();
  const { t } = useLang();
  const [termsState, setTermsState] = useState<TermsCheckState>(() =>
    cloud && authed ? 'checking' : 'allowed',
  );

  useEffect(() => {
    if (!cloud || !authed) {
      setTermsState('allowed');
      return;
    }
    let active = true;
    setTermsState('checking');
    void (async () => {
      try {
        const res = await hasAcceptedTerms();
        if (!active) return;
        if (res.ok && res.accepted) {
          setTermsState('allowed');
          return;
        }
        logger.error('[RequireAuth] 条款同意校验未通过', res);
        setTermsPendingEmail(getCloudAuthUser()?.email ?? '');
        setTermsState('blocked');
      } catch (err) {
        if (!active) return;
        logger.error('[RequireAuth] 条款同意校验抛异常', err);
        setTermsPendingEmail(getCloudAuthUser()?.email ?? '');
        setTermsState('blocked');
      }
    })();
    return () => {
      active = false;
    };
  }, [cloud, authed]);

  if (!authed) {
    return <Navigate to="/login" replace />;
  }
  if (!cloud || termsState === 'allowed') {
    return <>{children}</>;
  }
  if (termsState === 'checking') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg-base text-sm text-text-secondary" role="status">
        {t('正在校验服务条款同意状态…', 'Checking terms acceptance…', '正在驗證服務條款同意狀態…')}
      </div>
    );
  }
  return <Navigate to="/login" replace />;
}

/** 登录页两个语义 Tab（创始人拍板：绝不同屏叠两套表单）。 */
type LoginMode = 'password' | 'otp';
/** 验码 Tab 内的联系方式二选一。 */
type OtpChannel = 'phone' | 'email';

export function LoginPage() {
  const { lang, t } = useLang();
  const navigate = useNavigate();
  const cloud = isCloud();
  /** 组织名后缀唯一真相源：与 cloud 冷启动链共用同一份三语映射。 */
  const orgNameSuffix = orgNameSuffixForLang(lang);

  const [loginMode, setLoginMode] = useState<LoginMode>('password');
  const [otpChannel, setOtpChannel] = useState<OtpChannel>('phone');
  /** 密码 Tab 的通用凭据：邮箱或手机号（按是否含 @ 分流）。 */
  const [identifier, setIdentifier] = useState('');
  /** 凭据形态由用户显式选择，绝不随输入内容实时切换（打字横跳会让手机号@163.com 误判）。 */
  const [credentialKind, setCredentialKind] = useState<'email' | 'phone'>('email');
  /** 手机号形态时的国家/地区（ISO 而非拨号码：美/加同为 +1，用 ISO 才能区分）。 */
  const [countryIso, setCountryIso] = useState('CN');
  const [password, setPassword] = useState('');
  /** 验码 Tab 的邮箱（与密码 Tab 的 identifier 分离，避免手机号误带入邮箱验码）。 */
  const [otpEmail, setOtpEmail] = useState('');
  /** 密码连续失败次数：满 5 次给改密引导，成功登录清零。 */
  const [pwdFailCount, setPwdFailCount] = useState(0);
  /** 手机号形态密码失败后如实降级提示（平台可能不接受手机号作 username）。 */
  const [phoneUnsupported, setPhoneUnsupported] = useState(false);
  const [identifierErr, setIdentifierErr] = useState(false);
  const [pwdErr, setPwdErr] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  /** 服务条款同意：默认 false，绝不"继续即视为同意"。 */
  const [acceptTerms, setAcceptTerms] = useState(false);
  /** 防呆：未勾条款就点登录时高亮条款框，勾上即清。 */
  const [termsWarn, setTermsWarn] = useState(false);
  const [openDoc, setOpenDoc] = useState<LegalDoc | null>(null);

  const phoneShape = credentialKind === 'phone';
  /** 国家码选择器与校验、发码闸门共用同一张数据源。 */
  const selectedCountry = findByIso(countryIso) ?? COUNTRY_CODES[0];
  const countryCode = selectedCountry.code;
  const smsSupported = isSmsSupported(countryCode);
  const smsUnsupportedMsg = t(
    '该国家/地区暂未开通短信验证，请选择中国大陆 +86。',
    'SMS verification is not available for this country/region. Please select Chinese mainland +86.',
    '該國家/地區暫未開通簡訊驗證，請選擇中國大陸 +86。',
  );
  const identifierValid = phoneShape
    ? isValidPhone(countryCode, identifier.trim())
    : isEmailFormatValid(identifier.trim());

  /**
   * 非 +86 闸门：只给提示、绝不提交。密码通道本身只用裸号、不传 countryCode，
   * 但"选了没开通的国家还让登录"会误导用户，所以在两个 submit 入口统一拦下。
   */
  const blockUnsupportedCountry = (): boolean => {
    if (phoneShape && !isSmsSupported(countryCode)) {
      setIdentifierErr(true);
      setErrorMsg(smsUnsupportedMsg);
      return true;
    }
    return false;
  };

  /* ─────────────── demo：本地演示门（不校验凭据） ─────────────── */
  const submitDemo = () => {
    if (blockUnsupportedCountry()) return;
    const badIdentifier = identifier.trim() === '';
    const badPwd = password.trim() === '';
    setIdentifierErr(badIdentifier);
    setPwdErr(badPwd);
    if (badIdentifier || badPwd) return;
    signIn();
    navigate('/app');
  };

  /**
   * 保底注册 / 密码登录成功后的**非阻断权益收尾**（Q9）。
   * 只在会话与组织上下文就绪后调用；失败只记日志，绝不阻断进工作台。
   */
  const maybeGrantTrial = useCallback(async () => {
    try {
      const res = await grantSignupTrial();
      if (!res.ok) {
        logger.error('[LoginPage] 权益发放失败（不阻断进工作台）', res);
      }
    } catch (err) {
      logger.error('[LoginPage] 权益发放抛异常（不阻断进工作台）', err);
    }
  }, []);

  /**
   * 验码成功后的**唯一收尾点**（页内输码、邮件回跳、手机号真通道共用）。
   * 顺序固定：条款同意 → 判重/建组织 → 权益收尾 → 进后台。
   *
   * `isExistingUser` 来自发码/验码回执：新用户验码即建号，必须落启动台完成
   * 「新建项目」引导；老用户保持原落点 /app（不动老用户登录体验）。
   */
  const afterEmailVerified = useCallback(
    async (
      verifiedEmail: string,
      phone?: string,
      viaCode: boolean = false,
      isExistingUser: boolean = true,
      /**
       * 本次验码是否伴随密码设置（显式意图，不从 isExistingUser 猜）。
       * 只有 InlineOtpPanel 的新邮箱用户会传 true；手机号验码与邮件回跳都不带密码。
       */
      passwordWasSet: boolean = false,
    ) => {
      setBusy(true);
      setErrorMsg('');
      try {
        const terms = await acceptTermsForCurrentUser();
        if (!terms.ok) {
          logger.error('[LoginPage] 条款同意写入失败', terms);
          setErrorMsg(
            t(
              '条款同意未能保存，请重试。',
              'Your terms acceptance could not be saved. Please try again.',
              '條款同意未能儲存，請重試。',
            ),
          );
          return;
        }

        const { ensureOrgOrCreateForVerifiedUser } = await import('@/services/registrationService');
        const org = phone
          ? await ensureOrgOrCreateForVerifiedUser(verifiedEmail, orgNameSuffix, phone)
          : await ensureOrgOrCreateForVerifiedUser(verifiedEmail, orgNameSuffix);
        if (!org.ok) {
          logger.error('[LoginPage] 登录后空间准备失败', org);
          setErrorMsg(
            org.code === 'SESSION_MISMATCH'
              ? t(
                  '当前会话与刚验证的邮箱不一致，请重新发送验证码后再试。',
                  'The current session does not match the email you just verified. Please request a new code.',
                  '目前工作階段與剛驗證的信箱不一致，請重新傳送驗證碼後再試。',
                )
              : org.code === 'ORG_CONTEXT_QUERY_FAILED'
                ? t(
                    '账号组织信息读取失败，请稍后重试。',
                    "Could not read your account's organization details. Please try again.",
                    '帳號組織資訊讀取失敗，請稍後再試。',
                  )
                : t(
                    '创建空间失败，请稍后重试。',
                    'Could not create your workspace. Please try again.',
                    '無法建立工作空間，請稍後再試。',
                  ),
          );
          return;
        }

        // 会话与组织上下文就绪：此时发权益才是"首次注册并登录"，失败也不阻断。
        await maybeGrantTrial();

        clearTermsIntent(verifiedEmail);
        // 只有"本次验码确实没设密码"才写提示：手机号验码、邮件回跳确认链接都不带密码；
        // InlineOtpPanel 的新邮箱用户已经 signUp(token+password)，不该再被提示设密码。
        // 密码成功路径 viaCode=false 已有密码，不写 flag。空邮箱由 setPasswordPromptFlag
        // 自行跳过（纯手机号账号由 PhoneSecurityGuide 负责绑邮箱+设密码）。
        if (viaCode && !passwordWasSet) {
          setPasswordPromptFlag(getCloudAuthUser()?.id ?? '', verifiedEmail);
        }
        // 任何真的设过密码的成功路径都落持久标记，供个人中心首次设密码卡退场。
        if (passwordWasSet) {
          markPasswordSet(getCloudAuthUser()?.id ?? '');
        }
        // 建号时账号形态已知（手机验码带 phone，邮箱验码只有 email），写成 uid 隔离的
        // 权威标记供工作台渲染安全引导卡；SDK 首帧失败也不再靠探测猜。仅新用户写，
        // 老账号不动，避免覆盖历史用户现状；uid/形态任一为空则跳过，不留脏数据。
        if (!isExistingUser) {
          const uid = getCloudAuthUser()?.id ?? '';
          const shape = phone?.trim() ? 'phone' : verifiedEmail.trim() ? 'email' : null;
          if (uid !== '' && shape !== null) {
            setAccountShapeFlag(uid, shape);
          }
        }
        // 验码建号的新用户直接落 /app 会跳过「新建项目」全屏启动台；老用户不受影响。
        navigate(isExistingUser ? '/app' : '/app/onboarding', { replace: true });
      } catch (err) {
        logger.error('[LoginPage] 验码后收尾抛异常', err);
        setErrorMsg(
          t(
            '进入空间时出错，请稍后重试。',
            'Something went wrong while opening your workspace. Please try again.',
            '進入工作空間時發生錯誤，請稍後再試。',
          ),
        );
      } finally {
        setBusy(false);
      }
    },
    [maybeGrantTrial, navigate, orgNameSuffix, t],
  );

  /**
   * 邮件回跳参数：点开验证邮件 → `#/login?email=…&vc=…&code=…` → 自动验码一次。
   * 没有发码前勾选意愿标记（旧链接 / 直接拼 URL）时绝不自动验码、绝不自动落同意。
   */
  const routerLocation = useLocation();
  const emailCallback = useMemo(
    () => (cloud ? parseEmailCallback(routerLocation.search || window.location.hash) : null),
    [cloud, routerLocation.search],
  );
  const emailCallbackUsed = useRef(false);

  useEffect(() => {
    if (!emailCallback || emailCallbackUsed.current) return;
    setLoginMode('otp');
    setOtpChannel('email');
    setOtpEmail(emailCallback.email);
    setIdentifier(emailCallback.email);

    if (!hasTermsIntent(emailCallback.email) || !acceptTerms) {
      setErrorMsg(
        t(
          '请先阅读并同意服务条款，再完成邮箱验证。',
          'Please read and accept the terms before completing email verification.',
          '請先閱讀並同意服務條款，再完成信箱驗證。',
        ),
      );
      return;
    }

    emailCallbackUsed.current = true;
    void (async () => {
      setBusy(true);
      setErrorMsg('');
      try {
        const res = await verifyOtp({
          kind: 'email',
          email: emailCallback.email,
          token: emailCallback.verificationCode,
          isExistingUser: emailCallback.isExistingUser,
          verificationId: emailCallback.verificationId,
        });
        if (!res.ok) {
          setErrorMsg(res.message);
          return;
        }
        // 邮件确认链接不带密码输入，确实没设过密码 → 仍需提示。
        await afterEmailVerified(emailCallback.email, undefined, true, emailCallback.isExistingUser, false);
      } catch (err) {
        logger.error('[LoginPage] email callback auto-verify failed', err);
        setErrorMsg(
          t(
            '邮箱验证没完成，请重新发送验证码。',
            'Email verification did not complete. Please request a new code.',
            '信箱驗證未完成，請重新傳送驗證碼。',
          ),
        );
      } finally {
        setBusy(false);
      }
    })();
  }, [acceptTerms, afterEmailVerified, emailCallback, t]);

  /** 已登录但无组织被踢回：空串（手机号账号）落验码 Tab 的手机通道，否则预填邮箱到密码 Tab。 */
  useEffect(() => {
    if (!cloud || emailCallback) return;
    const pendingEmail = consumeTermsPendingEmail();
    if (pendingEmail === null) return;
    if (pendingEmail === '') {
      setLoginMode('otp');
      setOtpChannel('phone');
    } else {
      setIdentifier(pendingEmail);
      setLoginMode('password');
    }
    setErrorMsg('');
    setBusy(false);
  }, [cloud, emailCallback]);

  /**
   * 密码登录（邮箱 / 手机号同一个输入框）。
   *
   * Q5：任何失败都折叠成明确报错"密码错误"，不赌上游 code/message、不自动展开验码区。
   * 手机号形态额外给如实降级提示：平台可能不接受手机号作 `/v1/signin` 的 username，
   * 用已登记文案提示并一键切到验证码 Tab；绝不假装能用。
   */
  const submitPassword = async () => {
    if (blockUnsupportedCountry()) return;
    if (!cloud) {
      submitDemo();
      return;
    }
    // 条款闸口：未勾选同意不得登录（与验码通道的 termsAgreed 拦截同一口径）
    if (!acceptTerms) {
      setErrorMsg(t('请先勾选同意《用户协议》与《隐私政策》，再登录。', 'Please tick the agreement to the Terms and Privacy Policy before signing in.', '請先勾選同意《使用者協議》與《隱私權政策》，再登入。'));
      return;
    }
    const value = identifier.trim();
    setIdentifierErr(value === '' || !identifierValid);
    setPwdErr(password.trim() === '');
    if (value === '' || !identifierValid || password.trim() === '') return;

    setBusy(true);
    setErrorMsg('');
    setPhoneUnsupported(false);
    try {
      // SDK 类型层字段名是 email；这里依赖上游 username 的邮箱/手机/用户名三形态，
      // 真门是否接受手机号待实测（见文件头与本函数下方降级提示）。
      const res = await passwordSignIn(value, password);
      if (!res.ok) {
        setErrorMsg(t('密码错误'));
        if (phoneShape) setPhoneUnsupported(true);
        setPwdFailCount((n) => n + 1);
        return;
      }
      setPwdFailCount(0);
      await afterEmailVerified(res.user.email || value, phoneShape ? value : undefined);
    } catch (err) {
      logger.error('[LoginPage] passwordSignIn threw', err);
      setErrorMsg(t('登录未完成，请稍后重试。'));
      if (phoneShape) setPhoneUnsupported(true);
      setPwdFailCount((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  /** 从密码 Tab 切到验码 Tab：按当前输入形态预选手机/邮箱子通道。 */
  const switchToOtpTab = () => {
    setLoginMode('otp');
    const shape = identifier.trim() !== '' && isEmailLike(identifier) ? 'email' : 'phone';
    setOtpChannel(shape);
    if (shape === 'email') setOtpEmail(identifier.trim());
    setErrorMsg('');
  };

  /** Tab 切换：只切一个表单，另一套表单卸载，绝不同屏。 */
  const changeLoginMode = (next: LoginMode) => {
    setLoginMode(next);
    setIdentifierErr(false);
    setPwdErr(false);
    setErrorMsg('');
  };

  /** 验码 Tab 内切换联系方式：邮箱预填用户已输入的邮箱（若有）。 */
  const changeOtpChannel = (next: OtpChannel) => {
    setOtpChannel(next);
    if (next === 'email' && isEmailLike(identifier)) setOtpEmail(identifier.trim());
    setErrorMsg('');
  };

  /**
   * 两个验码面板未勾条款点发码/验码时的统一防呆回调（与密码通道同一口径）：
   * 按钮保持可点，点了给明确提示 + 高亮条款框，不给静默禁用。
   */
  const handleTermsBlocked = () => {
    setTermsWarn(true);
    setErrorMsg(t('请先勾选同意《用户协议》与《隐私政策》，再继续。', 'Please tick the agreement to the Terms and Privacy Policy first.', '請先勾選同意《使用者協議》與《隱私權政策》，再繼續。'));
  };

  return (
    <div className="min-h-dvh bg-bg-base flex items-center justify-center p-6">
      <div data-testid="login-card" className="bg-white rounded-lg border border-border shadow-default p-8 w-full max-w-sm">
        {/* 页首注册入口（第一处） */}
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-white">
              <Radar className="h-4 w-4" />
            </span>
            <h1 className="text-lg font-semibold text-text-primary tracking-tight">
              {t('登录 Acme Auth Demo')}
            </h1>
          </div>
          <Link
            to="/register"
            data-testid="register-nav-link"
            role="link"
            className="text-xs text-accent hover:underline"
          >
            {t('免费注册')}
          </Link>
        </div>
        <p className="text-xs text-text-tertiary mb-4">{t('Acme Auth Demo · 新品开发决策中台')}</p>

        {emailCallback && busy ? (
          <p className="text-xs text-text-secondary mb-3">
            {t('正在完成邮箱验证…', 'Completing email verification…', '正在完成信箱驗證…')}
          </p>
        ) : null}

        {/* 两个语义 Tab：密码登录 / 验证码登录/注册 */}
        <div className="flex gap-1 mb-4 rounded-lg bg-bg-base p-1" role="tablist">
          <button
            type="button"
            role="tab"
            data-testid="tab-password"
            aria-selected={loginMode === 'password'}
            onClick={() => changeLoginMode('password')}
            className={cn(
              'flex-1 rounded-md px-3 py-1.5 text-xs transition-colors cursor-pointer',
              loginMode === 'password'
                ? 'bg-white text-text-primary shadow-subtle'
                : 'text-text-secondary hover:text-text-primary',
            )}
          >
            {t('密码登录')}
          </button>
          <button
            type="button"
            role="tab"
            data-testid="tab-otp"
            aria-selected={loginMode === 'otp'}
            onClick={() => changeLoginMode('otp')}
            className={cn(
              'flex-1 rounded-md px-3 py-1.5 text-xs transition-colors cursor-pointer',
              loginMode === 'otp'
                ? 'bg-white text-text-primary shadow-subtle'
                : 'text-text-secondary hover:text-text-primary',
            )}
          >
            {t('验证码登录/注册')}
          </button>
        </div>

        {loginMode === 'password' ? (
          <>
            {/* 凭据形态由用户显式选，不随打字跳变（含 @ 的手机号邮箱也不会误判） */}
            <div className="mb-2 flex gap-2" role="tablist" aria-label={t('登录凭据类型')}>
              <button
                type="button"
                role="tab"
                data-testid="credential-email"
                aria-selected={credentialKind === 'email'}
                onClick={() => {
                  setCredentialKind('email');
                  setIdentifier('');
                  setIdentifierErr(false);
                  setPhoneUnsupported(false);
                }}
                className={cn(
                  'flex-1 rounded-md px-3 py-1.5 text-xs transition-colors cursor-pointer',
                  credentialKind === 'email'
                    ? 'bg-white text-text-primary shadow-subtle'
                    : 'text-text-secondary hover:text-text-primary',
                )}
              >
                {t('邮箱')}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="credential-phone"
                aria-selected={credentialKind === 'phone'}
                onClick={() => {
                  setCredentialKind('phone');
                  setIdentifier('');
                  setIdentifierErr(false);
                  setPhoneUnsupported(false);
                }}
                className={cn(
                  'flex-1 rounded-md px-3 py-1.5 text-xs transition-colors cursor-pointer',
                  credentialKind === 'phone'
                    ? 'bg-white text-text-primary shadow-subtle'
                    : 'text-text-secondary hover:text-text-primary',
                )}
              >
                {t('手机号')}
              </button>
            </div>
            <label className="block text-sm text-text-secondary mb-1" htmlFor="login-identifier">
              {credentialKind === 'phone' ? t('手机号') : t('邮箱地址')}
            </label>
            <div className="mb-1 flex items-center gap-2">
              {phoneShape ? (
                <div className="w-24 flex-shrink-0">
                  <CountryCodeSelect
                    value={countryIso}
                    onChange={(iso) => {
                      setCountryIso(iso);
                      setIdentifierErr(false);
                      setErrorMsg(isSmsSupported(findByIso(iso)?.code ?? '') ? '' : smsUnsupportedMsg);
                    }}
                    testId="login-country"
                    ariaLabel={t('国家 / 地区', 'Country / Region', '國家 / 地區')}
                  />
                </div>
              ) : null}
              <input
                id="login-identifier"
                data-testid="login-identifier"
                type="text"
                value={identifier}
                onChange={(e) => {
                  setIdentifier(e.target.value);
                  setIdentifierErr(false);
                  setPhoneUnsupported(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (!cloud) submitDemo();
                    else void submitPassword();
                  }
                }}
                placeholder={credentialKind === 'phone' ? '13800000000' : 'you@example.com'}
                className={cn('flex-1', identifierErr && 'border-danger')}
                aria-invalid={identifierErr || undefined}
              />
            </div>
            {identifierErr ? (
              <div className="text-xs text-danger mb-2">
                {phoneShape
                  ? smsSupported
                    ? t('手机号格式不正确，请输入 11 位中国大陆手机号。')
                    : smsUnsupportedMsg
                  : t('请填写邮箱')}
              </div>
            ) : null}

            <label className="block text-sm text-text-secondary mb-1 mt-3" htmlFor="login-password">
              {t('密码')}
            </label>
            <input
              id="login-password"
              data-testid="login-password"
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPwdErr(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (!cloud) submitDemo();
                  else void submitPassword();
                }
              }}
              placeholder={t('输入密码')}
              className={cn('mb-1', pwdErr && 'border-danger')}
              aria-invalid={pwdErr || undefined}
            />
            {pwdErr ? <div className="text-xs text-danger mb-2">{t('请输入密码')}</div> : null}

            {cloud ? (
              <Link
                to="/forgot-password"
                data-testid="forgot-password-link"
                className="inline-block text-xs text-accent hover:underline"
              >
                {t('忘记密码？')}
              </Link>
            ) : null}

            <button
              type="button"
              data-testid="login-submit"
              disabled={busy}
              onClick={() => {
                // 条款闸口（防呆）：按钮不禁用——禁用按钮点了没反应，用户不知道为什么。
                // 未勾时给明确提示 + 高亮条款框；handler 内真拦截（源码守卫断言此分支存在）。
                if (cloud && !acceptTerms) {
                  setTermsWarn(true);
                  setErrorMsg(t('请先勾选同意《用户协议》与《隐私政策》，再登录。', 'Please tick the agreement to the Terms and Privacy Policy before signing in.', '請先勾選同意《使用者協議》與《隱私權政策》，再登入。'));
                  return;
                }
                if (!cloud) submitDemo();
                else void submitPassword();
              }}
              className="mt-4 w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover cursor-pointer disabled:opacity-60"
            >
              {t('登录')}
            </button>

            {/* 注册入口（第二处）：登录按钮下方直达注册页 */}
            <p className="mt-2 text-center text-xs text-text-secondary">
              <Link
                to="/register"
                data-testid="register-under-login"
                role="link"
                className="text-accent hover:underline"
              >
                {t('还没有账号？免费注册')}
              </Link>
            </p>

            {/* 失败提示横幅：客户端全局最多一个。连错 ≥5 次时从「暂不可用」升级为
                「重设密码」横幅（创始人 11-27 口径），不再并行显示两条。 */}
            {pwdFailCount >= 5 ? (
              <div
                data-testid="login-password-reset-hint"
                data-emphasized="true"
                className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-3"
              >
                <p className="text-xs text-warning-deep">{t('密码连续输错多次，建议立即重设密码')}</p>
                <button
                  type="button"
                  data-testid="switch-to-otp-after-fail"
                  onClick={switchToOtpTab}
                  className="mt-1 text-xs font-medium text-accent-deep underline underline-offset-2"
                >
                  {t('切到验证码登录')}
                </button>
              </div>
            ) : phoneUnsupported ? (
              <div data-testid="phone-password-unsupported" className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
                <p className="text-xs text-warning-deep">{t('手机号密码登录暂不可用，请确认密码或改用验证码')}</p>
                <button
                  type="button"
                  data-testid="phone-password-switch-otp"
                  onClick={switchToOtpTab}
                  className="mt-1 text-xs font-medium text-accent-deep underline underline-offset-2"
                >
                  {t('切到验证码登录')}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {/* 验码 Tab 内二选一：手机号 / 邮箱；只渲染一套表单 */}
            <div className="flex gap-1 mb-3 rounded-lg bg-bg-base p-1" role="tablist">
              <button
                type="button"
                role="tab"
                data-testid="otp-channel-phone"
                aria-selected={otpChannel === 'phone'}
                onClick={() => changeOtpChannel('phone')}
                className={cn(
                  'flex-1 rounded-md px-3 py-1.5 text-xs transition-colors cursor-pointer',
                  otpChannel === 'phone'
                    ? 'bg-white text-text-primary shadow-subtle'
                    : 'text-text-secondary hover:text-text-primary',
                )}
              >
                {t('手机号', 'Phone', '手機號')}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="otp-channel-email"
                aria-selected={otpChannel === 'email'}
                onClick={() => changeOtpChannel('email')}
                className={cn(
                  'flex-1 rounded-md px-3 py-1.5 text-xs transition-colors cursor-pointer',
                  otpChannel === 'email'
                    ? 'bg-white text-text-primary shadow-subtle'
                    : 'text-text-secondary hover:text-text-primary',
                )}
              >
                {t('邮箱', 'Email', '信箱')}
              </button>
            </div>

            {otpChannel === 'phone' ? (
              <PhoneOtpPanel
                submitLabel={t('验证并进入')}
                busy={busy}
                termsAgreed={cloud ? acceptTerms : true}
                onTermsBlocked={handleTermsBlocked}
                forceResetHint={pwdFailCount >= 5}
                onVerified={(payload) => {
                  if (cloud && !acceptTerms) {
                    setErrorMsg(
                      t(
                        '请先阅读并同意服务条款，再完成验证。',
                        'Please read and accept the terms before verifying.',
                        '請先閱讀並同意服務條款，再完成驗證。',
                      ),
                    );
                    return;
                  }
                  if (payload.provenance === 'simulated') {
                    signIn();
                    navigate('/app');
                    return;
                  }
                  void (async () => {
                    setBusy(true);
                    try {
                      // 手机验码面板没有密码输入框 → 显式 false，仍写设密码提示。
                      await afterEmailVerified(
                        getCloudAuthUser()?.email ?? '',
                        payload.phone,
                        true,
                        payload.isExistingUser,
                        false,
                      );
                    } finally {
                      setBusy(false);
                    }
                  })();
                }}
              />
            ) : (
              <InlineOtpPanel
                email={otpEmail}
                showEmailInput
                termsAgreed={cloud ? acceptTerms : true}
                onTermsBlocked={handleTermsBlocked}
                forceResetHint={pwdFailCount >= 5}
                onVerified={({ email: verifiedEmail, isExistingUser, passwordWasSet }) => {
                  void afterEmailVerified(verifiedEmail, undefined, true, isExistingUser, passwordWasSet);
                }}
                onCollapse={() => changeLoginMode('password')}
                onGoResetPassword={(resetEmail) => {
                  navigate(`/forgot-password?email=${encodeURIComponent(resetEmail)}`);
                }}
              />
            )}

            <p className="mt-2 text-center text-xs text-text-secondary">
              <Link
                to="/register"
                data-testid="register-under-otp"
                role="link"
                className="text-accent hover:underline"
              >
                {t('还没有账号？免费注册')}
              </Link>
            </p>
          </>
        )}

        {/* 条款闸口：两 Tab 共用同一个 acceptTerms，默认不勾，不勾不视为同意 */}
        <label
          data-testid="login-terms-row"
          className={`flex items-start gap-2 cursor-pointer mt-4 rounded p-2 -m-2 transition-colors ${termsWarn && !acceptTerms ? 'bg-danger/10 ring-1 ring-danger' : ''}`}
        >
          <input
            id="login-terms"
            data-testid="login-terms"
            type="checkbox"
            checked={acceptTerms}
            aria-invalid={termsWarn && !acceptTerms}
            onChange={(e) => {
              setAcceptTerms(e.target.checked);
              if (e.target.checked && emailCallback) markTermsIntent(emailCallback.email);
              if (e.target.checked) setTermsWarn(false);
              setErrorMsg('');
            }}
            className="mt-0.5"
          />
          <span className="text-xs text-text-secondary">
            {t('我已阅读并同意', 'I have read and agree to the ', '我已閱讀並同意')}
            {'《'}
            <button type="button" onClick={() => setOpenDoc('user-agreement')} className="text-accent hover:underline cursor-pointer">
              {t('用户协议', 'User Agreement', '使用者協議')}
            </button>
            {'》'}
            {t('与', ' and ', '與')}
            {'《'}
            <button type="button" onClick={() => setOpenDoc('privacy-policy')} className="text-accent hover:underline cursor-pointer">
              {t('隐私政策', 'Privacy Policy', '隱私政策')}
            </button>
            {'》'}
          </span>
        </label>

        {errorMsg ? <div className="text-xs text-danger mt-3" role="alert">{errorMsg}</div> : null}

        {cloud ? (
          <p className="text-xs text-text-tertiary mt-4 text-center">
            {t(
              '首次登录，将为您自动注册并创建空间。',
              "On first sign-in, we'll register you automatically and create your workspace.",
              '首次登入，將為您自動註冊並建立空間。',
            )}
          </p>
        ) : (
          <p className="text-xs text-text-tertiary mt-4 text-center">
            {t('演示环境：本地演示门，凭据不校验（真实鉴权在云端环境提供）')}
          </p>
        )}

        <Link
          to="/"
          className="mt-3 inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> {t('返回官网')}
        </Link>

        <Modal
          open={openDoc !== null}
          onClose={() => setOpenDoc(null)}
          title={getDocTitle(openDoc ?? 'user-agreement', lang)}
        >
          <div className="max-h-[70vh] overflow-y-auto">
            {renderMarkdown(getDocBody(openDoc ?? 'user-agreement', lang))}
          </div>
        </Modal>
      </div>
    </div>
  );
}
