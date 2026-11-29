/**
 * 集合注册表与仓储获取（T-CB01 仓储基座）。
 *
 * COLLECTIONS 集中声明所有云端集合名；getRepo<T> 按集合名返回已绑定的 DataBackend<T>。
 * 未来新增集合只需在此注册，并在 src/repositories 下挂载对应 repo 单例。
 *
 * ## 模式解析（V6-T1 改）
 *
 * `src/repositories/*.ts` 里的 repo 全部是**模块级单例**（`export const projectsRepo =
 * getRepo<ProjectDoc>('projects')`），即本函数在**模块加载时**就会被求值一次。
 *
 * ⚠️ 所以"后端选择"**绝不能**落在本函数的求值时机上 —— 否则登录前固化成 LocalBackend，
 * 接入云端永远不生效（C1 文档 §1.10 基线 #10 点名的**陷阱一**，且失败方式是
 * "静默继续用本地数据"，比报错更难查）。
 *
 * 现在的分工：本函数只负责把 **collection + 集合名** 交给 `createBackend`，而后端选择由
 * `backend.ts` 的 `ModeAwareBackend` 在**每一次操作**时重新解析（`demo` → LocalBackend，
 * `cloud` → 直接抛 `CloudBackendUnavailableError`，**不静默降级**）。
 * 由 `backend.test.ts` 的回归用例钉住：「先 getRepo，再切模式，仍须落到正确后端」。
 */
import type { BaseDoc } from '@/types/tenant';
import type { DataBackend } from '@/lib/backend';
import { createBackend } from '@/lib/backend';

/** 所有集合名常量（键名即语义，值为 localStorage/云端 collection 名）。 */
export const COLLECTIONS = {
  /** @deprecated 待 S4 移除（雷达删 products） */
  products: 'products',
  competitors: 'competitors',
  projects: 'projects',
  categories: 'categories',
  /** @deprecated 待 S4 移除（雷达删 customers） */
  customers: 'customers',
  tagGroups: 'tagGroups',
  tags: 'tags',
  tagLinks: 'tagLinks',
  snapshots: 'snapshots',
  alerts: 'alerts',
  diagnosisReports: 'diagnosisReports',
  decisionReports: 'decisionReports',
  mentions: 'mentions',
  painPoints: 'painPoints',
  /** V4-S1：营销活动 / 素材清单落盘（LocalBackend 双写，orgId 隔离）。 */
  campaigns: 'campaigns',
  materials: 'materials',
  orgs: 'orgs',
  orgMembers: 'orgMembers',
  /**
   * V6-T10：成员邀请（`MembershipInvite`）。
   *
   * ⚠️ 只登记在**前端仓储层**，与"本批零迁移"不冲突：`COLLECTIONS` 决定的是
   * `orbitcb:<name>` 这个 localStorage 命名空间，**不是数据库表**。
   * 云端那一侧需要的是 `membership_invites` 表（尚未建）→ 故 cloud 下
   * `inviteMember()` **如实拒绝**（`CLOUD_INVITES_NOT_READY`），不写本地假记录。
   */
  membershipInvites: 'membershipInvites',
  /**
   * V6-T6：两本台账（**追加式**，只插不改）。
   *
   * ⚠️ 与 `membershipInvites` 同款说明：这是**前端仓储命名空间**登记，不是数据库表
   * （"本批零迁移"仍然成立）。云端那一侧要的是 `usage_events` / `billing_ledger` 两张表，
   * 尚未建 → cloud 下 `usageService` 回 `LEDGER_BACKEND_NOT_READY`，**不写本地假账**。
   *
   * ⚠️ 为什么两本台账只登记两个集合（而不是订单 / 退款 / 调整各一个）：
   * **台账是流水，不是三张表** —— `billingLedger` 存 `order.created / order.paid /
   * order.cancelled / order.expired / refund.appended / plan.adjusted` 六类追加项，
   * 订单的当前状态是**对流水折叠出来的**（`foldOrders`）。这样"退款追加式"就不是一条纪律，
   * 而是**结构上唯一可能**（没有任何代码路径能改写已有行）。
   */
  usageEvents: 'usageEvents',
  billingLedger: 'billingLedger',
  /**
   * 兑换码（冷启动内测邀请有奖 / 推广活动发放）。前端仓储命名空间登记；
   * 云端对应 `redemption_codes` 表（上云后建）。orgId 用 'system' 表示全局码，
   * 任意组织均可兑换。
   */
  redemptionCodes: 'redemptionCodes',
  /**
   * V6-T8：营销同意流水 + 邮件外发留痕（**都是追加式**）。
   *
   * ⚠️ 同 `membershipInvites` / 两本台账的说明：这是**前端仓储命名空间**登记，
   * 不是数据库表（"本批零迁移"仍成立）。云端那一侧要的是 `consent_records` /
   * `mail_send_records` 两张表；注册路径的同意写入走 `services/consentService.ts`
   * 的云端分支，**写不进去就如实拒**，绝不回落本机造一条假同意。
   */
  consentRecords: 'consentRecords',
  mailSendRecords: 'mailSendRecords',
  projectEvents: 'projectEvents', // W1：决策留痕 / 时间线（append-only）
} as const;

export type CollectionName = keyof typeof COLLECTIONS;

/** 按集合名获取对应的数据仓储（默认 LocalBackend）。 */
export function getRepo<T extends BaseDoc>(collection: CollectionName): DataBackend<T> {
  return createBackend<T>(COLLECTIONS[collection]);
}
