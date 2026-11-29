/**
 * 多租户基底类型（T-CB01 仓储基座）。
 *
 * 所有云端集合文档都应继承 BaseDoc，从而携带 id / orgId / 时间戳，
 * 使未来切换到其他托管云后端时具备租户隔离与统一审计字段。
 */
import { nanoid } from 'nanoid';
import dayjs from 'dayjs';
/** 模板自带的最小发版渠道类型（原项目 types/release.ts 属业务模块，未随登录门模板搬运）。 */
export type ReleaseChannel = 'stable' | 'pioneer';

/** 所有云端集合文档的基底。 */
export interface BaseDoc {
  id: string;
  orgId: string;
  createdAt: string;
  updatedAt: string;
  /**
   * 软删时间（ISO）。**存在即「已删除」**；所有读路径一律以 `aliveOf()` 过滤
   * （唯一豁免点 = 回收站页，见 `services/trashService.ts`）。
   */
  deletedAt?: string;
  /** 删除人（成员 id，审计用）。 */
  deletedBy?: string;
  /** 留存到期时间（ISO）。**删除时按当时套餐快照写入**；到期由 purge 清理。 */
  purgeAfter?: string;
}

/**
 * 当前租户上下文。
 * 原型阶段简化为 string（即 orgId）；后续如需附加角色/权限可扩展为
 * `{ orgId: string; role?: string }`，不影响现有使用点。
 */
export type OrgScope = string;

/**
 * 给实体补齐 BaseDoc 字段（id / orgId / 时间戳）。
 * - id：若 data 已携带则保留，否则用 nanoid 生成。
 * - orgId：始终以传入的 orgId 为准。
 * - createdAt / updatedAt：若 data 已携带则保留，否则取当前时间。
 *
 * 用于 LocalBackend.create 与未来的 CloudBackend 创建路径，保证字段一致。
 */
export function withBase<T extends object>(orgId: string, data: T): T & BaseDoc {
  const now = dayjs().toISOString();
  const existing = data as Partial<BaseDoc>;
  const base: BaseDoc = {
    id: existing.id ?? nanoid(),
    orgId,
    createdAt: existing.createdAt ?? now,
    updatedAt: existing.updatedAt ?? now,
  };
  return { ...data, ...base };
}

/** 租户组织（多租户根）。 */
export interface Org extends BaseDoc {
  name: string;
  plan?: PlanId;
  ownerId?: string;
  settings?: Record<string, unknown>;
  /**
   * 订阅权益发放栈（append-only）：每次购买 / 兑换 / 后台发放追加一条
   * `SubscriptionGrant`。当前生效档位由 `subscriptionEngine.activeTierAt` 推算后
   * 写回 `plan`（见 subscriptionService.syncActiveTier）。
   *
   * ⚠️ 兼容：老组织若 `subscriptionGrants` 为空，则仍以 `plan` 为准，
   * subscriptionService 不会强行降级（避免破坏存量数据 / 既有 259 测试）。
   */
  subscriptionGrants?: SubscriptionGrant[];
  /** 当前生效档位的缓存到期时间（ISO）；由 subscriptionService 重算写入，计费页直接展示。无到期（免费档）为 null。 */
  planExpiresAt?: string | null;
}

/**
 * 成员角色（**全项目唯一一套角色词**）。
 *
 * ⚠️ V6-T3：提为具名类型只是**给枚举起个名字**，字面量联合**逐字未变**
 * （`'owner' | 'admin' | 'member'`）。**绝不新造第二套角色词** ——
 * 两套角色词是"越权判定不一致"的经典来源（§14 判断 3 第 2 点）。
 */
export type MemberRole = 'owner' | 'admin' | 'member';

/** 组织成员（用户与组织的关联）。 */
export interface OrgMember extends BaseDoc {
  userId: string;
  role: MemberRole;
  email?: string;
  displayName?: string;
  /** 我方存的登录联系方式（`memberships.phone`），不是平台身份真相源；仅登记，不参与身份判定。 */
  phone?: string;
}

