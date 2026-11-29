import type { ReactNode } from 'react';
import { type ColorToken, toneClassMap } from '@/styles/tokens';
import { resolveIcon } from '@/lib/icon';
import { cn } from '@/lib/cn';

export interface ButtonProps {
  text: ReactNode;
  icon?: ReactNode | string;
  color?: ColorToken;
  onClick?: () => void;
  type?: 'button' | 'submit';
  disabled?: boolean;
  /**
   * 无障碍「已禁用」标记（`aria-disabled`）。
   *
   * 与 `disabled` 分开存在的原因：`disabled` 让按钮**不可聚焦、不进 tab 序**，
   * 屏幕阅读器用户会**跳过**它，因而听不到"为什么不能点"。权益超限场景（V5-T6 `GatedAction`）
   * 要的恰恰是"能被读到 + 说明原因"，故两者同时给。
   */
  ariaDisabled?: boolean;
  className?: string;
  variant?: 'solid' | 'soft' | 'ghost';
}

/** 原型 btn(text,icon,color,onClick)：主操作按钮。 */
export function Button({
  text,
  icon,
  color = 'primary',
  onClick,
  type = 'button',
  disabled = false,
  ariaDisabled,
  className,
  variant = 'solid',
}: ButtonProps) {
  const tone = toneClassMap[color];
  const Icon = resolveIcon(typeof icon === 'string' ? icon : undefined);

  const variantClass =
    variant === 'solid'
      ? cn(tone.bgSolid, tone.bgSolidHover)
      : variant === 'soft'
        ? cn(tone.bgSoft, tone.text, 'hover:brightness-95')
        : cn('bg-transparent', tone.text, 'hover:bg-bg-hover');

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-disabled={ariaDisabled === undefined ? undefined : ariaDisabled}
      className={cn(
        // DESIGN.md §4 按钮：4px 圆角、focus ring、icon gap
        // M1 移动端修复：按钮文字永不折行（此前「编辑营销活动」在页头被挤成竖排三行）
        'inline-flex items-center gap-2 whitespace-nowrap px-4 py-2 text-sm font-medium rounded transition',
        'focus:outline-none focus:shadow-focus',
        'disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer',
        variant === 'solid' ? 'text-white shadow-sm' : 'text-current',
        variantClass,
        className,
      )}
    >
      {icon && typeof icon === 'string' ? <Icon className="text-xs" /> : icon}
      {text}
    </button>
  );
}
