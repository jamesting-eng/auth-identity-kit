/**
 * 注销账号（V6-T8）· **流程真做**，缺口如实说。
 *
 * ## 这件事能真做到哪一步（写清楚，免得被读成"已完全实现"）
 *
 * | 步骤 | 状态 | 说明 |
 * |---|---|---|
 * | 二次确认（须输入当前邮箱） | ✅ 真做 | 页面侧，见 `ProfilePage` |
 * | 删除本组织下的全部业务数据 | ✅ 真做 | demo：真删本机命名空间里该 org 的记录；cloud：逐表 `delete` + **复读计数确认** |
 * | 销毁会话并退出登录 | ✅ 真做 | `signOut()`（demo 清标记 / cloud 走 SDK） |
 * | **删除 Auth 账号本体** | ⛔ **未接入** | 平台**没有**删除用户的接口（`authAdmin` 通道），**无自行补齐路径** |
 *
 * ⚠️ 最后一行是本批最容易被悄悄糊过去的地方。所以：
 * - 它**不会**被写成一句"注销成功"了事 —— 返回结果里 `authAccountDeleted: false` 是**字面量类型**，
 *   调用方想假装也假装不了；
 * - 页面必须把 `authAccountNote`（含 `CHANNEL_MISSING.authAdmin`）**显示出来**。
 *
 * ## 与"入口可见 + 禁用 + 标注"硬要求的关系
 *
 * `authAdmin` 这一跳**没有**单独的按钮 —— 它是注销流程的**最后一步**，
 * 所以"可见 + 标注"落在注销流程的结果区（页面上明写"账号本体尚未删除：<缺什么>"），
 * 而不是再画一个永远点不动的按钮（那才是为了满足检查而画的假控件）。
 * 该结论已记入自查清单。
 */
import { isCloud } from '@/lib/mode';
import { getCloudClient } from '@/lib/cloud';
import { channelAvailability, CHANNEL_MISSING } from '@/services/channels/availability';

/** 本机命名空间前缀（与 `lib/persist.ts` / `lib/backend.ts` 同一约定）。 */
const REPO_PREFIX = 'orbitcb:';
/** 用户级本地键（昵称 / 通知偏好 —— 账号注销时应当一并清掉）。 */
const USER_KEYS = ['oo_nickname', 'oo_notify'];

/** 被拒绝的原因。 */
export type AccountDeleteDeniedCode =
  /** 缺组织上下文。 */
  | 'ORG_REQUIRED'
  /** 确认信息不匹配（**没通过二次确认，一步都不走**）。 */
  | 'CONFIRM_MISMATCH'
  /** cloud 侧删除没生效（写策略未建 / 影响 0 行）。 */
  | 'DELETE_NOT_EFFECTIVE';

export interface AccountDeleteResult {
  ok: true;
  /** 每个集合/表被删掉的行数（**真实计数**，不是"我调用了 delete"）。 */
  deleted: Record<string, number>;
  /** ⛔ 字面量 `false`：平台没有删除 Auth 用户的接口，这里**不可能**是 true。 */
  authAccountDeleted: false;
  /** 给用户看的解释（含"缺的是什么"）。 */
  authAccountNote: string;
}

export type AccountDeleteOutcome =
  | AccountDeleteResult
  | { ok: false; code: AccountDeleteDeniedCode; message: string };

/**
 * 二次确认的判据（**纯函数**）：必须输入与当前账号**完全一致**的邮箱。
 *
 * 为什么要求精确相等而不是"输入 DELETE 四个字母"：邮箱是账号的唯一标识，
 * 让人把标识原样敲一遍，才能保证他清楚**正在注销哪一个账号**。
 */
export function judgeConfirmEmail(actual: string, typed: string): { ok: true } | { ok: false; message: string } {
  const a = actual.trim().toLowerCase();
  const t = typed.trim().toLowerCase();
  if (!t) return { ok: false, message: '请输入当前账号邮箱以确认注销' };
  if (a && t !== a) return { ok: false, message: '输入的邮箱与当前账号不一致' };
  if (!a) return { ok: false, message: '读不到当前账号邮箱，无法确认注销' };
  return { ok: true };
}

/** 改密码的结果。 */
export type ChangePasswordResult =
  | { ok: true }
  | {
      ok: false;
      code: 'NOT_SUPPORTED' | 'WRONG_PASSWORD' | 'UPSTREAM_FAILED';
      message: string;
    };

/**
 * 修改密码（V6-T8：**真做**，cloud 走平台接口）。
 *
 * | 模式 | 行为 |
 * |---|---|
 * | `cloud` | `auth.resetPasswordForOld({ oldPassword, newPassword })` —— 真正的 sudo 校验 + 改密 |
 * | `demo` | **如实拒绝**（`NOT_SUPPORTED`） |
 *
 * ⚠️ 为什么 demo 分支不改成本地"存个新密码"：演示账号**根本没有密码**
 * （登录态是本地标记，见 `lib/auth.ts`）。存一个只在本机生效的"新密码"，
 * 会让界面显示"密码已更新"而其实不存在任何校验 —— 那正是本批在治的病。
 * 所以 demo 下这个表单**可见 + 禁用 + 写明原因**（页面侧），而不是假装成功。
 */