/**
 * 组织成员关系（V6-T3）· `OrgMember` 的**云端载体同形类型**。
 *
 * 它是既有 `OrgMember` 的**加法演进**（§14 判断 3 第 2 点：「`OrgMember` 演进为
 * `Membership` 是加法：补 `orgId` 与 `userId`，**不删字段**」），**不是第二套模型**：
 * 两个字段 `OrgMember` 本来就有（`orgId` 来自 `BaseDoc`，`userId` 本就在），
 * 这里**显式重申**是为了让"RLS 的锚点列"在类型上一眼可见 —— 因为
 * `memberships` 这张表存在的**唯一理由**就是让 RLS 子查询能命中它：
 *
 * ```sql
 * USING (org_id IN (SELECT org_id FROM memberships WHERE owner_id = auth.uid()))
 * ```
 *
 * ## 两列在云端的对应关系（写错会在运行期才炸）
 *
 * | 本类型字段 | 云端列 | 类型 | 谁写 |
 * |---|---|---|---|
 * | `orgId` | `memberships.org_id` | TEXT | 应用侧（建 membership 时指定） |
 * | `userId` | `memberships.owner_id` | ⚠️ **TEXT，不是 uuid** | 数据库默认值 `auth.uid()` |
 *
 * `userId` 之所以是 TEXT：`auth.uid()` 返回的就是 text（§14 判断 8 第 2 点）；
 * 写成 `uuid` 的症状是"运行期才炸、报错难懂"，属**类型层就该拦住**的东西。
 * 另外：`owner_id` **前端一个字节都不许传**（由 `DEFAULT auth.uid()` 注入）。
 */
export interface Membership extends OrgMember {
  /** 云端列 `memberships.org_id`（= `BaseDoc.orgId`，此处重申以标记 RLS 锚点）。 */
  orgId: string;
  /**
   * 云端列 `memberships.owner_id`（**TEXT**）。= 会话里的 `auth.uid()`。
   *
   * ⚠️ 前端**只读**它（用于把行投影成 UI 需要的形状），**写入时绝不手传**。
   */
  userId: string;
}

/**
 * 从 memberships 取出组织 id 列表（保持传入顺序，去重）。
 *
 * 用途：cloud 模式下 `orgList` 的来源**只能是"我的 memberships"**，
 * 不再是"全量读 orgs"（§14 基线 #6 的收口点）。本函数是那次收口的纯函数载体，
 * 便于用一条断言钉住"顺序与去重"这两件容易随手写错的小事。
 *
 * 空格 / 空串视为无效并跳过（云端行不该出现，但前端不得因此造出一个 `''` org id）。
 */
