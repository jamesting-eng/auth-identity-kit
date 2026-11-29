/**
 * Requires WorkBuddy managed cloud platform; deployed on EdgeOne. Other providers untested.
 * 登录态门面（V6-T2）· **按运行模式分流**。
 *
 * ## 两个模式，两套语义（不是"降级关系"）
 *
 * | | `demo` | `cloud` |
 * |---|---|---|
 * | 登录态真相源 | localStorage 标记 `oo_demo_auth` | Auth 会话（`lib/session.ts`） |
 * | `signIn()` | 写标记（任意非空邮箱 + 密码即通过） | **抛错** —— 见下 |
 * | 备注 | 演示用；**本地与 CI 唯一可跑的模式** | 真实鉴权；只在已发布注册域名可用 |
 *
 * ## ⛔ 为什么 cloud 模式下 `signIn()` 必须抛错，而不是"什么都不做"
 *
 * `signIn()` 的语义是"不校验凭据即写入登录态"。在 cloud 模式下它**必须不可用**：
 * 若它静默成功（哪怕只写本地标记），就会出现"看着进了后台、实际没登录"的假状态 ——
 * 那正是 §14 判断 2 点名要杜绝的「**看起来能用**」。
 * 反过来，若它只是 no-op，调用方会以为登录成功了继续往下走。所以选择**响亮报错**：
 * cloud 模式的登录只能走 `services/otpService.ts`（邮箱 OTP）→ `lib/session.ts`。
 *
 * ## 为什么 `isAuthed()` 仍是同步的
 *
 * `RequireAuth` 在同步渲染路径上做判定（`src/features/auth/LoginPage.tsx`）。
 * 云端的会话读取是异步的，所以这里持有一个**内存快照**，由 `lib/session.ts` 在
 * 启动时（`initAuth()`）以及每次登录态变化时写入（`setCloudAuthState`）。
 * 快照**不落盘** —— 落盘就等于造出第二个会话真相源。
 */
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import type { AuthUser } from '@/lib/session';
import { resetCloudSessionStores } from '@/lib/cloudSessionReset';

/** localStorage 持久化键（**仅 demo 模式使用**）。 */
const AUTH_KEY = 'oo_demo_auth';

/**
 * cloud 模式的登录态快照（内存态，不落盘）。
 *
 * `null` = 未登录 / 尚未初始化。由 `session.ts` 的 `initAuth()` 与
 * `onAuthStateChange` 写入 —— 其它地方**不得**直接改它。
 */
let cloudUser: AuthUser | null = null;

/** 是否已登录（同步）。 */
export function isAuthed(): boolean {
  if (isCloud()) return cloudUser !== null;
  return localStorage.getItem(AUTH_KEY) === '1';
}

/**
 * 演示模式登录（**不校验凭据**）。
 *
 * ⛔ cloud 模式下调用会抛错，理由见文件头。守卫断言见 `features/auth/authMode.test.tsx`：
 * "cloud 分支不得读 `oo_demo_auth`" + "cloud 下 `signIn()` 必须抛错"。
 */
export function signIn(): void {
  if (isCloud()) {
    throw new Error(
      '[auth] cloud 模式下没有 signIn()：真实登录必须走邮箱 OTP（services/otpService.ts）。' +
        '本地标记式登录已废止。',
    );
  }
  localStorage.setItem(AUTH_KEY, '1');
}

/**
 * 退出登录。
 *
 * - `demo`：清本地标记（同步，仍是同步语义，调用方无需改）。
 * - `cloud`：清内存快照**并**调 SDK 登出（异步，fire-and-forget）。
 *   SDK 保证"无论服务端返回什么都清本地"，所以这里不等结果也能保证本地已登出。
 */
export function signOut(): void {
  localStorage.removeItem(AUTH_KEY);
  cloudUser = null;
  if (isCloud()) {
    // red②：清掉上一账号的全部本地会话态（租户 + 业务），下次登录从干净态重建，杜绝串号
    // （demo 模式不清 —— 演示数据要留着，否则下次登录会变空）。
    resetCloudSessionStores();
    void getCloudClient()
      .auth.signOut()
      .catch(() => {
        // 断网时也必须能登出：本地已清，这里不向上抛（否则界面会卡在"登出失败"）。
      });
  }
}

/**
 * 写入 cloud 登录态快照（**仅供 `lib/session.ts` 调用**）。
 *
 * 单独导出而不是直接导出可变变量：让"谁在写登录态"只有一个入口，便于审计。
 * demo 模式下是 no-op（避免演示路径被云端的空会话覆盖成"未登录"）。
 */
export function setCloudAuthState(user: AuthUser | null): void {
  if (!isCloud()) return;
  cloudUser = user;
}

/** 读 cloud 登录态快照（未登录 / demo 模式返回 `null`）。 */
export function getCloudAuthUser(): AuthUser | null {
  return isCloud() ? cloudUser : null;
}
