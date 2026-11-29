/**
 * Q4 非阻断「建议设置密码」提示卡（密码登录 T04）。
 *
 * 创始人拍板：老账号在登录卡就地验码成功后**直接进工作台**，设密码只是提示——
 * 可关闭、不遮罩、不拦工作台任何功能；动作跳 `/forgot-password?email=…`（跳页例外）。
 *
 * flag 由 `phoneAccount.setPasswordPromptFlag()` 按 uid 写入、由
 * `consumePasswordPromptFlag()` **读后即清**，因此天然不会重复弹。两种用法：
 * - 工作台不传 email：FeedPage 只用 `peekPasswordPromptFlag()` 判断要不要渲染，
 *   本卡在首启闸门放行、自己真正挂载时才消费一次（flag 不会「消费早于渲染」丢失）；
 * - 调用方已消费过时可传 `email` prop 直传邮箱（测试/其它落点）。
 *
 * i18n：用户可见文案一律单参 `t('简体原文')` + 双词典登记。
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, X } from 'lucide-react';
import { Card } from '@/ui/Card';
import { Button } from '@/ui/Button';
import { useLang } from '@/i18n/lang';
import { consumePasswordPromptFlag, dismissPasswordPromptFlag } from '@/lib/phoneAccount';

export interface SetPasswordPromptCardProps {
  /** 当前 uid（flag 按它隔离）。 */
  uid: string;
  /** 已由调用方消费出的邮箱；不传（工作台默认）则本组件挂载时自己读一次 flag。 */
  email?: string;
  /** 关闭回调（工作台据此收起本卡）。 */
  onClose?: () => void;
}

/** 非阻断提示卡；返回 null 表示无 flag / 已关闭，工作台其余功能照常可用。 */
export function SetPasswordPromptCard({ uid, email, onClose }: SetPasswordPromptCardProps) {
  const { t } = useLang();
  const [resolvedEmail] = useState<string | null>(() =>
    email !== undefined ? email.trim() : consumePasswordPromptFlag(uid),
  );
  const [visible, setVisible] = useState(true);

  if (!visible || resolvedEmail === null || resolvedEmail === '') return null;

  const href = `/forgot-password?email=${encodeURIComponent(resolvedEmail)}`;
  const close = () => {
    // 关了就不再弹：清残留 flag + 记住这个邮箱（同一邮箱后续 set 也不再打扰）。
    dismissPasswordPromptFlag(uid, resolvedEmail);
    setVisible(false);
    onClose?.();
  };

  return (
    <Card
      title={t('建议为账号设置密码')}
      className="border-accent/30"
      actions={
        <button
          type="button"
          aria-label={t('关闭')}
          onClick={close}
          className="rounded p-1 text-text-tertiary transition hover:bg-bg-hover hover:text-text-secondary"
        >
          <X className="h-4 w-4" />
        </button>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
            <KeyRound className="h-4 w-4" />
          </span>
          <p className="text-xs leading-relaxed text-text-secondary">
            {t('设置密码后，下次可用邮箱和密码直接登录；现在不设置也不影响使用工作台。')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to={href}
            data-testid="password-prompt-action"
            className="inline-flex items-center rounded bg-accent px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover"
          >
            {t('去设置')}
          </Link>
          <Button text={t('关闭')} variant="soft" onClick={close} />
        </div>
      </div>
    </Card>
  );
}
