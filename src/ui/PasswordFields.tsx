/**
 * 共享「设置新密码」输入区：密码输入 → 强度条 → 确认密码输入。
 *
 * 三个设置新密码的入口（注册页 / 登录页就地验码 / 忘记密码页）统一走这里，
 * 保证强度条与二次确认从机制上全局一致，不再靠每个入口各自补框。
 *
 * ## 职责边界
 *
 * - 组件**不做**两次一致性校验：各页面的调用时机不同（发码前 / 验码前 / 提交前），
 *   校验留在各页面 handler 里，避免改变既有调用时机。
 * - 强度条无条件渲染，空态守卫由 `PasswordStrength` 自身下沉处理（全仓唯一口径）。
 * - testid 由调用方注入：三入口既有 testid 一个都不变，避免现有测试大面积变红。
 */
import type { ReactElement } from 'react';

import { useLang } from '@/i18n/lang';

import { PasswordStrength } from './PasswordStrength';

export interface PasswordFieldsProps {
  password: string;
  confirmPassword: string;
  onPasswordChange: (v: string) => void;
  onConfirmChange: (v: string) => void;
  /** 密码输入框的 id + data-testid（与调用方历史 testid 保持一致）。 */
  passwordTestId: string;
  /** 确认密码输入框的 id + data-testid。 */
  confirmTestId: string;
  disabled?: boolean;
  busy?: boolean;
  /** 密码框 autocomplete；不传则不输出该属性。确认框固定 new-password。 */
  autoCompletePassword?: string;
  /** 密码框标签；默认「密码」。重置页沿用「新密码」口径。 */
  passwordLabel?: string;
}

export function PasswordFields({
  password,
  confirmPassword,
  onPasswordChange,
  onConfirmChange,
  passwordTestId,
  confirmTestId,
  disabled = false,
  busy = false,
  autoCompletePassword,
  passwordLabel,
}: PasswordFieldsProps): ReactElement {
  const { t } = useLang();
  const isDisabled = disabled || busy;

  return (
    <div>
      <label className="block text-sm text-text-secondary mb-1" htmlFor={passwordTestId}>
        {passwordLabel ?? t('密码')}
      </label>
      <input
        id={passwordTestId}
        data-testid={passwordTestId}
        type="password"
        value={password}
        disabled={isDisabled}
        onChange={(e) => onPasswordChange(e.target.value)}
        autoComplete={autoCompletePassword}
        placeholder={t('输入密码')}
        className="mb-1"
      />
      <PasswordStrength password={password} />
      <label className="block text-sm text-text-secondary mb-1 mt-2" htmlFor={confirmTestId}>
        {t('确认密码')}
      </label>
      <input
        id={confirmTestId}
        data-testid={confirmTestId}
        type="password"
        value={confirmPassword}
        disabled={isDisabled}
        onChange={(e) => onConfirmChange(e.target.value)}
        autoComplete="new-password"
        placeholder={t('确认密码')}
        className="mb-1"
      />
    </div>
  );
}
