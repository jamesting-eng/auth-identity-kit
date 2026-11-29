/**
 * 色板 token —— 全局唯一来源。`tailwind.config.js` 的 `colors` **直接 import 这里的 `palette`**
 * （Tailwind 3.4 用 jiti 加载配置，能直接吃 TS），所以改一个色值只改这一处，构建产物就跟着变。
 *
 * ⚠️ 这一句曾经写的是「与 tailwind.config.js 同步」—— 那是**人工同步**时代的说法，
 * 也正是漂移的来源（同一个 29 键的表被抄了两份）。现在不存在"同步"这件事：只有这一份。
 *
 * 浅色商务主题（architecture-v3.md §7.2）：浅色底 + 深色文字 + 商务蓝主强调。
 *
 * 所有 Tailwind class 使用完整字面量字符串，避免 JIT purge 丢失动态拼接 class。
 */
export type ColorToken = 'primary' | 'positive' | 'warn' | 'danger' | 'ai' | 'neutral';

// 浅色商务色板（唯一真相源，hex 值；accent = 商务蓝 #3B82F6）
// 参考 DESIGN.md §2 — Stripe-style 专业商务：深 navy 标题、单一蓝强调、蓝灰阴影
export const palette = {
  'bg-base':     '#F8FAFC',  // 页面底色（slate-50，更冷更干净）
  'bg-surface':  '#FFFFFF',  // 卡片/面板（white）
  'bg-hover':    '#F8FAFC',  // hover（与页面底色一致，更克制）
  'bg-soft':     '#EFF6FF',  // 主强调浅底（blue-50）
  'border':      '#E2E8F0',  // 分割线/边框（slate-200，更冷）
  /**
   * 比 `border` 深一档的边框色（slate-300）。
   * 用途：**滚动条 thumb** —— 它要"看得见但不抢眼"，夹在 `border`(#E2E8F0) 与
   * `text-muted`(#94A3B8) 之间；复用 `border` 会淡到看不见，用 `text-muted` 又太抢。
   */
  'border-strong': '#CBD5E1',
  'text-primary':   '#0F172A',  // 主文字（slate-900，深 navy 替代纯黑）
  'text-secondary': '#475569',  // 次级（slate-600）
  'text-tertiary':  '#64748B',  // 说明（slate-500）
  'text-muted':     '#94A3B8',  // 占位（slate-400）
  accent:        '#3B82F6',  // 商务蓝主强调（blue-500）
  'accent-hover':'#2563EB',  // blue-600
  'accent-deep': '#1D4ED8',  // blue-700（pressed/focus deep）
  success:       '#22C55E',  // green-500
  'success-hover':'#16A34A',  // emerald-600
  warning:       '#F59E0B',  // amber-500
  'warning-hover':'#D97706',  // amber-600
  // amber-800。专供「警示底色上的正文」：`warning-hover`(#D97706) 放在 `bg-warning/10` 上对比度仅约
  // 3.2:1，低于正文 AA 的 4.5:1；本档约 7.9:1。命名沿用既有 `accent-deep` 的 deep 后缀约定。
  'warning-deep':'#92400E',
  danger:        '#EF4444',  // red-500
  'danger-hover':'#DC2626',  // red-600
  /** AI 功能保留蓝色差异化（深一档），避免和全站紫的 AI 味强绑定（v1 去 AI 审查） */
  ai:            '#1D4ED8',  // blue-700（用 accent-deep 维持 AI 功能的视觉区分）
  // ===== 皮肤地基（ORION 式低饱和紫粉蓝多色系 + 底色分层，v2） =====
  'bg-sunken':   '#F1F5F9',  // 嵌套/下沉面板底色（slate-100），用于 1px 边框 + 极淡底色分层
  // 低饱和多色系：图表/分类/装饰用，不与商务蓝交互色抢戏
  'spec-violet': '#8C84C9',
  'spec-indigo': '#7E8FC9',
  'spec-sky':    '#6FA3DF',
  'spec-cyan':   '#6FB8C4',
  'spec-teal':   '#6FB89E',
  'spec-pink':   '#D68FB4',
  'spec-peach':  '#E0A57E',
  'spec-lilac':  '#B08FD0',
} as const;

/**
 * 标签色板（**用户可选的颜色，属数据而不是样式**）—— token 名 → 十六进制。
 *
 * 为什么放在这里而不是散在业务文件里：`TagChip`（渲染）与 `TagManagerModal`（选色）
 * 必须用**同一份**颜色，否则同一个标签在徽章和选择器里会长得不一样。此前两处各写了一份
 * 十色表（顺序还不一样），正是这条规则要拦的"写死色值"。
 *
 * 这里的 hex 是**数据快照**（用户存的是 token 名，渲染时才查表），所以不换成 class ——
 * 换肤时标签色**不应**跟着主题变（用户选的是"这个标签是粉的"）。
 */
