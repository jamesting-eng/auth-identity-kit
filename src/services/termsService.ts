/**
 * 服务条款同意状态（L-TERMS-GATE）· **全仓唯一的条款同意读写口**。
 *
 * ## 为什么不能用"有没有组织"当同意凭据
 *
 * 旧实现把「已有组织」等同于「已同意条款」：新用户验码拿到平台 auth 账号后没点同意
 * 就离开，第二次登录 `isExistingUser=true` → 自动建组织 → 直接进后台，条款闸口被绕过。
 * 反过来，已同意但被移出组织的用户又会被反复当成新用户。
 * ⇒ 同意状态按**用户维度**真落库：`terms_acceptances.user_id = auth.uid()`。
 *
 * ## fail closed 是硬约束
 *
 * - 读失败（网络 / RLS / 没会话）一律 `{ ok: false }`，**绝不**当成"已同意"；
 * - 写后必须检查返回行：PostgREST 在写策略拒绝时**不报错、影响 0 行**，
 *   只看 `error` 会把"一行都没写进去"当成成功（与 `consentService` 同一坑）；
 * - demo 没有真实条款库，走演示门恒"已接受"，不拦本地演示流程。
 */
import { getCloudAuthUser } from '@/lib/auth';
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import { logger } from '@/lib/logger';

/**
 * 条款政策版本的**唯一定义**：写入与校验共用，改版本才会让旧同意失效。
 *
 * 与 `LegalDocPage` 的现行版本文案保持一致；法务文档升版时必须同步改这里。
 */
export const TERMS_POLICY_VERSION = 'v1.0';

/** 启动链 → 登录页的"待过条款闸口"接力标记（值为待处理邮箱）。 */
export const TERMS_PENDING_KEY = 'orbit:terms-pending';

/** 云端查询信封（SDK 查询构造器与 supabase-js 同型）。 */
interface CloudEnvelope {
  data: unknown[] | null;
  error: { message?: string; hint?: string } | null;
}

/** `.eq()` 可链式，整体是 thenable。 */
interface CloudFilter extends Promise<CloudEnvelope> {
  eq: (column: string, value: string) => CloudFilter;
}

/** 本服务用到的最小表接口（不把 SDK 泛型摊到调用方）。 */
interface TermsTable {
  select: (columns: string) => CloudFilter;
  upsert: (
    row: Record<string, unknown>,
    options?: { onConflict?: string },
  ) => { select: (columns?: string) => Promise<CloudEnvelope> };
}

/** 条款行（snake_case，只投影本服务要用的列）。 */
interface TermsAcceptanceRow {
  policy_version?: unknown;
}

export interface HasAcceptedTermsResult {
  /** 查询是否成功。false = 不知道，调用方必须 fail closed。 */
  ok: boolean;
  /** 是否同意了**当前政策版本**；ok=false 时恒为 false。 */
  accepted: boolean;
  code?: string;
}

