/**
 * 语言偏好存储与「组织名后缀」的纯函数真相源（L-ORG-BOOT）。
 *
 * ## 为什么要单独一个不依赖 React 的模块
 *
 * `main.tsx` 的 cloud 冷启动链必须在**渲染前**算出三语组织名后缀，但启动链里没有
 * 组件上下文，`useLang()` 用不了。若把「读 localStorage + 选后缀」复制一份到启动链，
 * 登录页与启动链就会各写一份命名规则 —— 英文界面迟早出现
 * 「新用户 's Workspace、老用户 的空间」这种分裂。
 *
 * ⇒ 这里收两条纯逻辑，两个入口共用：
 *   - {@link readStoredLang}：与 `LanguageProvider` 同 key、同白名单、同回退；
 *   - {@link orgNameSuffixForLang}：三种语言 → 组织名后缀。
 *
 * `lang.tsx` 复用 {@link readStoredLang}（不再自己保存一份 key 与读法）；
 * 登录页仍从 `useLang()` 拿**响应式**的 lang，再调同一个 {@link orgNameSuffixForLang}。
 * 语言来源不同是正常的（启动链只读快照），命名规则只有这一份。
 */

/** 界面语言（唯一定义；`lang.tsx` 重新导出以兼容既有 `import type { Lang }`）。 */
export type Lang = 'zh-CN' | 'en' | 'zh-TW';

/** localStorage 键的唯一定义（Provider 的写入侧也用它）。 */
export const LANG_KEY = 'orbit:lang';

/**
 * 读已存语言：合法值白名单命中即用，非法值 / 隐私模式一律回退 `zh-CN`
 * （与 `LanguageProvider` 的初值逐字一致，避免启动链与界面判定不同）。
 */
export function readStoredLang(): Lang {
  try {
    const v = localStorage.getItem(LANG_KEY);
    if (v === 'en' || v === 'zh-TW' || v === 'zh-CN') return v;
  } catch {
    /* 隐私模式下静默 */
  }
  return 'zh-CN';
}

/**
 * 组织名后缀：新用户自动开户与老用户无组织兜底**逐字共用**这一份映射。
 * 返回值不带前导空格，直接与邮箱前缀拼接（`alice` + `的空间` → `alice的空间`）。
 */
export function orgNameSuffixForLang(lang: Lang): string {
  if (lang === 'en') return "'s Workspace";
  if (lang === 'zh-TW') return '的空間';
  return '的空间';
}
