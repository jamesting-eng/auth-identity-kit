/**
 * 云端会话态清空（red② · 防串号）。
 *
 * ## 它解决什么
 *
 * cloud 模式下，`signOut()` 原本只清 `oo_demo_auth` 标记与内存登录态，
 * **不碰**持久化的 `orbit:tenant`（上一账号的 orgList / membershipList / currentOrgId）
 * 也不碰任何业务 store。于是 B 账号登录后，`getOrgId()` 仍指向 A 的组织，
 * 云端读数据按 A 的 orgId 走 —— B 看到了 A 的数据（串号）。
 *
 * 本模块把"上一账号的全部本地会话态"一次性清空，使下一个账号登录时从干净态重建。
 *
 * ## 为什么是独立模块（不是塞进 `auth.ts` 或 `localSession.ts`）
 *
 * - `auth.ts` 是极早期被全局 import 的门面，若它静态引 `localSession`（后者又引
 *   `subscriptionService` 等一串），容易形成 import 环；本模块只依赖 store，无环。
 * - `localSession.ts` 在 demo 分支要把演示数据**留着**（清了下次登录会变空），
 *   而这里只服务于 cloud 登出 —— 语义分开，不互相污染。
 *
 * ## 清什么、不清什么
 *
 * - 持久化层：除 `orbit:lang`（语言偏好，跨账号保留）外，清掉全部 `orbit:` / `orbitcb:`
 *   数据分桶——**包括 `orbit:ui`**：引导状态（onboardingDone / workbenchGuideSeen）是
 *   "这个账号看没看过"的账号级状态，必须随切号清空，否则新账号继承上一账号的
 *   guideSeen=true → 工作台导览卡永不弹、FeedPage 也不重定向到启动台。
 * - 内存层：把租户 store 与 UI store 重置为初始空态（zustand persist 会据此回写干净的
 *   `orbit:ui`，杜绝同 SPA 内切号仍读旧值）。
 * - **各产品自己的业务 store 不在此模板的依赖链内**：用 `registerSessionResetHook()`
 *   注册你自己的清理回调即可（见下）。这样登录门模板保持零业务耦合。
 * - **只由 `lib/auth.ts` 的 `signOut()` 在 `isCloud()` 分支调用**；demo 模式不走这里。
 */

import { useTenantStore } from '@/stores/tenantStore';
import { useUiStore } from '@/stores/uiStore';

/** 产品侧可注册的"业务态清空"钩子（业务 store 不属于登录门模板，故不静态引入）。 */
type SessionResetHook = () => void;
const sessionResetHooks: SessionResetHook[] = [];

/** 注册一个在 cloud 登出时执行的业务态清空回调。重复注册按注册顺序执行。 */
export function registerSessionResetHook(hook: SessionResetHook): () => void {
  sessionResetHooks.push(hook);
  return () => {
    const i = sessionResetHooks.indexOf(hook);
    if (i >= 0) sessionResetHooks.splice(i, 1);
  };
}

/** 清持久化时**必须豁免**的键。
 *  - `orbit:lang`：语言偏好（UI 级、跨账号保留）。
 *  - `orbit:account-shape:` / `orbit:password-set:`：**uid 隔离的账号事实**（不是会话态）。
 *    它们记录「这个 uid 是手机号/邮箱建号」「这个 uid 设过密码」，键名自带 uid 后缀，
 *    换账号读不到彼此，故登出保留不会串号；若清掉，同一账号重登后个人中心「首次设密码」
 *    蓝卡与工作台安全引导卡会误判为未完成/完成而消失（创始人真机实证）。
 *  ⚠️ `orbit:ui` 刻意不在其中——引导状态必须随切号清空（见文件头）。 */
const PERSIST_KEEP = new Set([
  'orbit:lang',
  'orbit:account-shape:',
  'orbit:password-set:',
]);

/** key 是否精确豁免，或以某个豁免前缀开头（uid 隔离的事实键带后缀）。 */
function isPersistKept(key: string): boolean {
  for (const kept of PERSIST_KEEP) {
    if (key === kept || key.startsWith(kept)) return true;
  }
  return false;
}

/**
 * 清掉 cloud 账号的全部本地会话态（持久化 + 内存），杜绝切换账号后串号。
 *
 * ⚠️ 只有"数据分桶"被清；语言偏好被豁免，`orbit:ui`（引导状态）刻意不清。
 */
export function resetCloudSessionStores(): void {
  // 1) 持久化层：清掉除语言偏好外的全部 orbit: / orbitcb: 数据分桶（含 orbit:ui）
  const toRemove: string[] = [];
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (
      key &&
      (key.startsWith('orbit:') || key.startsWith('orbitcb:')) &&
      !isPersistKept(key)
    ) {
      toRemove.push(key);
    }
  }
  toRemove.forEach((key) => window.localStorage.removeItem(key));

  // 2) 内存层：租户上下文整体置空（当前组织显式置 null，防止指向上一账号看不见的组织）
  useTenantStore.setState({ currentOrgId: null, orgList: [], membershipList: [] });

  // 2.5) 内存层：UI 引导状态回初始态。zustand persist 会据此回写 orbit:ui，
  //      使同一次 SPA 会话内换号也拿干净的 false（否则内存里仍是上一账号的 true）。
  useUiStore.setState({
    activeModule: 'feed',
    filter: { groupsOr: [] },
    sidebarExpanded: false,
    onboardingDone: false,
    onboardingSkipped: false,
    workbenchGuideSeen: false,
    workbenchTourOpen: false,
  });

  // 3) 产品侧注册的业务态清空回调（本模板不带任何业务 store，接入方自行注册）
  sessionResetHooks.forEach((hook) => hook());
}