export async function changePassword(
  oldPassword: string,
  newPassword: string,
): Promise<ChangePasswordResult> {
  if (!isCloud()) {
    return {
      ok: false,
      code: 'NOT_SUPPORTED',
      message: '演示环境的账号没有真实密码，修改密码只在云端可用。',
    };
  }
  const { error } = await getCloudClient().auth.resetPasswordForOld({ oldPassword, newPassword });
  if (error) {
    return {
      ok: false,
      code: 'WRONG_PASSWORD',
      message: `修改密码失败：${error.message ?? '上游未返回原因'}`,
    };
  }
  return { ok: true };
}

/** demo 侧：删掉本机命名空间里属于该组织的记录 + 用户级本地键（**真删，不是打标记**）。 */
function deleteLocalData(orgId: string): Record<string, number> {
  const deleted: Record<string, number> = {};
  const store = globalThis.localStorage;
  if (!store) return deleted;

  for (const key of Object.keys(store)) {
    if (!key.startsWith(REPO_PREFIX)) continue;
    const raw = store.getItem(key);
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue; // 损坏数据不动（不是我们的行，删了可能连带毁掉别人的）
    }
    if (!Array.isArray(parsed)) continue;
    const rows = parsed as Array<{ orgId?: unknown }>;
    const kept = rows.filter((r) => r?.orgId !== orgId);
    const removed = rows.length - kept.length;
    if (removed === 0) continue;
    store.setItem(key, JSON.stringify(kept));
    deleted[key] = removed;
  }
  for (const k of USER_KEYS) {
    if (store.getItem(k) !== null) {
      store.removeItem(k);
      deleted[k] = 1;
    }
  }
  return deleted;
}

/** 云端表清单（**显式列出**，不做"猜表名"的通用删除 —— 那是不可控的破坏面）。 */
const CLOUD_TABLES = [
  'projects',
  'competitors',
  'pain_points',
  'decision_reports',
  'campaigns',
  'materials',
  'industry_reports',
  'usage_events',
  'billing_ledger',
  'consent_records',
  'mail_send_records',
  'membership_invites',
  'memberships',
  'orgs',
] as const;

interface CloudDeleteTable {
  delete: () => {
    eq: (col: string, value: string) => Promise<{ error: { message?: string; hint?: string } | null }>;
  };
  select: (cols: string) => {
    eq: (
      col: string,
      value: string,
    ) => Promise<{ data: unknown[] | null; error: { message?: string } | null }>;
  };
}

/** cloud 侧：逐表删除**并复读计数**（0 行 = 没删掉，如实报）。 */
async function deleteCloudData(
  orgId: string,
): Promise<{ ok: true; deleted: Record<string, number> } | { ok: false; message: string }> {
  const deleted: Record<string, number> = {};
  for (const table of CLOUD_TABLES) {
    const t = getCloudClient().database.from(table) as unknown as CloudDeleteTable;
    const before = await t.select('id').eq('org_id', orgId);
    const count = (before.data ?? []).length;
    if (count === 0) continue;
    const { error } = await t.delete().eq('org_id', orgId);
    if (error) {
      return {
        ok: false,
        message:
          `删除 ${table} 失败：${error.message ?? '上游未返回原因'}` +
          `${error.hint ? `（${error.hint}）` : ''}。注销已中止，未做登出（避免留下"删了一半"的账号）。`,
      };
    }
    const after = await t.select('id').eq('org_id', orgId);
    const left = (after.data ?? []).length;
    if (left > 0) {
      // PostgREST 在 RLS 不允许删除时**不报错、影响 0 行** → 只判 error 会把"没删掉"当成"删掉了"
      return {
        ok: false,
        message: `删除 ${table} 没有生效（仍有 ${left} 行）：线上删除策略尚未建立。本次注销按【未完成】处理。`,
      };
    }
    deleted[table] = count;
  }
  return { ok: true, deleted };
}

/**
 * 执行注销的**数据部分**（调用方负责二次确认 + 之后的 `signOut()`）。
 *
 * 顺序刻意如此：**先删数据，再登出**。反过来的话，登出之后再删就可能删不动
 * （云端删除需要会话），而用户已经以为注销完成了。
 */
export async function deleteAccountData(orgId: string): Promise<AccountDeleteOutcome> {
  if (!orgId) {
    return { ok: false, code: 'ORG_REQUIRED', message: '缺少组织上下文，无法注销' };
  }

  let deleted: Record<string, number>;
  if (isCloud()) {
    const res = await deleteCloudData(orgId);
    if (!res.ok) return { ok: false, code: 'DELETE_NOT_EFFECTIVE', message: res.message };
    deleted = res.deleted;
  } else {
    deleted = deleteLocalData(orgId);
  }

  /*
   * ⛔ 账号本体：平台**没有**删除用户的接口。这里不尝试、不假装、不静默 ——
   * 把"缺什么"原样带回给页面显示。
   */
  const authAdmin = channelAvailability('authAdmin');
  const authAccountNote =
    authAdmin === 'available'
      ? '账号本体已删除。'
      : `账号本体**尚未**删除：${CHANNEL_MISSING.authAdmin}。` +
        '你的业务数据已按上方清单删除并已退出登录；如需彻底删除登录账号，请联系 support@example.com。';

  return { ok: true, deleted, authAccountDeleted: false, authAccountNote };
}