export const tagColorHex = {
  slate: '#64748b',
  indigo: '#6366f1',
  violet: '#8b5cf6',
  sky: '#0ea5e9',
  cyan: '#06b6d4',
  emerald: '#10b981',
  amber: '#f59e0b',
  pink: '#ec4899',
  rose: '#f43f5e',
  red: '#ef4444',
} as const;

export type TagColorToken = keyof typeof tagColorHex;

/** 选色器的呈现顺序（左 → 右），与 `tagColorHex` 的键一致。 */
export const TAG_COLOR_ORDER: readonly TagColorToken[] = [
  'slate', 'indigo', 'violet', 'sky', 'cyan', 'emerald', 'amber', 'pink', 'rose', 'red',
];

/**
 * 选中环的 accent 20% 透明版（`#3B82F633` 等价）。
 *
 * 用它而不是 `palette.accent` + 手写透明度：透明度也是色值的一部分，散在业务文件里
 * 换肤时同样不会被带动。CSS `outline` 不吃 Tailwind 的 `/20` 透明度修饰符，所以必须有这个常量。
 */
export const accentRingSoft = 'rgba(59, 130, 246, 0.2)';

/**
 * 半透明覆盖层。只能用于**内联 style**（无法用 class 表达"叠在任意内容之上"的压暗）。
 * 目前只有巡览高亮需要：整屏压暗到 text-primary 的 55%。
 */
export const overlays = {
  strong: 'rgba(15, 23, 42, 0.55)',
  /**
   * 弹窗遮罩（text-primary @ 45%）。**与 `strong`(0.55) 是两档，不要合并**：
   * 巡览高亮要把整屏压得更暗（用户在"看指引"），而普通 modal 后面仍要能看清页面轮廓，
   * 太暗会让人以为自己被弹出了应用。
   */
  mask: 'rgba(15, 23, 42, 0.45)',
  /** 图表 y 轴网格线（text-muted @ 18%）。用 rgba 而不是 `text-muted/18`：chart.js 不认 Tailwind 的透明度修饰符。 */
  grid: 'rgba(148, 163, 184, 0.18)',
} as const;

// 阴影系统 — 蓝灰 undertone，参考 DESIGN.md §6
export const shadows = {
  subtle:
    '0 1px 2px rgba(15,23,42,0.06), 0 1px 3px rgba(0,0,0,0.04)',
  default:
    '0 1px 3px rgba(15,23,42,0.06), 0 1px 2px rgba(0,0,0,0.04)',
  elevated:
    '0 4px 6px -1px rgba(15,23,42,0.08), 0 2px 4px -2px rgba(0,0,0,0.04)',
  floating:
    '0 20px 25px -5px rgba(15,23,42,0.10), 0 8px 10px -6px rgba(0,0,0,0.04)',
  // ORION 式弱投影（v2 皮肤地基）：几乎无阴影，靠 1px 边框 + 极淡底色分层
  hairline: '0 1px 1px rgba(15,23,42,0.03)',
  card: '0 1px 2px rgba(15,23,42,0.04), 0 1px 1px rgba(15,23,42,0.03)',
  // 卡片升一档（视觉层 2.0）：卡面悬浮感略强，仍克制不抢戏（v1）
  'card-lg': '0 2px 4px rgba(15,23,42,0.05), 0 1px 2px rgba(15,23,42,0.04)',
  focus: '0 0 0 3px rgba(59,130,246,0.25)',
  /**
   * 输入框 focus 环（accent @ 15%）。**比全局 `focus`(25%) 弱一档**：
   * 输入框本身已有边框变化，再叠一圈 25% 的环显得"重"，表单里连续跳转时尤其吵。
   */
  focusSoft: '0 0 0 3px rgba(59,130,246,0.15)',
} as const;

export interface ToneClasses {
  badgeBg: string;
  badgeText: string;
  bgSoft: string;
  text: string;
  bgSolid: string;
  bgSolidHover: string;
  border: string;
  ring: string;
}