export interface AcceptTermsResult {
  ok: boolean;
  code?: string;
  message?: string;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 写入接力标记（隐私模式下静默；不写就等于没接过力，不会误放行）。 */
export function setTermsPendingEmail(email: string): void {
  try {
    localStorage.setItem(TERMS_PENDING_KEY, email);
  } catch {
    /* 隐私模式下静默 */
  }
}

/**
 * 读取并**立即清除**接力标记：刷新 / 重开 / 深链回来只弹一次条款闸口，
 * 不会因为标记残留而在用户已进后台后再次弹出。
 */
export function consumeTermsPendingEmail(): string | null {
  try {
    const value = localStorage.getItem(TERMS_PENDING_KEY);
    if (value === null) return null;
    localStorage.removeItem(TERMS_PENDING_KEY);
    // 手机号账号可能没有邮箱投影：空串也要能触发闸口，不能用 truthy 过滤掉。
    return value;
  } catch {
    return null;
  }
}

/**
 * 查当前用户是否已同意当前政策版本。
 *
 * cloud 下按 `getCloudAuthUser().id` 过滤（RLS 也会再限一次 `user_id = auth.uid()`）。
 * **不把"没查到行"当成异常**：那正是"没同意"的正常形态。
 */
export async function hasAcceptedTerms(): Promise<HasAcceptedTermsResult> {
  if (!isCloud()) return { ok: true, accepted: true };

  const userId = getCloudAuthUser()?.id ?? '';
  if (!userId) {
    logger.error('[termsService] 查询条款同意时没有云端会话');
    return { ok: false, accepted: false, code: 'NO_AUTH_USER' };
  }

  try {
    const table = getCloudClient().database.from('terms_acceptances') as unknown as TermsTable;
    const { data, error } = await table.select('policy_version').eq('user_id', userId);
    if (error) {
      logger.error('[termsService] 查询条款同意失败', { message: error.message, hint: error.hint });
      return { ok: false, accepted: false, code: 'TERMS_QUERY_FAILED' };
    }
    if (!Array.isArray(data)) {
      logger.error('[termsService] 查询条款同意返回非数组，按未同意处理');
      return { ok: false, accepted: false, code: 'TERMS_QUERY_BAD_SHAPE' };
    }
    const accepted = data.some(
      (row) => asString((row as TermsAcceptanceRow).policy_version) === TERMS_POLICY_VERSION,
    );
    logger.info('[termsService] 查询条款同意完成', { accepted, userId });
    return { ok: true, accepted };
  } catch (err) {
    logger.error('[termsService] 查询条款同意抛异常', err);
    return { ok: false, accepted: false, code: 'TERMS_QUERY_FAILED' };
  }
}

/**
 * 为当前云端用户写入条款同意（upsert：新版本覆盖旧版本）。
 *
 * ⚠️ **前端不传 `user_id`**：该列由表的 `DEFAULT auth.uid()` 注入，
 * 允许前端自报身份等于让任何人替别人"同意"。
 * ⚠️ `.upsert().select()` 并检查返回行数：写策略拒绝时 PostgREST 不报错、影响 0 行，
 * 只回空数组也必须判失败（同 `consentService.appendConsent` 的坑）。
 */
export async function acceptTermsForCurrentUser(): Promise<AcceptTermsResult> {
  if (!isCloud()) return { ok: true };

  const userId = getCloudAuthUser()?.id ?? '';
  if (!userId) {
    logger.error('[termsService] 写入条款同意时没有云端会话');
    return { ok: false, code: 'NO_AUTH_USER', message: '没有有效的登录会话，请重新登录。' };
  }

  const row: Record<string, unknown> = {
    policy_version: TERMS_POLICY_VERSION,
    accepted_at: new Date().toISOString(),
  };

  try {
    const table = getCloudClient().database.from('terms_acceptances') as unknown as TermsTable;
    const res = await table.upsert(row, { onConflict: 'user_id' }).select('user_id');
    if (res?.error || !res?.data || res.data.length === 0) {
      const reason = res?.error
        ? `${res.error.message ?? '上游未返回原因'}${res.error.hint ? `（${res.error.hint}）` : ''}`
        : '上游未报错但一行也没写进去（写策略未允许时 PostgREST 的行为）';
      logger.error('[termsService] 条款同意未写入', { reason, userId });
      return {
        ok: false,
        code: 'TERMS_WRITE_NOT_EFFECTIVE',
        message: `条款同意未能保存：${reason}`,
      };
    }
    logger.info('[termsService] 条款同意已写入', { userId, policyVersion: TERMS_POLICY_VERSION });
    return { ok: true };
  } catch (err) {
    logger.error('[termsService] 写入条款同意抛异常', err);
    return { ok: false, code: 'TERMS_WRITE_FAILED', message: '条款同意写入时出错，请重试。' };
  }
}
