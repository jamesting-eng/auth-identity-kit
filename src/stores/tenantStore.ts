/**
 * 租户上下文（T-CB02.1）：多租户会话状态。
 *
 * 取代 T-CB01 中 5 个 store 硬编码的 `DEMO_ORG` 常量，提供：
 * - currentOrgId：当前活跃组织（即所有 Repo.* 调用的 orgId 来源）。
 * - orgList：可切换的组织列表（demo 由 orgsRepo 反查；**cloud 由"我的 memberships"得出**）。
 * - getOrgId()：同步取值器（未显式选 org 时的行为**按模式分流**，见下）。
 *
 * 不触动 T-CB01 的仓储抽象 / 双写模式 / LocalBackend 隔离逻辑；
 * 仅把"取 orgId 的来源"从常量升级为可解析的会话上下文。
 *
 * ## V6-T3：`getOrgId()` 的固定回退按模式分流（本片最关键的一处改动）
 *
 * 原实现「未选组织 → 一律回退 `DEFAULT_ORG_ID = 'org-verify'`」在 demo 下是便利，
 * 在 cloud 下则是**隐性越权写**：真实用户没选组织时，数据会被写进**演示组织**
 * （§14 基线 #1 第 3 列 / 判断 8 第 6 点）—— 它比"读越权"更糟，因为它**改了**别人的数据。
 *
 * | 模式 | `currentOrgId` 为空时 `getOrgId()` | 理由 |
 * |---|---|---|
 * | `demo` | 返回 `DEFAULT_ORG_ID` | repo 测试 fixture 与首启演示**依赖它**（706 用例口径） |
 * | `cloud` | **抛 `OrgContextMissingError`** | 无组织时**没有**合法的 orgId 可返回；不抛错就只能编一个 |
 *
 * ⚠️ 为什么 cloud 下选择**抛错**而不是返回 `null`：
 * 返回 `null` 会把"该处理"变成"每个调用点各自决定"（`string | null` 要污染 20+ 个
 * store / 页面签名，漏判一处就是静默写坏数据）；抛错是**同步、响亮、单点**的，
 * 且写路径与读路径**同时**被拦（不存在"读的时候忘了判"）。这是 §14 判断 8 的
 * 话术落法之一：「回退默认 org 会把真实用户的数据写进演示组织」——本改动让它**写不出来**。
 *
 * 需要"未选组织"的 UI（不抛错的读法）请用 {@link resolveOrgId} 并渲染
 * {@link ORG_REQUIRED_MESSAGE}，**不要**去 catch 上面那个错误。
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Membership, MemberRole, Org } from '@/types/tenant';
import { isCloud } from '@/lib/mode';

/** 默认组织：与 T-CB01 既有 seed / repo 测试 fixture 保持一致（'org-verify'）。 */
export const DEFAULT_ORG_ID = 'org-verify';

/**
 * 未选组织时的用户可读提示（**唯一来源**，UI 不得各写一份）。
 *
 * 措辞刻意是陈述句：这里没有任何"用户做错了"的暗示，只是"还没有可选的组织"。
 */
export const ORG_REQUIRED_MESSAGE = '请先选择组织';

/**
 * `cloud` 模式下"当前无组织"时**不得**编造一个 orgId（V6-T3）。
 *
 * 它是 `Error` 而非返回 `null`：让越权写在类型与运行期**都**走不通。
 */
export class OrgContextMissingError extends Error {
  constructor(detail: string) {
    super(`[tenant] 当前没有可用的组织：${detail}`);
    this.name = 'OrgContextMissingError';
  }
}

export interface TenantState {
  /**
   * 当前活跃组织 id；`null` 表示尚未选择。
   *
   * ⚠️ 它是 `string | null`（V6-T3 之前的写法的**非空假设已在此去掉**）：
   * 取值的容错规则不在类型上，而在 {@link getOrgId} / {@link resolveOrgId}。
   */
  currentOrgId: string | null;
  /** 可切换的组织列表（cloud 下 = 我的 memberships 对应的组织）。 */
  orgList: Org[];
  /**
   * 当前用户的成员关系（V6-T3 新增）。
   *
   * 与 `orgList` 分开存：`orgList` 是**给 UI 用的组织对象**，`membershipList` 是
   * **"我为什么能看见它"的凭据**。两者不可互相推导（membership 里没有组织名，
   * org 里没有角色），所以不做"合成一个对象"的抽象 —— 那会让"角色从哪来"变得含糊。
   */
  membershipList: Membership[];
  setCurrentOrg: (orgId: string | null) => void;
  setOrgList: (orgs: Org[]) => void;
  setMembershipList: (memberships: Membership[]) => void;
}

