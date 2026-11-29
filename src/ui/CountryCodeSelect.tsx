/**
 * 国家/地区码选择器（三处登录表单 + 换绑前缀共用）。
 *
 * 为什么不用原生 <select>：折叠态与展开态共用同一份 option 文本，做不到
 * 「折叠只显 🇨🇳 +86、展开才显示完整国家名 + 区号 + 暂未开通」。
 * 这里用 button 折叠 + listbox 展开，文案在两态分别渲染。
 *
 * 展开列表用 portal 挂到 document.body：换绑前缀的父容器有 overflow-hidden，
 * 列表留在 DOM 原位会被裁掉。定位取触发器的 viewport 矩形 + 页面滚动量，
 * 与 absolute 定位语义一致。
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { useLang } from '@/i18n/lang';
import { COUNTRY_CODES, VISIBLE_COUNTRY_CODES, findByIso, type CountryCodeOption } from '@/lib/countryCodes';

interface CountryCodeSelectProps {
  /** 当前选中的 ISO（如 'CN'）。 */
  value: string;
  /** 选中变化回调，参数是 ISO（美/加同为 +1，靠 ISO 区分）。 */
  onChange: (iso: string) => void;
  /** 触发器 testid，沿用调用方原有契约。 */
  testId: string;
  disabled?: boolean;
  ariaLabel?: string;
  /** 触发器国旗 img 的 testid；原调用方有断言，按需透传。 */
  flagTestId?: string;
  /** 'field' = 独立输入框样式；'bare' = 换绑前缀里的透明无边框样式。 */
  variant?: 'field' | 'bare';
  /** 触发器追加样式（cn/twMerge 会正确覆盖默认值）。 */
  className?: string;
  /**
   * 展开列表的数据源，默认只含中国大陆（VISIBLE_COUNTRY_CODES）。
   * 仅供测试注入全量表（COUNTRY_CODES）以验证非 +86 拦截链路；生产调用方不传。
   */
  options?: readonly CountryCodeOption[];
}

function ChevronDown() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="ml-auto h-3 w-3 shrink-0 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2.5 4.5 6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CountryCodeSelect({
  value,
  onChange,
  testId,
  disabled = false,
  ariaLabel,
  flagTestId,
  variant = 'field',
  className,
  options = VISIBLE_COUNTRY_CODES,
}: CountryCodeSelectProps) {
  const { t } = useLang();
  const label = ariaLabel ?? t('国家 / 地区', 'Country / Region', '國家 / 地區');
  const selected = findByIso(value) ?? COUNTRY_CODES[0];

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, minWidth: 0 });
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const openList = () => {
    if (disabled) return;
    const r = triggerRef.current?.getBoundingClientRect();
    if (r) {
      setPos({ top: r.bottom + window.scrollY + 4, left: r.left + window.scrollX, minWidth: r.width });
    }
    setOpen(true);
  };

  const choose = (iso: string) => {
    setOpen(false);
    triggerRef.current?.focus();
    if (iso !== value) onChange(iso);
  };

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open]);

  // 打开即把焦点落在当前选中项，键盘上下键可直接继续操作。
  useEffect(() => {
    if (!open) return;
    const optionEls = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    const active = optionEls.find((el) => el.getAttribute('aria-selected') === 'true');
    (active ?? optionEls[0])?.focus();
  }, [open]);

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const optionEls = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (optionEls.length === 0) return;
    const current = optionEls.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      optionEls[(current + 1 + optionEls.length) % optionEls.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      optionEls[(current - 1 + optionEls.length) % optionEls.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      optionEls[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      optionEls[optionEls.length - 1].focus();
    }
    // Enter / Space 由 option 原生 button 处理；Tab 走浏览器原生顺序，不拦截。
  };

  return (
    <span ref={rootRef} className={cn('relative flex', variant === 'field' ? 'w-full' : 'w-auto')}>
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            openList();
          }
        }}
        className={cn(
          'flex items-center gap-1 transition-colors disabled:cursor-not-allowed disabled:opacity-60',
          variant === 'field'
            ? 'w-full rounded border border-border bg-bg-surface px-2 py-2 text-sm text-text-primary hover:bg-bg-hover'
            : 'w-auto cursor-pointer bg-transparent p-0 text-sm text-text-secondary',
          className,
        )}
      >
        <img src={selected.flag} alt="" aria-hidden="true" data-testid={flagTestId} className="h-3 w-4 shrink-0" />
        <span className="whitespace-nowrap">{selected.code}</span>
        <ChevronDown />
      </button>

      {open
        ? createPortal(
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label={t('国家 / 地区列表', 'Country / Region list', '國家 / 地區列表')}
              onKeyDown={onListKeyDown}
              onBlur={(e) => {
                const next = e.relatedTarget as Node | null;
                if (next && (rootRef.current?.contains(next) || listRef.current?.contains(next))) return;
                setOpen(false);
              }}
              className="absolute z-50 max-h-72 w-72 overflow-y-auto rounded-md border border-border bg-bg-surface py-1 shadow-default"
              style={{ top: pos.top, left: pos.left, minWidth: pos.minWidth }}
            >
              {options.map((c) => {
                const active = c.iso === value;
                return (
                  <button
                    key={c.iso}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => choose(c.iso)}
                    className={cn(
                      'flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs',
                      active ? 'bg-bg-soft text-accent-deep' : 'text-text-primary hover:bg-bg-hover',
                    )}
                  >
                    <img src={c.flag} alt="" aria-hidden="true" className="h-3 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{t(c.label.zh, c.label.en, c.label.tw)}</span>
                    <span className="shrink-0">{c.code}</span>
                    {c.smsSupported ? null : (
                      <span className="shrink-0 text-text-tertiary">
                        {t('（暂未开通）', ' (not available yet)', '（暫未開通）')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