/** 语义色调 -> 完整 Tailwind class 字面量。 */
export const toneClassMap: Record<ColorToken, ToneClasses> = {
  primary: {
    badgeBg: 'bg-accent/10',
    badgeText: 'text-accent-deep',
    bgSoft: 'bg-bg-soft',
    text: 'text-accent-hover',
    bgSolid: 'bg-accent',
    bgSolidHover: 'bg-accent-hover',
    border: 'border-accent/30',
    ring: 'ring-accent',
  },
  positive: {
    badgeBg: 'bg-success/20',
    badgeText: 'text-success-hover',
    bgSoft: 'bg-success/10',
    text: 'text-success-hover',
    bgSolid: 'bg-success-hover',
    bgSolidHover: 'bg-success-hover',
    border: 'border-success/30',
    ring: 'ring-success',
  },
  warn: {
    badgeBg: 'bg-warning/20',
    badgeText: 'text-warning-hover',
    bgSoft: 'bg-warning/10',
    text: 'text-warning-hover',
    bgSolid: 'bg-warning-hover',
    bgSolidHover: 'bg-warning-hover',
    border: 'border-warning/30',
    ring: 'ring-warning',
  },
  danger: {
    badgeBg: 'bg-danger/20',
    badgeText: 'text-danger-hover',
    bgSoft: 'bg-danger/10',
    text: 'text-danger-hover',
    bgSolid: 'bg-danger-hover',
    bgSolidHover: 'bg-danger-hover',
    border: 'border-danger/30',
    ring: 'ring-danger',
  },
  ai: {
    badgeBg: 'bg-accent/10',
    badgeText: 'text-accent-deep',
    bgSoft: 'bg-bg-soft',
    text: 'text-accent-deep',
    bgSolid: 'bg-accent-deep',
    bgSolidHover: 'bg-accent-deep',
    border: 'border-accent/30',
    ring: 'ring-accent',
  },
  neutral: {
    badgeBg: 'bg-bg-hover',
    badgeText: 'text-text-secondary',
    bgSoft: 'bg-bg-base',
    text: 'text-text-secondary',
    bgSolid: 'bg-text-secondary',
    bgSolidHover: 'bg-text-secondary',
    border: 'border-border',
    ring: 'ring-text-tertiary',
  },
};

/** Chart.js / 内联样式使用的十六进制色值（与 palette 同步）。 */
export const chartColors: Record<ColorToken, string> = {
  primary: palette.accent,
  positive: palette.success,
  warn: palette.warning,
  danger: palette.danger,
  ai: palette.ai,
  neutral: palette['text-tertiary'],
};

export const chartColorList: string[] = [
  chartColors.primary,
  chartColors.positive,
  chartColors.warn,
  chartColors.danger,
  chartColors.ai,
  chartColors.neutral,
];

// ===== 柔和渐变点缀（ORION 式，低饱和，v2 皮肤地基） =====
export const gradients = {
  /** 主品牌渐变：紫 → 蓝 → 粉，用于欢迎区/空态/重点强调。 */
  brand: 'linear-gradient(135deg, #8C84C9 0%, #6FA3DF 50%, #D68FB4 100%)',
  /** 极淡雾面渐变：用于页面区块底纹，几乎不可见但增加层次。 */
  mist: 'linear-gradient(135deg, #EEF2FF 0%, #F5F3FF 50%, #FDF2F8 100%)',
  /** 暖紫粉渐变：用于点缀（标签/图标底）。 */
  sunset: 'linear-gradient(135deg, #8C84C9 0%, #D68FB4 100%)',
  /** 低饱和单色渐变（视觉层 2.0 · KPI 顶边条，对应 spec-violet，v1）。 */
  violet: 'linear-gradient(135deg, #8C84C9 0%, #A99FDB 100%)',
  /** 低饱和单色渐变（视觉层 2.0 · KPI 顶边条，对应 spec-sky，v1）。 */
  sky: 'linear-gradient(135deg, #6FA3DF 0%, #9CC2EC 100%)',
  /** 低饱和单色渐变（视觉层 2.0 · KPI 顶边条，对应 spec-teal，v1）。 */
  teal: 'linear-gradient(135deg, #6FB89E 0%, #9CD3C0 100%)',
} as const;

/** 低饱和多色系（分类/多系列图表用，对应 ORION 紫粉蓝柔和配色）。 */
/**
 * 图表多色序列（顺序即取色顺序）。**从 `palette` 派生**，不再各写一份字面量 ——
 * 否则 `palette['spec-violet']` 与这里的 `#8C84C9` 又是一对"看起来相同、改一处就漂移"的值。
 */
export const chartSpectrum: string[] = [
  palette['spec-violet'],
  palette['spec-sky'],
  palette['spec-teal'],
  palette['spec-pink'],
  palette['spec-indigo'],
  palette['spec-peach'],
  palette['spec-lilac'],
  palette['spec-cyan'],
];
