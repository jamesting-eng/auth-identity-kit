/**
 * Requires WorkBuddy managed cloud platform; deployed on EdgeOne. Other providers untested.
 * 会话（V6-T2）· 真实登录态的**只读薄封装**。
 *
 * ## 它替代了什么
 *
 * 此前 `src/lib/auth.ts` 用 localStorage 一个标记（`oo_demo_auth`）当登录态，
 * 任意邮箱 + 任意密码即通过。**那不是鉴权，是"页面在说谎"**（§14 基线 #2）。
 * 云端的真相源是 Auth 的会话，本模块只做三件事：读、订阅、登出。
 *
 * ## 三条边界（避免又造一个真相源）
 *
 * 1. **不新建 `User` 类型**（§14 判断 3 分侧表第 1 行）：身份真相源在 Auth，
 *    这里只把 `CloudUser` **投影**成业务真正需要的两个字段 `AuthUser`。
 *    想加字段？先问"它是身份还是非身份属性"——非身份属性应该进 `profiles` 表。
 * 2. **不缓存到 localStorage**：SDK 自己的 `CloudAuthStorage` 已经管会话持久化与续期；
 *    我们再存一份就会出现"两份会话、只登出掉一份"。
 * 3. **不做"先试登录失败再试注册"的兜底**：SDK 文档明确否掉了这种写法
 *    （会把"密码错"这类真实错误掩盖成一次莫名的注册尝试）。
 *
 * ## V6-T3 扩到的第二条边界：**"当前会话能看见哪些组织"也在这里**
 *
 * 组织可见性的真相源是 `memberships` 表 + RLS，不是前端过滤。本模块只负责
 * 「问服务端要我的成员关系」这一跳（{@link listMyMemberships}）与
 * 「把 orgId 换成组织对象」这一跳（{@link listMyOrgs}），
 * **不做任何本地过滤** —— 前端过滤会被误读成"隔离在这里"，而隔离实际上在 RLS。
 */
import type { CloudUser } from '@example/cloud-sdk';
import type { Membership, MemberRole, Org } from '@/types/tenant';
import { orgIdsOfMemberships } from '@/types/tenant';
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import { setCloudAuthState } from '@/lib/auth';

/**
 * 业务所需的身份投影：**只有 id 与 email**。
 *
 * 为什么没有 phone：平台 Auth 明确不支持 phone / SMS（§14 能力边界），
 * 多留一个字段就等于承诺一件做不到的事。
 */
export interface AuthUser {
  /** `auth.uid()`（TEXT）。数据库 RLS 用的就是它。 */
  id: string;
  /** 账号主键即邮箱（平台没有独立用户名）。 */
  email: string;
}

/** 把 SDK 的用户对象投影成 `AuthUser`；缺邮箱时给空串而不是 undefined（UI 不显示 undefined）。 */
function toAuthUser(u: CloudUser): AuthUser {
  return { id: u.id, email: u.email ?? '' };
}

/**
 * 读当前会话（未登录返回 `null`）。
 *
 * demo 模式下**永远返回 `null` 且不发任何请求** —— 本地与 CI 不许联网。
 */
export async function getSession(): Promise<AuthUser | null> {
  if (!isCloud()) return null;
  const { data, error } = await getCloudClient().auth.getSession();
  if (error || !data) return null;
  return toAuthUser(data.user);
}

/** 登出。cloud 走 SDK（它保证断网也能登出：本地一定清）；demo 由 `lib/auth.ts` 清标记。 */
export async function signOut(): Promise<void> {
  if (!isCloud()) return;
  await getCloudClient().auth.signOut();
  setCloudAuthState(null);
}

/**
 * 订阅登录态变化，返回退订函数。
 *
 * SDK 在订阅时会**立即回放一次** `INITIAL_SESSION`（否则调用方无法区分
 * "还没初始化完"与"初始化完了但没登录"，首屏会闪一下登录页），所以这里不再手动补一次。
 */
export function onAuthStateChange(cb: (user: AuthUser | null) => void): () => void {
  if (!isCloud()) return () => {};
  return getCloudClient().auth.onAuthStateChange((_event, session) => {
    cb(session ? toAuthUser(session.user) : null);
  });
}

/**
 * 启动时初始化登录态（幂等）：订阅变化 + 立刻读一次。
 *
 * ⚠️ 必须在**首屏渲染前**调用（`src/main.tsx`），否则云模式下 `RequireAuth` 会先看到
 * "未登录"并跳一次登录页 —— 用户会看到一次无意义的闪屏。
 *
 * demo 模式下是**纯 no-op**（连客户端都不会被构造，见 `cloud.ts` 的 lazy 设计）。
 */
