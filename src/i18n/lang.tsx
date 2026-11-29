/**
 * 多语言核心（i18n Phase 1 · N23）。
 *
 * 设计：以简体中文原文为 key 的三语内联翻译——`t('竞品分析', 'Competitor Analysis', '競品分析')`。
 * 优点：无需键名规范、翻译与用法同址、缺失翻译优雅回退（tw→en→zh）。
 * 持久化：localStorage `orbit:lang`；默认 zh-CN。
 *
 * 语言切换入口：官网 TopNav 与工作台 TopBar 各有一个 <LangSwitcher />；
 * 本 Provider 在 App.tsx 顶层包裹全部路由（官网 + 应用共用一份语言状态）。
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Globe } from 'lucide-react';
import { EN_DICT } from './dict-en';
import { TW_DICT } from './dict-tw';
import { LANG_KEY, readStoredLang, type Lang } from './langStorage';

// `Lang` 的唯一定义在 `langStorage.ts`（启动链也要用纯函数读语言），这里重导出兼容既有 import。
export type { Lang } from './langStorage';
const LANGS: { id: Lang; label: string; short: string }[] = [
  { id: 'zh-CN', label: '简体中文', short: '简' },
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'zh-TW', label: '繁體中文', short: '繁' },
];

interface LangContextValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  /** 三语内联翻译：t(简体原文, 英文, 繁體)。缺失时按 tw→en→zh 回退。 */
  t: (zh: string, en?: string, tw?: string) => string;
}

const LangContext = createContext<LangContextValue>({
  lang: 'zh-CN',
  setLang: () => {},
  t: (zh) => zh,
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => readStoredLang());

  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      /* 隐私模式下静默 */
    }
  };

  const value = useMemo<LangContextValue>(
    () => ({
      lang,
      setLang,
      t: (zh, en, tw) => {
        if (lang === 'en') return en ?? EN_DICT[zh] ?? zh;
        if (lang === 'zh-TW') return tw ?? TW_DICT[zh] ?? en ?? zh;
        return zh;
      },
    }),
    [lang],
  );

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangContextValue {
  return useContext(LangContext);
}

/**
 * 语言切换器（三语下拉）。浅色商务风，官网顶栏与工作台顶栏共用。
 * align: 'right'（工作台顶栏）| 'center'（官网导航）。
 * full: 官网模式——触发器显示完整语言名（「🌐 简体中文」比「简」对首次到访者可读得多），
 *       且开启首访语言探测：浏览器语言与界面语言不同时，在切换器下方弹一次推荐气泡
 *       （点掉后 localStorage 'orbit:langSuggest' 记住，不再打扰）。
 */
export function LangSwitcher({ align = 'right', dark = false, full = false }: { align?: 'right' | 'center'; dark?: boolean; full?: boolean }) {
  const { lang, setLang, t } = useLang();
  const [open, setOpen] = useState(false);
  const [suggest, setSuggest] = useState<Lang | null>(null);
  const current = LANGS.find((l) => l.id === lang) ?? LANGS[0];

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);

  // 首访语言探测（仅官网 full 模式）：浏览器语言能映射到我们支持的语言、且与当前界面语言不同 → 推荐一次。
  useEffect(() => {
    if (!full) return;
    try {
      if (localStorage.getItem('orbit:langSuggest')) return;
      const nav = (navigator.language || '').toLowerCase();
      let target: Lang | null = null;
      if (nav.startsWith('en')) target = 'en';
      else if (nav.startsWith('zh-tw') || nav.startsWith('zh-hant') || nav.startsWith('zh-hk') || nav.startsWith('zh-mo')) target = 'zh-TW';
      if (target && target !== lang) setSuggest(target);
    } catch {
      /* 隐私模式静默 */
    }
    // 仅首挂探测一次；lang 变化不重探（切换即视为已知）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full]);

  const dismissSuggest = () => {
    try {
      localStorage.setItem('orbit:langSuggest', '1');
    } catch {
      /* 隐私模式静默 */
    }
    setSuggest(null);
  };
  const applySuggest = () => {
    if (suggest) setLang(suggest);
    dismissSuggest();
  };

  const triggerCls = dark
    ? 'inline-flex items-center gap-1.5 rounded-lg border border-white/25 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/10'
    : `inline-flex items-center gap-1.5 rounded-lg border border-border bg-white text-xs font-medium text-text-secondary transition hover:text-text-primary ${
        full ? 'px-3 py-1.5' : 'px-2.5 py-1.5'
      }`;

  return (
    <span className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      <button type="button" className={triggerCls} onClick={() => setOpen((o) => !o)} data-testid="lang-switcher">
        <Globe className="h-3.5 w-3.5" />
        <span>{full ? current.label : current.short}</span>
      </button>
      {suggest && !open ? (
        <span
          className={`absolute z-50 mt-2 block w-64 rounded-lg border border-border bg-white p-3 shadow-default ${
            align === 'right' ? 'right-0' : 'left-1/2 -translate-x-1/2'
          }`}
        >
          <button
            type="button"
            className="absolute right-1.5 top-1 text-sm leading-none text-text-tertiary transition hover:text-text-primary"
            onClick={dismissSuggest}
            aria-label={t('关闭', 'Close', '關閉')}
          >
            ×
          </button>
          <span className="block pr-3 text-xs text-text-secondary">
            {t('检测到浏览器语言，一键切换：', 'Your browser language is available — switch in one click:', '偵測到瀏覽器語言，一鍵切換：')}
          </span>
          <button
            type="button"
            onClick={applySuggest}
            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-hover"
          >
            <Globe className="h-3.5 w-3.5" />
            {suggest === 'en' ? 'English' : '繁體中文'}
          </button>
        </span>
      ) : null}
      {open ? (
        <span
          className={`absolute z-50 mt-1 block w-36 overflow-hidden rounded-lg border border-border bg-white shadow-default ${
            align === 'right' ? 'right-0' : 'left-1/2 -translate-x-1/2'
          }`}
        >
          {LANGS.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => {
                setLang(l.id);
                setOpen(false);
              }}
              className={`block w-full px-3 py-2 text-left text-xs transition hover:bg-bg-hover ${
                l.id === lang ? 'bg-accent/10 font-semibold text-accent-deep' : 'text-text-secondary'
              }`}
            >
              {l.label}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}
