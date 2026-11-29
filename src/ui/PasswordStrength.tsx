/**
 * R6 密码强度实时组件（架构 §3.5 签名）。
 *
 * 随输入即时显示「密码强度：低/中/高」条 + 规则提示；强度与缺项都从 `passwordRules.ts`
 * 的纯函数派生，组件本身不重复实现任何口径。文案一律单参 `t()` + 双词典登记。
 *
 * 按架构 §3.5 采用单入口 `password: string`；外部也可直接传 `issues`
 * 覆盖内部计算，避免表单与展示各算一遍。
 *
 * 空密码（含纯空格）由组件自身早退返回 null：空态守卫只有一个口径，
 * 调用点一律无条件渲染，不再各自判断，避免新增调用点漏守卫。
 */
import type { ReactElement } from 'react';

import { useLang } from '@/i18n/lang';
import { cn } from '@/lib/cn';
import { passwordRuleIssues, passwordStrength, type PasswordIssue } from '@/lib/passwordRules';
import { toneClassMap } from '@/styles/tokens';

export interface PasswordStrengthProps {
  /** 当前密码（架构 §3.5 的唯一入口）。 */
  password: string;
  /** 外部已算好的缺项；不传则按当前密码实时计算。 */
  issues?: PasswordIssue[];
  /** 是否显示规则提示，默认 true。 */
  showRules?: boolean;
}

/** 三档对应点亮的段数（与色板 token 一起构成两重视觉区分）。 */
const FILLED_SEGMENTS = { low: 1, mid: 2, high: 3 } as const;

/** 强度 → 既有语义色板 token；不写裸 Tailwind 默认色。 */
const TONE_OF = {
  low: 'danger',
  mid: 'warn',
  high: 'positive',
} as const;

/**
 * 密码强度展示：文案 / 三段条 / 规则提示 / 合法回执。
 *
 * @param props 见 {@link PasswordStrengthProps}
 * @returns 强度区 DOM；空密码（含纯空格）返回 null
 */
export function PasswordStrength({
  password,
  issues,
  showRules = true,
}: PasswordStrengthProps): ReactElement | null {
  const { t } = useLang();
  // hooks 之后早退：hooks 顺序恒定，符合 React 规则；空态口径全仓唯一。
  // 注意用 .length === 0（数字比数字）；写成 === '' 恒为 false，守卫会失效。
  if (password.trim().length === 0) return null;
  const strength = passwordStrength(password);
  const currentIssues = issues ?? passwordRuleIssues(password);
  const tone = toneClassMap[TONE_OF[strength]];
  const filled = FILLED_SEGMENTS[strength];

  const strengthLabel =
    strength === 'low' ? t('密码强度：低') : strength === 'mid' ? t('密码强度：中') : t('密码强度：高');

  return (
    <div
      data-testid="password-strength"
      data-strength={strength}
      data-issues={currentIssues.join(',')}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-text-secondary">{t('密码')}</span>
        <span data-testid="password-strength-label" className={cn('text-xs font-medium', tone.text)}>
          {strengthLabel}
        </span>
      </div>

      <div
        data-testid="password-strength-bar"
        className="mt-1.5 flex gap-1"
        role="meter"
        aria-valuemin={1}
        aria-valuemax={3}
        aria-valuenow={filled}
        aria-valuetext={strengthLabel}
      >
        {[1, 2, 3].map((segment) => (
          <span
            key={segment}
            className={cn(
              'h-1.5 flex-1 rounded-full transition-colors',
              segment <= filled ? tone.bgSolid : 'bg-border',
            )}
          />
        ))}
      </div>

      {showRules ? (
        <p
          data-testid="password-strength-rules"
          className={cn(
            'mt-1.5 text-xs',
            currentIssues.length === 0 ? 'text-text-tertiary' : 'text-warning-deep',
          )}
        >
          {t('至少 8 位，需含字母和数字；可使用大小写与特殊字符')}
        </p>
      ) : null}

      {currentIssues.length === 0 ? (
        <p data-testid="password-strength-ok" className="mt-1 text-xs text-success-hover">
          {t('密码符合要求')}
        </p>
      ) : null}
    </div>
  );
}
