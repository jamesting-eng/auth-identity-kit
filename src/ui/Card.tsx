import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** 渐变顶边点缀的可选档位（ORION 式低饱和渐变，仅装饰/层级强调用，不替换交互色）。 */
export type CardAccent = 'brand' | 'sunset' | 'mist';

/** 标题左侧色点（视觉层 2.0）：低饱和 spec 色旋转，仅装饰，不碰交互色 accent。 */
export type CardTint = 'violet' | 'sky' | 'teal' | 'pink' | 'indigo' | 'cyan' | 'peach' | 'lilac';

export interface CardProps {
  title?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** 标题右侧操作区。 */
  actions?: ReactNode;
  /** 可选 2px 渐变顶边点缀。仅在需要层级强调处（如仪表盘模块卡）使用，避免全站糊渐变制造噪音。 */
  accent?: CardAccent;
  /** 可选标题左侧 8px 色点（视觉层 2.0 · spec 色旋转），用于区分不同区块，纯装饰。 */
  tint?: CardTint;
}

/** 渐变顶边对应的工具类（与 tailwind.config.js backgroundImage 同步）。 */
const ACCENT_BAR: Record<CardAccent, string> = {
  brand: 'bg-grad-brand',
  sunset: 'bg-grad-sunset',
  mist: 'bg-grad-mist',
};

/** 标题色点对应的工具类（与 tailwind.config.js colors 的 spec-* 同步，v1）。 */
const TINT_DOT: Record<CardTint, string> = {
  violet: 'bg-spec-violet',
  sky: 'bg-spec-sky',
  teal: 'bg-spec-teal',
  pink: 'bg-spec-pink',
  indigo: 'bg-spec-indigo',
  cyan: 'bg-spec-cyan',
  peach: 'bg-spec-peach',
  lilac: 'bg-spec-lilac',
};

/** 原型 card(title,children,className)：白底卡片（DESIGN.md §4 路线C）。
 *  v2 皮肤地基：默认 rounded + 更柔的 shadow-card + 1px border-border；
 *  可选 accent 渐变顶边点缀。
 *  v1 视觉层 2.0：圆角升一档 rounded-xl、阴影升一档 shadow-card-lg；
 *  新增 tint 标题色点（spec 色旋转，纯装饰）。 */
export function Card({ title, children, className, bodyClassName, actions, accent, tint }: CardProps) {
  return (
    <div
      className={cn(
        'relative rounded-xl border border-border bg-bg-surface shadow-card-lg',
        accent && 'overflow-hidden',
        className,
      )}
    >
      {accent ? (
        <span
          aria-hidden
          className={cn('pointer-events-none absolute inset-x-0 top-0 h-0.5', ACCENT_BAR[accent])}
        />
      ) : null}
      {title ? (
        <div className="px-5 py-4 border-b border-border text-text-primary font-semibold flex items-center justify-between gap-2 text-base tracking-tight">
          {tint ? (
            <span
              aria-hidden
              className={cn('inline-block h-2 w-2 shrink-0 rounded-full', TINT_DOT[tint])}
            />
          ) : null}
          <div className="min-w-0 flex-1">{title}</div>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div className={cn('p-5', bodyClassName)}>{children}</div>
    </div>
  );
}