export async function initAuth(): Promise<void> {
  if (!isCloud()) return;
  onAuthStateChange((user) => setCloudAuthState(user));
  setCloudAuthState(await getSession());
}

/* ===== V6-T3：组织可见性（我的 memberships） ===== */

/** 云端 `memberships` 行的形状（`SELECT` 回来的字段名是 snake_case）。 */
interface MembershipRow {
  id?: unknown;
  org_id?: unknown;
  owner_id?: unknown;
  role?: unknown;
  email?: unknown;
  display_name?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
}

/** 角色白名单（与 `MemberRole` **同一套词**；非法值一律降级为最小权限 `member`）。 */
const ROLES: readonly MemberRole[] = ['owner', 'admin', 'member'];

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * 把云端行投影成 `Membership`（纯函数，导出以便单独断言）。
 *
 * 三处刻意的取舍：
 * 1. **非法 `role` 降级为 `'member'`**（最小权限），不抛错：一行脏数据不该让整个
 *    组织列表加载失败，但也**绝不**降级成 `'owner'`（那是提权方向）。
 * 2. **`owner_id` 缺失 → `userId` 为空串**而不是 `undefined`：类型是 `string`，
 *    且空串在 UI 上可辨认（`undefined` 会渲染成字面量 "undefined"）。
 * 3. **不在这里做"是不是我"的过滤**：RLS 已经只回本人的行；前端再过滤一次会
 *    制造"隔离在这一层"的错觉（§14 判断 8 第 7 点：前端清理只是 UX）。
 */
export function rowToMembership(row: MembershipRow): Membership {
  const role = asString(row.role);
  const orgId = asString(row.org_id);
  return {
    id: asString(row.id) || `${orgId}:${asString(row.owner_id)}`,
    orgId,
    userId: asString(row.owner_id),
    role: (ROLES as readonly string[]).includes(role) ? (role as MemberRole) : 'member',
    email: asString(row.email) || undefined,
    displayName: asString(row.display_name) || undefined,
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at) || asString(row.created_at),
  };
}

/**
 * 读"我的 memberships"（`cloud` 下唯一合法的组织列表来源）。
 *
 * ⚠️ **这是 §14 基线 #6 的收口点**：此前 `orgList` 的来源是
 * `readRaw('orgs')` —— 一次**绕过 orgId 过滤的全量读**，demo 下无害，
 * cloud 下等于"用户能看到全部组织"。换成查 `memberships` 之后，
 * 能看见哪些组织由**数据库**说话（RLS 子查询命中它才回行），前端不再参与判定。
 *
 * - `demo` 模式：返回 `[]` 且**不发任何请求**（本地与 CI 一律不联网）；
 * - `cloud` 模式：`select('*')`（不带任何"我的"过滤条件 —— 过滤是 RLS 的职责，
 *   前端手传 `owner_id` 恰恰是平台明令禁止的，见 §14 判断 8 第 1 点）。
 */
export async function listMyMemberships(): Promise<Membership[]> {
  if (!isCloud()) return [];
  const { data, error } = await getCloudClient().database.from('memberships').select('*');
  if (error) throw new Error(`[session] 读取 memberships 失败：${error.message}`);
  return ((data ?? []) as MembershipRow[]).map(rowToMembership);
}

/**
 * 读"我的组织对象"（由 memberships 的 orgId 列表驱动）。
 *
 * 为什么要两跳：`memberships` 里**没有组织名 / 套餐**（那是 `orgs` 的列，
 * 真相源唯一）。所以先拿 orgId 列表，再用 `.in('id', ids)` 取回组织行。
 * 不做 join、不做本地缓存 —— 组织名改了要立刻可见。
 *
 * ⚠️ `.in()` 的入参来自 {@link listMyMemberships}，**不是** `readRaw('orgs')`：
 * 顺序与去重由 {@link orgIdsOfMemberships} 负责（同一 org 多条 membership 只取一次）。
 */
export async function listMyOrgs(): Promise<Org[]> {
  if (!isCloud()) return [];
  const ids = orgIdsOfMemberships(await listMyMemberships());
  if (ids.length === 0) return [];
  const { data, error } = await getCloudClient()
    .database.from('orgs')
    .select('*')
    .in('id', ids);
  if (error) throw new Error(`[session] 读取 orgs 失败：${error.message}`);
  return (data ?? []) as Org[];
}
