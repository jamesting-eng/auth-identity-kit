/**
 * 手机号用户账号安全引导卡（密码登录 T04 · R7/Q1）。
 *
 * 形态：**居中弹窗**（Modal + 遮罩），可跳过；点右上角 X / Esc / 底部跳过按钮均为跳过（创始人 Q1）。
 * 两步有依赖：
 *   ① 绑定邮箱 → 跳 `/app/profile?focus=account-setup`（个人中心安全设置区的向导），
 *      复用已建换绑链路；本组件**不重写发码/验码/落库**。
 *   ② 设置密码 → **仅当 `listMyRequests()` 出现 S6（已生效）才解锁**，
 *      同样跳 `account-setup`；向导现只做"绑邮箱一步"，绑好后由它给出跳
 *      `/forgot-password?email=...` 的链接走邮件重设码设密码。
 *      未生效时禁用且显示"待邮箱绑定生效"，**绝不出现"已可设密码"字样**（PRD R7-AC3 / 架构 §2.5）。
 *
 * 现行口径（v3 创始人定稿）：向导只做绑邮箱一步，设密码走 `/forgot-password` 邮件重设；
 * 曾做的"同页两步向导、就地发邮件重设码、不跳重置页"因用户反馈"反复输两次验码反人类"被否决回退。
 * 平台没有「一次验证码同时绑邮箱+设密码」或「已登录会话免验证码设密码」的方法，两个验证码是客观限制。
 * 本组件**不写 done flag**——真正完成由向导成功后决定；点按钮只把步骤②置「进行中」并跳转。
 *
 * 状态可见（R7-AC2）：两步各显示 未开始 / 进行中 / 待生效 / 已完成。
 * 跳过写 `skipped=true` **仅表示本次关掉**：该字段保留在持久化形态里但不再作为弹出闸门，
 * 下次登录工作台默认再弹，直到账号两通道齐全（形态探测 phoneOnly/emailOnly 都为 false）才退场。
 * 工作台用 {@link PhoneGuideReopen} 常驻入口随时再唤起（R11 并入 R7）。
 *
 * i18n：用户可见文案一律单参 `t('简体原文')` + 双词典登记。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Modal } from '@/ui/Modal';
import { Button } from '@/ui/Button';
import { useLang } from '@/i18n/lang';
import { getLastRebindListError, listMyRequests } from '@/services/rebindService';
import { writePhoneGuideState } from '@/lib/phoneAccount';
import type { RebindRequestRow } from '@/types/rebind';

/** 四态（与架构 §3.5 `GuideStep` 同词）。 */
export type GuideStep = 'not-started' | 'in-progress' | 'pending' | 'done';

export interface PhoneSecurityGuideProps {
  /** 当前 uid，本地引导状态按它隔离。 */
  uid: string;
  /** 已生效邮箱（SDK 原始 user.email）；未给则从 S6 申请行的 new_value 读。 */
  boundEmail?: string | null;
  /** 跳过 / 完成后通知工作台收起本卡。 */
  onDismiss: () => void;
}

const STEP_TITLES = { bind: '绑定邮箱', password: '设置密码' } as const;
/** 如实告知：验码后立即生效（B 方案自助即时换绑）。 */
const DELAY_HINT = '邮箱绑定验码后立即生效，生效后即可设置密码';
/** S5 处理中文案。 */
const PENDING_HINT = '邮箱绑定正在处理中，生效后即可设置密码';

/** 从申请行推导步骤①状态：S6 完成 > S5 待生效 > S7/S8 需重申请 > 无行未开始。 */
function deriveStep1(rows: RebindRequestRow[]): GuideStep {
  const emailRows = rows.filter((row) => row.kind === 'email');
  if (emailRows.some((row) => row.status === 'S6')) return 'done';
  if (emailRows.some((row) => row.status === 'S5')) return 'pending';
  if (emailRows.some((row) => row.status === 'S7' || row.status === 'S8')) return 'in-progress';
  return 'not-started';
}