export const useTenantStore = create<TenantState>()(
  persist(
    (set) => ({
      currentOrgId: null,
      orgList: [],
      membershipList: [],
      setCurrentOrg: (orgId) => set({ currentOrgId: orgId }),
      setOrgList: (orgList) => set({ orgList }),
      setMembershipList: (membershipList) => set({ membershipList }),
    }),
    { name: 'orbit:tenant', version: 1 },
  ),
);

/**
 * 纯解析当前活跃 orgId（**不抛错**）：无有效组织时返回 `null`。
 *
 * 适用：需要在 UI 上判断"该显示请先选择组织还是显示数据"的场合。
 * 不适用：需要真的拿 orgId 去读写数据的场合 —— 那里必须用 {@link getOrgId}，
 * 因为 `null` 一旦被 `??` 兜掉就等于把本函数的判断作废。
 */
export function resolveOrgId(): string | null {
  const id = useTenantStore.getState().currentOrgId;
  return id && id.length > 0 ? id : null;
}

/**
 * 同步取值器：返回当前活跃 orgId（**模式分流的容错规则，见文件头注释**）。
 *
 * - demo：未选组织时回退 `DEFAULT_ORG_ID`（既有行为**逐字保留**，706 用例口径不动）；
 * - cloud：未选组织时**抛 `OrgContextMissingError`**，绝不回退到演示组织。
 *
 * ⚠️ 调用方**不要** try/catch 它然后继续写 —— catch 之后你手上还是没有 orgId，
 * 任何继续写的动作都只能靠编一个值，那正是本改动要拦住的事。
 * 要"无组织时优雅降级"的界面请改用 {@link resolveOrgId}。
 */
export function getOrgId(): string {
  const id = resolveOrgId();
  if (id) return id;
  if (isCloud()) {
    throw new OrgContextMissingError(
      'cloud 模式下不再回退 DEFAULT_ORG_ID（那会把真实数据写进演示组织，见 §14 判断 8 第 6 点）；' +
        '请先用 bootstrapSession() 按 memberships 解析出组织',
    );
  }
  return DEFAULT_ORG_ID;
}

/**
 * 读取当前组织对象（用于顶栏展示）。
 *
 * 容错规则与 {@link getOrgId} **同源**（因此 demo 行为不变）；差别只有一处：
 * cloud 下无组织时**返回 `undefined` 而不是抛错** —— 它是**纯展示用途**，
 * 顶栏因为"还没选组织"渲染不出名字是正常态，不该把整个工作台炸掉。
 */
export function getCurrentOrg(): Org | undefined {
  const { orgList } = useTenantStore.getState();
  const id = resolveOrgId() ?? (isCloud() ? undefined : DEFAULT_ORG_ID);
  if (!id) return undefined;
  return orgList.find((o) => o.id === id);
}

/* ===== V6-T10：`membershipList` 的消费者（组织与成员管理页） ===== */

/**
 * 「我在某个组织里的角色」 —— **UI 前馈，不是权限判定**。
 *
 * ⚠️ 用它的方式只有一种：决定**画什么**（比如"要不要给出管理按钮"）。
 * 任何"这个操作能不能做"的结论**必须**来自 `services/membershipService.ts` 的
 * `judgeMembershipAction()` —— ADR-0057 的原话是「**判决点在 `membershipService.ts`，
 * 不是按钮**」。若哪天有人把本函数的结论当权限用，四条不变量就退化成"按钮不见了"，
 * 而**那种失效不会让任何测试变红**（§14「三种不会红的失效模式」里的第一种）。
 *
 * 来源按模式分流 —— 两边都是**真值**，不是"一个真值一个兜底"：
 *
 * | 模式 | 来源 | 为什么它是真值 |
 * |---|---|---|
 * | `cloud` | `membershipList`（T3 由 `listMyMemberships()` 填，见 `bootstrapCloudSession`） | 它是 RLS 允许我看见的行（只有我的），角色由**数据库**说话 |
 * | `demo` | 演示身份**就是**每个演示组织的 `ownerId`（`localSession.createOrg` 与 `seedDemoOrg` 都这么写） | 所以"我在演示组织里的角色 = owner"是**事实**，不是编的默认值 |
 *
 * 返回 `null` 的情形：没有该组织（cloud 下 = 我不是它的成员）/ 没有活动组织。
 * ⚠️ **`null` 不等于"没权限"**：它只意味着"这一层查不到"，调用方不得据此推断权限，
 * 更不得据此把它当成"拒绝"（拒绝只有 `judgeMembershipAction` 能给）。
 */
export function myRoleIn(orgId: string): MemberRole | null {
  if (!orgId) return null;
  const { membershipList, orgList } = useTenantStore.getState();
  const mine = membershipList.find((m) => m.orgId === orgId);
  if (mine) return mine.role;
  // demo 没有 memberships 表（`membershipList` 恒为空是**正常态**，不是缺数据）
  if (isCloud()) return null;
  return orgList.some((o) => o.id === orgId) ? 'owner' : null;
}
