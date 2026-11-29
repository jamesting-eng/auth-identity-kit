/**
 * 首次注册并登录的 7 天试用权益发放（T02）· `grant_signup_trial()` 前端包装。
 *
 * 真相源：`docs/login-gate-v2-architecture.md` §3.2 / §3.4 / §7 T02 / §8 Q9。
 *
 * ## 三条不能破的语义
 *
 * 1. **无参 RPC**：`auth.uid()` 由服务端自证，前端**不传 UID / orgId / 天数**；
 * 2. `granted: false` 是**幂等命中**（之前发过），不是失败 —— 绝不把它伪装成
 *    `granted: true`，也不因为它是 false 就报错；
 * 3. `DB_FAILED_org_not_found`（建组织上下文未就绪）等上游异常归一只读机器码
 *    `RPC_FAILED`，用户看到已登记的通用提示；**失败不进阻断分支**，页面仍可进工作台。
 *
 * `trial_ends_at` 一律如实回读数据库值；上游没给就回 `null`，绝不推算一个日期冒充到账。
 */
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';

/** 权益发放结果：成功态的 `granted` 只来自 RPC 回读，不来自前端判断。 */
export type GrantTrialResult =
  | { ok: true; granted: boolean; trialEndsAt: string | null }
  | { ok: false; code: 'NOT_CLOUD' | 'RPC_FAILED'; message: string };

/** 已登记的三语 key（简体原文）：不回显上游英文错误。 */
const MSG_FAILURE = '权益到账稍后重试';

/** SDK 的 `Database = unknown` 使 `rpc()` 泛型退化；形状在这一处收窄。 */
interface RpcEnvelope {
  data?: unknown;
  error?: { message?: string; hint?: string } | null;
}

/** 表函数回的是数组，取第一行；单行/空数组都按同一形状处理。 */
function firstRow(data: unknown): Record<string, unknown> | null {
  const row = Array.isArray(data) ? data[0] : data;
  return row !== null && typeof row === 'object' && !Array.isArray(row)
    ? (row as Record<string, unknown>)
    : null;
}

/**
 * 领取 7 天试用权益（按 UID 幂等，重复登录不会重发）。
 *
 * demo 下零联网、零构造 cloud client（本地与 CI 没有注册 Origin）。
 * 任何异常都收敛为带码失败，不向上抛，调用方据此决定是否显示"稍后重试"提示。
 */
export async function grantSignupTrial(): Promise<GrantTrialResult> {
  if (!isCloud()) {
    return { ok: false, code: 'NOT_CLOUD', message: MSG_FAILURE };
  }

  let result: RpcEnvelope;
  try {
    const rpc = getCloudClient().database.rpc as unknown as (
      fn: string,
      args?: Record<string, unknown>,
    ) => Promise<RpcEnvelope>;
    // 无参调用：自证 SID 在 DB 侧，不传任何身份/组织/天数参数。
    result = await rpc('grant_signup_trial');
  } catch {
    return { ok: false, code: 'RPC_FAILED', message: MSG_FAILURE };
  }

  if (result?.error) {
    // 上游错误（含 DB_FAILED_org_not_found / not_authenticated）如实归一只读码，
    // 不把英文 errcode 显示给用户，也不伪造"已发放"。
    return { ok: false, code: 'RPC_FAILED', message: MSG_FAILURE };
  }

  const row = firstRow(result?.data);
  if (!row || typeof row.granted !== 'boolean') {
    return { ok: false, code: 'RPC_FAILED', message: MSG_FAILURE };
  }
  const trialEndsAt = typeof row.trial_ends_at === 'string' ? row.trial_ends_at : null;
  return { ok: true, granted: row.granted, trialEndsAt };
}