/** 手机号用户账号安全引导卡。 */
export function PhoneSecurityGuide({ uid, boundEmail, onDismiss }: PhoneSecurityGuideProps) {
  const { t } = useLang();
  const navigate = useNavigate();
  const [rows, setRows] = useState<RebindRequestRow[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [step1, setStep1] = useState<GuideStep>('not-started');
  const [step2, setStep2] = useState<GuideStep>('not-started');
  const [activeEmail, setActiveEmail] = useState('');

  /* 绑定状态只读 listMyRequests()：S5/S6/S7/S8 由库里说话，前端不猜、不写。 */
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await listMyRequests();
        if (!alive) return;
        setRows(list);
        setListError(getLastRebindListError());
        const nextStep = deriveStep1(list);
        setStep1(nextStep);
        if (nextStep === 'done') {
          const effective = list.find((row) => row.kind === 'email' && row.status === 'S6');
          setActiveEmail((boundEmail ?? effective?.new_value ?? '').trim());
        } else {
          setActiveEmail('');
        }
      } catch {
        if (alive) setListError('读取申请记录失败，请稍后重试。');
      }
    })();
    return () => {
      alive = false;
    };
  }, [boundEmail]);

  /** 步骤②解锁的唯一条件：步骤① S6 已生效，且拿得到新邮箱。 */
  const unlocked = step1 === 'done' && activeEmail !== '';
  /** 两步共用同一深链锚点：个人中心安全设置区的账号向导（现只做绑邮箱一步）。 */
  const setupHref = '/app/profile?focus=account-setup';
  const failed = rows.some(
    (row) => row.kind === 'email' && (row.status === 'S7' || row.status === 'S8'),
  );
  const stepLabel = (step: GuideStep): string =>
    step === 'not-started'
      ? t('未开始')
      : step === 'in-progress'
        ? t('进行中')
        : step === 'pending'
          ? t('待生效')
          : t('已完成');

  /** 跳过：写本地标记并收起本次；下次登录不看该标记（见文件头注释），工作台保留「再次唤起」入口。 */
  const skip = () => {
    writePhoneGuideState(uid, { skipped: true });
    onDismiss();
  };

  /** 步骤①：只负责深链到个人中心同页向导，发码/验码/落库全复用现有链路。 */
  const goBind = () => {
    if (step1 === 'pending' || step1 === 'done') return;
    setStep1('in-progress');
    navigate(setupHref);
  };

  /**
   * 步骤②：跳个人中心向导；现行向导只绑邮箱，设密码由它给的 /forgot-password 链接完成。
   * 只置「进行中」并跳转；**不写 done flag**——真正完成由向导成功后决定（[112] 一次性 flag 不能误标）。
   */
  const goSetup = () => {
    setStep2('in-progress');
    navigate(setupHref);
    onDismiss();
  };

  return (
    <Modal open onClose={skip} title={t('账号安全引导')} widthClass="max-w-xl">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <ShieldCheck className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-text-primary">
            {t('为保障账号安全，请先绑定邮箱并设置密码')}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-text-secondary">{t(DELAY_HINT)}</p>
        </div>
      </div>

      <ol className="mt-4 space-y-3">
        <li className="rounded-lg border border-border bg-bg-soft p-3" data-testid="phone-guide-step1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-text-primary">{t(STEP_TITLES.bind)}</span>
            <span className="badge bg-bg-hover text-text-secondary" data-testid="phone-guide-step1-state">
              {stepLabel(step1)}
            </span>
          </div>
          {step1 === 'pending' ? (
            <p className="mt-2 rounded bg-warning/10 p-2 text-xs text-warning-hover" role="status">
              {t(PENDING_HINT)}
            </p>
          ) : null}
          {failed ? (
            <p className="mt-2 rounded bg-danger/10 p-2 text-xs text-danger" role="alert">
              {t('邮箱绑定未成功，请重新申请。')}
            </p>
          ) : null}
          {listError !== null ? (
            <p className="mt-2 rounded bg-danger/10 p-2 text-xs text-danger" role="alert">
              {t(listError)}
            </p>
          ) : null}
          {step1 !== 'done' && step1 !== 'pending' ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button text={t(STEP_TITLES.bind)} color="primary" onClick={goBind} />
              {failed ? (
                <Button text={t('重新申请')} variant="soft" onClick={goBind} />
              ) : null}
            </div>
          ) : null}
        </li>

        <li className="rounded-lg border border-border bg-bg-soft p-3" data-testid="phone-guide-step2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-text-primary">{t(STEP_TITLES.password)}</span>
            <span className="badge bg-bg-hover text-text-secondary" data-testid="phone-guide-step2-state">
              {stepLabel(step2)}
            </span>
          </div>
          {unlocked ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="phone-guide-set-password"
                onClick={goSetup}
                className="inline-flex items-center rounded bg-accent px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover"
              >
                {t('去设置密码')}
              </button>
              <Button text={t('我已完成设置')} variant="soft" onClick={goSetup} />
            </div>
          ) : (
            <>
              {/* 门禁：没有 S6 就只能看到「待邮箱绑定生效」，绝不出现「已可设密码」 */}
              <p className="mt-1 text-xs text-text-secondary" data-testid="phone-guide-lock-hint">
                {t('待邮箱绑定生效')}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  text={t('去设置密码')}
                  color="primary"
                  disabled
                  ariaDisabled
                  onClick={() => undefined}
                />
              </div>
            </>
          )}
        </li>
      </ol>

      <div className="mt-4 border-t border-border pt-3">
        <Button text={t('跳过，直接进入工作台')} variant="ghost" onClick={skip} />
      </div>
    </Modal>
  );
}

/**
 * 工作台常驻的「再次唤起」入口（R11 并入 R7）。
 * 只在手机号账号且当前未展开引导时由 FeedPage 渲染；点击直接重新打开同一张卡。
 */
export function PhoneGuideReopen({ onOpen }: { onOpen: () => void }) {
  const { t } = useLang();
  return (
    <button
      type="button"
      data-testid="phone-guide-reopen"
      onClick={onOpen}
      className="fixed bottom-6 left-6 z-40 inline-flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-xs font-medium text-text-secondary shadow-card transition hover:text-accent"
    >
      <ShieldCheck className="h-4 w-4" />
      {t('重新唤起账号安全引导')}
    </button>
  );
}