export function orgIdsOfMemberships(list: Membership[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of list) {
    const id = typeof m.orgId === 'string' ? m.orgId.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/* ===== 设置模块（S8）：订阅 / 计费 / 数据源 ===== */

/** 订阅套餐档位（订阅 ¥0/¥99/¥199 每月；¥299 档 v1 用户拍板取消）。 */
export type PlanId = 'free' | 'starter' | 'growth';

export interface PlanOption {
  id: PlanId;
  name: string;
  priceMonthly: number;
  description: string;
  /** 单次页上显示的副标题（默认「月」）。 */
  unit?: string;
  /** 卡片角标文案（如「最受欢迎」）。 */
  displayBadge?: string;
  /** 卡片卖点列表（落地页/计费页共用）。 */
  displayItems?: string[];
  /** 是否高亮（中间档默认高亮）。 */
  highlight?: boolean;
  /** 试用天数（仅 free 档用）。 */
  trialDays?: number;
}

export const PLAN_OPTIONS: PlanOption[] = [
  {
    id: 'free',
    name: '免费试用',
    priceMonthly: 0,
    trialDays: 7,
    description: '先把工作流跑通，再决定付费。',
    displayItems: [
      '最多 1 个项目',
      '3 个数据源（社媒 / 电商 / 趋势各 1）',
      '试用期内 1 次 AI 报告',
    ],
  },
  {
    id: 'starter',
    name: '起步版',
    priceMonthly: 99,
    description: '持续使用，按月 / 按年。',
    displayItems: [
      '最多 10 个项目',
      '3 个数据源任选（社媒 / 电商 / 趋势）',
      '每月 10 次 AI 报告（每周最多 2 次）',
      '报告导出 PDF / 表格',
      '可分享报告链接',
      '专属售后，问题快速响应',
      '优先邮件支持',
    ],
  },
  {
    id: 'growth',
    name: '成长版',
    priceMonthly: 199,
    description: '多项目并行，深度用。',
    displayBadge: '最受欢迎',
    highlight: true,
    displayItems: [
      '项目数不限',
      '9 个数据源全开',
      '每月 30 次 AI 报告（每天最多 1 次）',
      '报告导出 PDF / 表格 + API 接入',
      '可分享报告链接',
      '自定义白标：报告加你的品牌 LOGO',
      '邀请参与共创 · 新功能优先试用',
      '专属售后，问题快速响应',
      '优先邮件支持',
    ],
  },
];

/** 套餐档位由低到高（升级 / 降级方向、`upgradeTo` 搜索顺序的唯一来源）。 */
export const PLAN_ORDER: PlanId[] = ['free', 'starter', 'growth'];

/* ===== 订阅权益发放栈（Acme Auth Demo 订阅内核 · ADR-订阅模型） ===== */

/**
 * 一条权益发放记录：每次付费购买 / 兑换码 / 后台发放都追加一条。
 *
 * ## 有效期与「升级银行」语义（用户拍板）
 * - `startsAt` / `endsAt` 为**绝对时间**。
 * - 在更高档位生效期间，低档位的时钟被「暂停」：升级时把低档位 grant 的
 *   `endsAt` 顺延 `durationDays`（见 subscriptionEngine.applyPurchase），
 *   这样更高档到期后，低档剩余天数会**自动恢复**为生效档位
 *   （即「买 99 → 升 199 立即生效 → 199 到期自动降回 99 直到 99 到期」）。
 * - `status: 'consumed'` 表示被手动降级显式消费掉，不再参与生效判定。
 */
export type GrantSource = 'purchase' | 'redeem' | 'admin' | 'trial';
export type GrantStatus = 'active' | 'paused' | 'consumed';

export interface SubscriptionGrant {
  id: string;
  /** 本条发放授予的档位。 */
  tier: PlanId;
  source: GrantSource;
  /** 生效起点（ISO）。 */
  startsAt: string;
  /** 生效终点（ISO）。升级时可能被顺延以「银行」低档剩余时间。 */
  endsAt: string;
  status: GrantStatus;
  /** 来源为兑换码时记录码值。 */
  code?: string;
  /** 来源为购买时关联的订单 id。 */
  orderId?: string;
  createdAt: string;
}

/* ===== V6-T7：档位 → 默认发版渠道（**表，不是分支**） ===== */

/**
 * 各档位的**默认发版渠道**（创始人需求⑥：「免费试用不涉及，99 / 199 需要」）。
 *
 * ## 为什么这张表放在这里（而不是放在 `types/release.ts`）
 *
 * 两条都是既有纪律，不是我临时挑的：
 * 1. **档位相关的常量只有一处**：`PLAN_OPTIONS` / `PLAN_ORDER` / `PLAN_ENTITLEMENTS`
 *    都在本文件。把"档位 → 默认渠道"放到别处，就等于**第二张按档位索引的表** ——
 *    加档位时漏改一处，症状是"新档位悄悄落在稳定版"，且不会报错。
 * 2. **档位判断不得写成业务分支**：`entitlementService.test.ts` 的断言 11 全库扫
 *    `plan === 'free'|'starter'|'growth'` 且**白名单为空**（那是 V5-T6「单一判定入口」
 *    的地基）。所以这里刻意用**查表**：`release.ts` 只做 `TABLE[plan]`，
 *    自己不 `if (plan === ...)`。写成 `if` 会让那条既有断言变红 —— 这次就真的红了，
 *    也因此把表落在了它该在的地方。
 *
 * ⚠️ 表是**穷尽型**（`Record<PlanId, …>`）：加档位时 tsc 立刻报错，逼你表态。
 * 值用 `ReleaseChannel` 这个**唯一**的渠道类型，不在这里重打 `'stable' | 'pioneer'` 字面量。
 */
export const PLAN_DEFAULT_RELEASE_CHANNEL: Record<PlanId, ReleaseChannel> = {
  // 免费试用：只收已验证过的功能（新组织**不得**默认进先锋，§14 T7 ⑤②）
  free: 'stable',
  // 付费档：默认纳入先锋（§14 T7 ⑥）
  starter: 'pioneer',
  growth: 'pioneer',
};

/* ===== V5-T6：结构化权益表 + 单一判定入口（ADR-0045） ===== */

/**
 * 可判定的能力（编译期封闭的 8 项）。
 *
 * ⚠️ **本批只对 3 项 + 1 项迁入做真实拦截**（§13 T6）：`project.create`（项目数）/
 * `source.use`（数据源数）/ `report.generate`（AI 报告额度），以及迁入结构但行为不变的
 * 回收站留存（`trashRetentionDays`，非 Capability 成员，由 `retentionDaysFor` 读）。
 * `report.export` / `report.share` / `report.whitelabel` / `api.access` **只在类型里占位**：
 * 本批**不加拦截**（详见 `PlanEntitlement` 的 `*Enabled` 注释）。
 *
 * V6：新增第 8 项 `pioneer.preview`（「新功能优先试用」）—— 它是**唯一**受发版渠道
 * 限制的能力，判定点在 `can()` 的**最前面**（早于档位），规则与词表见 `types/release.ts`。
 * ⚠️ 它**不是**"某档的权益"：任何档位都能通过"加入先锋版"拿到它，
 * 所以它不出现在 `PlanEntitlement` 里 —— 档位与渠道是**两个正交维度**。
 */
export type Capability =
  | 'project.create' // 项目数上限
  | 'source.use' // 数据源数
  | 'report.generate' // AI 报告额度
  | 'report.export'
  | 'report.share'
  | 'report.whitelabel'
  | 'api.access'
  | 'pioneer.preview'; // V6：发版渠道（先锋版专属）

/**
 * 单档权益的**结构**（"这档能给什么"的唯一机器可读表达）。
 *
 * ⚠️ **这是 ADR-0045 的核心：废止"文案即数据源"**。`PLAN_OPTIONS.displayItems` 只是
 * **给人看的卖点**，任何业务判断**不得**从它里面抠数字（旧 `BillingPage.parseAiQuota`
 * 用正则从卖点里解析额度，item 文案一改就静默改坏额度 —— 已删除，且由守卫钉死零命中）。
 *
 * `*Enabled` 的口径（易误读，务必看清）：**表示"当前版本是否已可用"，不是"套餐文案是否承诺"**。
 * `report.export` **已实现**（N20-S3：报告详情页「导出报告（HTML/PDF）」+ 动作清单 CSV）→
 * 起步 / 成长为 `true`（免费档仍 `false`，计费页标「即将开放」）；
 * `report.whitelabel` **已实现**（N20-S7：白标 LOGO + 品牌署名，仅成长版 `true`）；
 * 分享 / API 两项**尚未实现**，三档仍 `false`（`displayItems` 里"含该权益"的卖点照旧展示，
 * 功能未上线由角标说明）。哪天某项真的做出来了，把它改成 `true` 即同时解除角标与 `can()` 的拒绝。
 */
export interface PlanEntitlement {
  maxProjects: number | 'unlimited';
  maxSources: number; // free 3 / starter 3 / growth 9（ADR-0089 起跟随平台集）
  /**
   * AI 报告额度；`null` = 本档不含 AI 报告（当前三档都有，故不会出现）。
   *
   * 三种周期上限并存，判定顺序 **月 → 天 → 周**（长周期优先报，同一状态只有一种说法）：
   * - `limit` + `period`：主额度（试用期 = 合计 / 付费 = 每月）；
   * - `perDay`：每天上限（growth「每天最多 1 次」）；
   * - `perWeek`（V5-T6b 新增）：每周上限（starter「每周最多 2 次」）。
   *
   * ⚠️ `perWeek` 的上下文计数 `usedThisWeek` **必须来自真实数据**（近 7 天报告条数，
   * 见 `diagnosisStore.countReportsSince`）—— 若算不出来，就**不许在卖点里写周限**
   * （原则：不宣传拦不住的东西；能真拦就真拦，拦不了就把话说小，绝不假拦截）。
   */
  reportQuota: {
    period: 'trial' | 'month';
    limit: number;
    perDay?: number;
    perWeek?: number;
  } | null;
  exportEnabled: boolean;
  shareEnabled: boolean;
  whitelabelEnabled: boolean;
  apiEnabled: boolean;
  /**
   * 回收站留存天数（V5-T6 由 `PlanOption` 迁入，**唯一来源**）。
   *
   * ⚠️ **这是「时间」权益，不是存储/容量权益** —— 素材域永不做文件仓库（架构 §11.4 D-3），
   * 套餐卖点一律不得出现存储 / 容量 / 空间 / 网盘 / GB 字样。
   *
   * 取值（创始人 v1 拍板 · 定稿）：免费 7 天（试用期就 7 天）/ 起步 ¥99 → 30 天 /
   * 成长 ¥199 → 90 天。三档**全部提供**回收站，仅时长不同。
   * 读取口只有 `services/trashService.retentionDaysFor`（删除时快照写入 `purgeAfter`）。
   */
  trashRetentionDays: number;
}

/**
 * 三档权益表（结构化）。与 `PLAN_OPTIONS.displayItems` 的**语义自洽**由
 * `entitlementService.test.ts` 的守卫钉住（把"文案"与"结构"钉在一起，
 * **替代**旧的"从文案正则抠值"）。
 */
export const PLAN_ENTITLEMENTS: Record<PlanId, PlanEntitlement> = {
  free: {
    maxProjects: 1,
    maxSources: 3,
    reportQuota: { period: 'trial', limit: 1 },
    exportEnabled: false,
    shareEnabled: false,
    whitelabelEnabled: false,
    apiEnabled: false,
    trashRetentionDays: 7,
  },
  starter: {
    maxProjects: 10,
    maxSources: 3,
    // perWeek 2 = 卖点「每月 10 次 AI 报告（每周最多 2 次）」的后半句（V5-T6b 建模）。
    reportQuota: { period: 'month', limit: 10, perWeek: 2 },
    exportEnabled: true, // N20-S3：报告导出（HTML/PDF + CSV）已实现
    shareEnabled: false,
    whitelabelEnabled: false,
    apiEnabled: false,
    trashRetentionDays: 30,
  },
  growth: {
    maxProjects: 'unlimited',
    // ADR-0089（v2）：平台集 8→9（新增 Google Trends），growth「全开」语义跟随——
    // 否则第 9 个平台在最高档反而默认关闭，与「哪怕 9 大平台也没关系」的拍板相悖
    maxSources: 9,
    reportQuota: { period: 'month', limit: 30, perDay: 1 },
    exportEnabled: true, // N20-S3：报告导出（HTML/PDF + CSV）已实现
    shareEnabled: false,
    whitelabelEnabled: true, // N20-S7：白标 LOGO（报告署名）已实现，仅成长版
    apiEnabled: false,
    trashRetentionDays: 90,
  },
};

/** 人工诊断陪跑（独立服务，非订阅档位）。 */
export const PLAN_HUMAN_SERVICE = {
  id: 'human-service' as const,
  name: '人工诊断陪跑（独立服务）',
  badge: '高端服务',
  priceLabel: '¥5,980 起',
  duration: '4 周陪跑 · 含每周 1 次视频会议复盘',
  description:
    '人工分析师盯品类 4 周：竞品定制追踪清单、每周 1 次视频会议复盘、紧急咨询 24h SLA。这是人工服务，不是软件自动生成。',
  billing: '对公转账 / 企业发票 · 联系销售',
};

/** 按次报告计费配置（单次 ¥3000–8000，默认 ¥5000）。 */
export interface BillingConfig {
  reportPricePerUse: number;
  reportCreditsRemaining: number;
  autoRenew: boolean;
}

export const DEFAULT_BILLING: BillingConfig = {
  reportPricePerUse: 5000,
  reportCreditsRemaining: 0,
  autoRenew: true,
};

/**
 * 数据源开关的键集合（声量 9 平台，编译期封闭；ADR-0089 v2 新增 google_trends）。
 *
 * 用 `as const` 数组驱动而非手写 interface：既保证 `SourceConfig` 在编译期是
 * 封闭的 9 键（`keyof SourceConfig` 仍可被 SourcesPage 用于类型约束），
 * 又让 `readSourceConfig` 能在运行期遍历，避免为 9 个键复制 9 段校验代码。
 *
 * 命名说明：`amazonReviews` 为驼峰（前端设置对象惯例），与 `SocialPlatform`
 * 的 `amazon_reviews`（数据落库值惯例）互为映射，映射表见 `types/platformMeta.ts`。
 */
export const SOURCE_KEYS = [
  'reddit',
  'youtube',
  'amazonReviews',
  'x',
  'tiktok',
  'facebook',
  'instagram',
  'walmart',
  'google_trends',
] as const;

/** 单个数据源开关的键。 */
export type SourceKey = (typeof SOURCE_KEYS)[number];

/**
 * 数据源的分组归属——**数据的唯一真相源在此**（platformMeta.ts 反向依赖本文件，
 * 分组归属若放那边会成环；那边只保留展示标签 PLATFORM_GROUP_LABELS）。
 *
 * 分组序 = social（社媒）→ commerce（电商与测评）→ trends（搜索与趋势），
 * 与 platformMeta 的 PLATFORM_GROUP_ORDER 一致——两者漂移由 tenant.test.ts 的
 * 防漂移断言看守（改一边忘改另一边会红）。
 */
export const SOURCE_GROUP_OF: Readonly<Record<SourceKey, 'social' | 'commerce' | 'trends'>> = {
  reddit: 'social',
  youtube: 'social',
  amazonReviews: 'commerce',
  x: 'social',
  tiktok: 'social',
  facebook: 'social',
  instagram: 'social',
  walmart: 'commerce',
  google_trends: 'trends',
};

/** 分组序（与 platformMeta.PLATFORM_GROUP_ORDER 同序，防漂移断言看守）。 */
export const SOURCE_GROUP_ORDER: readonly ('social' | 'commerce' | 'trends')[] = ['social', 'commerce', 'trends'];

/**
 * 「每组一个代表 + 其余按 SOURCE_KEYS 序」的展开序：
 * 免费/起步档取前 3 = 社媒/电商/趋势**各 1 个代表**（兑现卖点「各 1」的承诺——
 * 旧实现按 SOURCE_KEYS 顺序取前 N，免费档实得 reddit+youtube+amazonReviews，
 * 「各 1」从未兑现，v2 修正）；成长档 9 = 全开。
 */
export const SOURCE_SELECTION_ORDER: readonly SourceKey[] = (() => {
  const reps: SourceKey[] = [];
  for (const group of SOURCE_GROUP_ORDER) {
    const first = SOURCE_KEYS.find((k) => SOURCE_GROUP_OF[k] === group);
    if (first) reps.push(first);
  }
  const rest = SOURCE_KEYS.filter((k) => !reps.includes(k));
  return [...reps, ...rest];
})();

/**
 * 数据源开关（声量 9 平台，ADR-0089）。
 *
 * 键集合由 `SOURCE_KEYS` 封闭；值类型收窄为 `Record`，`keyof SourceConfig`
 * 与 `SourceKey` 等价，既有 `keyof SourceConfig` 用法无需修改。
 */
export type SourceConfig = Record<SourceKey, boolean>;

/**
 * 兜底数据源开关：9 平台全开（ADR-0089 起）。
 *
 * ⚠️ **V5-T6b 起这不是"新用户的默认值"**，只是**未知档位**的兜底（`org` 缺省 / 无 `plan`
 * 时不为未知档位擅自关掉用户数据）。**开哪些源由档位决定**，见 `defaultSourcesForPlan`。
 *
 * 历史注记：本常量曾是"新用户默认全开"，那是"数据源默认值不随档位变"的遗留 ——
 * 后果是免费档首访就处于 8 开 / 上限 3 的**超额态**，且关掉的开关再也打不开。
 * V5-T6b 把默认值接回档位（创始人原话：「切换不同的权益后，其他的功能也应该要有对应的
 * 调整和阉割，否则这个价格表做的就没意义」）。
 */
export const DEFAULT_SOURCES: SourceConfig = {
  reddit: true,
  youtube: true,
  amazonReviews: true,
  x: true,
  tiktok: true,
  facebook: true,
  instagram: true,
  walmart: true,
  google_trends: true,
};

/**
 * 按套餐档位产出数据源默认值 —— V5-T6 起**真正生效**（原为 `_plan` 未使用的空钩子）。
 *
 * 口径：按 `SOURCE_KEYS` 顺序**开前 `maxSources` 个**，其余置 `false`。
 * - `free` / `starter` → 前 3 个（reddit / youtube / amazonReviews）；
 * - `growth` → 前 9 个（= 全开，ADR-0089 起）。
 *
 * ⚠️ 卖点里的「社媒 / 电商 / 测评**各 1**」「**任选**」描述的是**可选范围**，
 * 不是"默认勾选哪几个"——默认勾选只是新组织的初始值，用户可在数据源页自行调整
 * （`SourcesPage` 的开关按 `maxSources` 上限做拦截，见 `can('source.use')`）。
 *
 * **V5-T6b 起两处消费**（都读同一个函数，不各写一份口径）：
 * - `readSourceConfig`：org 没存 `settings.sources` 时的**兜底值**（首访落位）；
 * - 首访落位后 `can('source.use')` 天然不会拦（已开数 == 上限，不是超额态）。
 *
 * `plan` 缺省 / 非法 → 返回 `DEFAULT_SOURCES` 的副本（**不为未知档位擅自关掉用户数据**，
 * 与 `can()` 把缺省档位视作 `free` 的口径刻意不同：这里是"默认值"，那里是"拦截"）。
 *
 * 返回副本，避免调用方拿到 `DEFAULT_SOURCES` 引用后被就地修改。
 */
export function defaultSourcesForPlan(plan?: PlanId): SourceConfig {
  const max = plan ? PLAN_ENTITLEMENTS[plan]?.maxSources : undefined;
  if (typeof max !== 'number') return { ...DEFAULT_SOURCES };
  const out = {} as SourceConfig;
  // 按 SOURCE_SELECTION_ORDER（每组代表优先）取前 max 个——兑现「各 1」卖点
  SOURCE_SELECTION_ORDER.forEach((key, index) => {
    out[key] = index < max;
  });
  return out;
}

/** 是否为普通对象（用于运行时收窄 settings 下未知命名空间的读写值）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 org.settings.billing 读出计费配置，缺失/类型错误字段回退默认值（纯函数）。 */
export function readBillingConfig(org: Org | undefined): BillingConfig {
  const raw = org?.settings?.billing;
  const partial = isRecord(raw) ? (raw as Partial<BillingConfig>) : {};
  return {
    reportPricePerUse:
      typeof partial.reportPricePerUse === 'number'
        ? partial.reportPricePerUse
        : DEFAULT_BILLING.reportPricePerUse,
    reportCreditsRemaining:
      typeof partial.reportCreditsRemaining === 'number'
        ? partial.reportCreditsRemaining
        : DEFAULT_BILLING.reportCreditsRemaining,
    autoRenew:
      typeof partial.autoRenew === 'boolean' ? partial.autoRenew : DEFAULT_BILLING.autoRenew,
  };
}

/**
 * 从 org.settings.sources 读出数据源开关，缺失/类型错误字段回退默认值（纯函数）。
 *
 * 平台列表驱动（遍历 `SOURCE_KEYS`）而非逐字段手写，向后兼容语义：
 * - 老用户 localStorage 中只有 3 个键 → 3 键沿用原值，6 个新键填**本档位默认值**，
 *   **老配置零丢失**；
 * - `sources` 整体类型错误（字符串/数字/null/数组）→ 全量回退**本档位默认值**；
 * - 单键类型错误（如 `x: 'yes'`）→ 仅该键回退，其余保留；
 * - `sources` 含未知额外键 → 读取时忽略（写入侧的保留见 SourcesPage.toggle）。
 *
 * ⚠️ **V5-T6b：兜底值随档位走**（原为写死 `DEFAULT_SOURCES` 全开）。
 *
 * 原 bug 的正例：免费档（上限 3）首访拿到 8 个全开 → 超额态；用户关掉其中一个后
 * `enabledCount` 掉到 7，但**只要 ≥ 3 就仍然开不动**，于是**关掉的开关再也打不开**。
 * 兜底改读 `defaultSourcesForPlan(org?.plan)` 后：免费档首访 = 3 开 5 关（正好等于上限，
 * 不是超额态），关掉一个再打开 → 2 < 3 → 放行。
 *
 * 口径提醒：`org` 缺省 / 无 `plan` → `defaultSourcesForPlan(undefined)` → 全开副本
 * （不变，见该函数注释）。
 */
export function readSourceConfig(org: Org | undefined): SourceConfig {
  const raw = org?.settings?.sources;
  const partial = isRecord(raw) ? (raw as Partial<Record<SourceKey, unknown>>) : {};
  const fallback = defaultSourcesForPlan(org?.plan);
  const out = {} as SourceConfig;
  for (const key of SOURCE_KEYS) {
    const value = partial[key];
    out[key] = typeof value === 'boolean' ? value : fallback[key];
  }
  return out;
}
