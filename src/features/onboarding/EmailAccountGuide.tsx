/**
 * 邮箱用户账号安全引导卡（v3 创始人拍板 · PhoneSecurityGuide 的镜像）。
 *
 * 背景：原设计只有「手机号账号 → 引导绑邮箱 + 设密码」，缺反方向。创始人指出这是
 * 镜像问题：邮箱账号（有 email、无 phone）也要引导绑定手机号，否则新邮箱用户永远
 * 没有手机号这个登录/找回通道，测试也不完整。
 *
 * 形态：**居中弹窗**（Modal + 遮罩），**可跳过**；一步——绑定手机号 → 跳
 * `/app/profile?focus=login-methods&channel=phone`（个人中心安全设置区，唯一入口），复用已建换绑链路（发码/验码/落库
 * 全在 LoginMethodsCard），本组件**不重写**任何发码/验码/落库逻辑。
 *
 * 状态可见：未开始 / 进行中 / 待生效 / 已完成，从 listMyRequests() 的 phone 行现场推导；
 * S6 才算绑定生效。跳过写 skipped=true；完成写 done=true，工作台有常驻入口再唤起。
 * ⚠️ 这两个本地字段只记录「本次」状态：工作台是否弹出统一看形态探测结果
 * （emailOnly→弹补手机卡 / phoneOnly→弹补邮箱卡 / 都不成立→不弹），skipped 不再作为下次登录的闸门。
 *
 * i18n：用户可见文案一律单参 t() + 双词典登记。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Modal } from '@/ui/Modal';
import { Button } from '@/ui/Button';
import { useLang } from '@/i18n/lang';
import { getLastRebindListError, listMyRequests } from '@/services/rebindService';
import { writeEmailGuideState } from '@/lib/phoneAccount';
import type { RebindRequestRow } from '@/types/rebind';

export type EmailGuideStep = 'not-started' | 'in-progress' | 'pending' | 'done';

export interface EmailAccountGuideProps {
  uid: string;
  onDismiss: () => void;
}

const PENDING_HINT = '手机号绑定正在处理中，生效后可用于验证码登录';

/** 从 phone 申请行推导状态：S6 完成 > S5 待生效 > S7/S8 需重申请 > 无行未开始。 */
function deriveStep(rows: RebindRequestRow[]): EmailGuideStep {
  const phoneRows = rows.filter((row) => row.kind === 'phone');
  if (phoneRows.some((row) => row.status === 'S6')) return 'done';
  if (phoneRows.some((row) => row.status === 'S5')) return 'pending';
  if (phoneRows.some((row) => row.status === 'S7' || row.status === 'S8')) return 'in-progress';
  return 'not-started';
}

/** 邮箱账号绑定手机号引导卡。 */
export function EmailAccountGuide({ uid, onDismiss }: EmailAccountGuideProps) {
  const { t } = useLang();
  const navigate = useNavigate();
  const [rows, setRows] = useState<RebindRequestRow[]>([]);
  const [step, setStep] = useState<EmailGuideStep>('not-started');
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await listMyRequests();
        if (!alive) return;
        setRows(list);
        const next = deriveStep(list);
        setStep(next);
        setListError(getLastRebindListError());
        if (next === 'done') {
          writeEmailGuideState(uid, { done: true });
        }
      } catch {
        if (alive) setListError('读取申请记录失败，请稍后重试。');
      }
    })();
    return () => {
      alive = false;
    };
  }, [uid]);

  const skip = () => {
    writeEmailGuideState(uid, { skipped: true });
    onDismiss();
  };

  /** 与 PhoneSecurityGuide 对齐：phone 行出现 S7/S8 即「申请未通过，可重新申请」。 */
  const failed = rows.some(
    (row) => row.kind === 'phone' && (row.status === 'S7' || row.status === 'S8'),
  );

  const goBind = () => {
    setStep('in-progress');
    navigate('/app/profile?focus=login-methods&channel=phone');
  };

  const stepLabel =
    step === 'not-started'
      ? t('未开始')
      : step === 'in-progress'
        ? t('进行中')
        : step === 'pending'
          ? t('待生效')
          : t('已完成');

  return (
    <Modal open onClose={skip} title={t('账号安全引导')} widthClass="max-w-xl">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <ShieldCheck className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-text-primary">
            {t('为保障账号安全，请绑定手机号')}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-text-secondary">
            {t('绑定手机号后，可用手机号验证码登录，也能在忘记密码时找回账号')}
          </p>
        </div>
      </div>

      <ol className="mt-4 space-y-3">
        <li className="rounded-lg border border-border bg-bg-soft p-3" data-testid="email-guide-step-bind">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-text-primary">{t('绑定手机号')}</span>
            <span className="badge bg-bg-hover text-text-secondary" data-testid="email-guide-step-state">
              {stepLabel}
            </span>
          </div>
          {step === 'pending' ? (
            <p className="mt-2 rounded bg-warning/10 p-2 text-xs text-warning-hover" role="status">
              {t(PENDING_HINT)}
            </p>
          ) : null}
          {failed ? (
            <p className="mt-2 rounded bg-danger/10 p-2 text-xs text-danger" role="alert">
              {t('手机号绑定未成功，请重新申请。', 'Phone binding did not succeed — please apply again.', '手機號綁定未成功，請重新申請。')}
            </p>
          ) : null}
          {listError !== null ? (
            <p className="mt-2 rounded bg-danger/10 p-2 text-xs text-danger" role="alert">
              {t(listError)}
            </p>
          ) : null}
          <div className="mt-2">
            {step === 'done' ? (
              <div data-testid="email-guide-done">
                <Button text={t('已完成')} color="neutral" disabled />
              </div>
            ) : (
              <div data-testid="email-guide-go-bind" className="flex flex-wrap gap-2">
                <Button
                  text={step === 'not-started' ? t('去绑定手机号') : t('继续绑定')}
                  color="primary"
                  onClick={goBind}
                />
                {failed ? (
                  <Button text={t('重新申请')} variant="soft" onClick={goBind} />
                ) : null}
              </div>
            )}
          </div>
        </li>
      </ol>

      <div className="mt-4 border-t border-border pt-3">
        <Button text={t('跳过，直接进入工作台')} variant="ghost" onClick={skip} />
      </div>
    </Modal>
  );
}

/** 工作台常驻「再次唤起」入口：邮箱账号且当前未展开引导时显示。 */
export function EmailGuideReopen({ onOpen }: { onOpen: () => void }) {
  const { t } = useLang();
  return (
    <button
      type="button"
      data-testid="email-guide-reopen"
      onClick={onOpen}
      className="fixed bottom-6 left-6 z-40 inline-flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-xs font-medium text-text-secondary shadow-card transition hover:text-accent"
    >
      <ShieldCheck className="h-4 w-4" />
      {t('重新唤起账号安全引导')}
    </button>
  );
}
