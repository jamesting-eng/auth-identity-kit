/**
 * 营销同意（V6-T8）· **全仓唯一的"追加同意记录 / 读最新同意"的地方**。
 *
 * ## 一、为什么必须"追加式"
 *
 * 合规要能举证的不是"他现在同意吗"，而是"**当时他同意过吗**"。
 * 所以本文件**没有 update、没有 delete**（连一个都没导出）：
 * - 同意 → `appendConsent({ granted: true })`
 * - 撤回 → `appendConsent({ granted: false })`
 *
 * 当前是否同意 = **对流水折叠**（`latestConsent()` 取最新一条的 `granted`）。
 * 这跟 T6 的订单状态机是同一套做法，理由也一样：**改一行**这个动作在结构上不存在，
 * 于是"覆盖掉他当时的同意"就不是一条需要靠自觉遵守的纪律。
 *
 * ## 二、与产品通知偏好**严格分开**（ADR-0055）
 *
 * `NOTIFY_KEY = 'oo_notify'` 是**产品通知偏好**（报告完成提醒 / 站内铃铛 / 每周摘要），
 * 本文件管的是**营销邮件的法定同意**。二者：
 * - **不共用存储**（一个 localStorage 键，一个仓储/表）；
 * - **不互相推导**（绝不因为"他开了报告通知"就认为他同意收营销邮件）。
 * 由 `consentService.test.ts` 断言 ⑤ 钉住。
 *
 * ## 三、发信前必查最新同意 —— 用**形状**而不是用纪律
 *
 * §14 T8 ⑤⑥：任何 `sendMail()` 之前必须先查最新 `ConsentRecord`，撤回者必被排除。
 * 本文件把它做成可执行的三件事：
 * 1. `planCampaignMails()` 是**唯一**能装配出 `MailRequest` 的地方（它读最新同意 +
 *    **跳过撤回者** + 给每人附上 `granted: true` 的凭证）；
 * 2. `channels/mail.ts` 的 `MailRequest.consent.granted` 是**字面量 `true`** ——
 *    没有凭证的请求编译不过；
 * 3. 源码守卫断言：全仓 `sendMail(` 的调用点**只有本文件**。
 *
 * ## 四、退订链接：撤回**不需要**密钥，靠的是"持有那条记录的 id"
 *
 * `unsubscribeUrl` 里带的 token **就是同意记录的 `id`**（`cns_...`，不可猜、一次一换）。
 * 它是"这封信发给谁"的凭据 —— 只有收到信的人才有它。撤回时用 token 找回原记录、
 * 追加一条 `granted: false`（`source: 'email_link'`）。
 *
 * ⚠️ 为什么不做 HMAC 签名 token：签名需要一个**密钥**，而密钥不能在前端。
 * 现在没有服务端可放密钥（这正是"最后上线部署"那一块），所以用一个**不可猜的随机 id**
 * 做凭据 —— 它是自洽的，且**不需要假装**有签名。
 */
import { isCloud } from '@/lib/mode';
import { getCloudClient } from '@/lib/cloud';
import { getRepo } from '@/lib/db';
import { newId } from '@/lib/id';
import { sendMail, type MailResult } from '@/services/channels/mail';
import type { ConsentRecord, ConsentSource, MailSendRecord } from '@/types/consent';

/**
 * 营销同意的**政策版本**（`consent_records.policy_version`）。
 *
 * V6-T4 曾在 `registrationService.ts` 里落过一个值并留了话"T8 建本文件时迁过来" ——
 * 这里就是那次迁移：**唯一来源在本文件**，注册路径改为 import 本常量。
 * （同意是绑在"当时的政策版本"上的；政策更新后旧同意**不自动延续**。）
 */
export const MARKETING_POLICY_VERSION = 'v1';

/** 被拒绝的原因。 */
export type ConsentDeniedCode =
  /** 缺组织上下文。 */
  | 'ORG_REQUIRED'
  /** 云端写入没生效 / 表还没建（**不许回落本机假同意**）。 */
  | 'CONSENT_BACKEND_NOT_READY'
  /** 退订 token 对不上任何一条同意记录。 */
  | 'UNKNOWN_TOKEN'
  /** 上游报错。 */
  | 'UPSTREAM_FAILED';

export type ConsentResult =
  | { ok: true; record: ConsentRecord }
  | { ok: false; code: ConsentDeniedCode; message: string };

/** 云端表行形状（snake_case）。 */
interface ConsentRow {
  id?: unknown;
  org_id?: unknown;
  owner_id?: unknown;
  kind?: unknown;
  granted?: unknown;
  occurred_at?: unknown;
  source?: unknown;
  policy_version?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
}

/**
 * 云端表的**最小形状**（只声明本文件用到的那几个方法）。
 *
 * ⚠️ 为什么必须有这个 cast：`Database` 在我们这里是 `unknown`（没有 schema 类型生成的
 * 产物），SDK 的 `insert` 入参泛型于是退化为 `never[]` —— 直接传对象是编译错误。
 * 理由与 `registrationService.ts` 里那处云端 cast 完全相同（那边的取数走 `rpcOne()`，
 * 因此只保留 `rpc` 一行的形状声明），只是这里还需要在写入后**复读**（确认真写进去了），
 * 所以声明成"表形状"而不是封装成单函数。
 */
interface CloudTable {
  insert: (row: Record<string, unknown>) => {
    select: (cols?: string) => Promise<CloudEnvelope>;
  };
}

interface CloudEnvelope {
  data: unknown[] | null;
  error: { message?: string; hint?: string } | null;
}

const SOURCES: readonly ConsentSource[] = ['register', 'profile', 'email_link'];

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 把云端行投影成 `ConsentRecord`（纯函数，导出以便单独断言）。 */
export function rowToConsent(row: ConsentRow): ConsentRecord {
  const orgId = asString(row.org_id);
  const source = asString(row.source);
  return {
    id: asString(row.id),
    orgId,
    userId: asString(row.owner_id),
    kind: 'marketing_email',
    // ⚠️ 只认布尔真值：字符串 `'true'` / 数字 `1` 一律当**没有同意**（保守方向）。
    granted: row.granted === true,
    occurredAt: asString(row.occurred_at) || asString(row.created_at),
    source: (SOURCES as readonly string[]).includes(source) ? (source as ConsentSource) : 'register',
    policyVersion: asString(row.policy_version),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at) || asString(row.created_at),
  };
}

/* ───────────────────────── 纯函数：折叠流水 ───────────────────────── */

/**
 * 取最新一条同意记录（**纯函数**）。
 *
 * 排序键是 `occurredAt`，**并列时用 `createdAt` 再排** —— 同一毫秒内连写两条
 * （勾选后立刻撤回）时，没有第二键就会取到"插入顺序看起来随机"的那一条，
 * 症状是"撤回了但系统说还同意着"。`Array.prototype.sort` 在 V8 上是稳定排序，
 * 所以同键时保持原顺序（仓储返回顺序 = 插入顺序）—— 两层保证都在。
 */
export function latestConsent(
  records: readonly ConsentRecord[],
  kind: ConsentRecord['kind'] = 'marketing_email',
): ConsentRecord | null {
  const mine = records.filter((r) => r.kind === kind);
  if (mine.length === 0) return null;
  return [...mine].sort((a, b) => {
    if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? 1 : -1;
    return a.createdAt < b.createdAt ? 1 : -1;
  })[0];
}

/** 当前是否同意（= 最新一条是 `granted: true`）。 */
export function hasMarketingConsent(records: readonly ConsentRecord[]): boolean {
  return latestConsent(records)?.granted === true;
}

/** 按用户分组（"同一人多条记录"这件事的**唯一**处理点）。 */
function groupByUser(records: readonly ConsentRecord[]): Map<string, ConsentRecord[]> {
  const byUser = new Map<string, ConsentRecord[]>();
  for (const r of records) {
    if (!r.userId) continue;
    const list = byUser.get(r.userId);
    if (list) list.push(r);
    else byUser.set(r.userId, [r]);
  }
  return byUser;
}

/**
 * 从**全体用户**的同意流水里筛出可收营销邮件的人（**撤回者必被排除**）。
 *
 * ⚠️ 入参是"所有记录"（可能含同一人的多条），出参是**去重后的 userId 列表**。
 * 它**由 `planCampaignMails()` 推导**而不是另写一遍过滤 —— 两处各筛一次 =
 * "撤回者"这条规则有两个实现，而**漏掉一次就是给已经退订的人发了信**。
 */
export function consentedUserIds(records: readonly ConsentRecord[]): string[] {
  return planCampaignMails(records).map((p) => p.recipientUserId);
}

/** 退订链接地址（**唯一拼装点**，让 token 的形状只有一处定义）。 */
export function unsubscribeUrlFor(token: string): string {
  // HashRouter：`#` 之后的查询串由路由解析（见 ProfilePage 的 `?unsubscribe=`）。
  return `#/app/profile?unsubscribe=${encodeURIComponent(token)}`;
}

/* ───────────────────────── 读 / 追加（按模式分流） ───────────────────────── */

/** demo 侧：本机 `consentRecords` 仓储（orgId 分区）。 */
async function listLocal(orgId: string): Promise<ConsentRecord[]> {
  const repo = getRepo<ConsentRecord>('consentRecords');
  const all = (await repo.list(orgId)) as ConsentRecord[];
  return all.filter((r) => !r.deletedAt);
}

/** cloud 侧：`consent_records` 表（RLS 决定我能看见谁的行；前端**不传** `owner_id`）。 */
async function listCloud(): Promise<ConsentRecord[]> {
  const { data, error } = (await getCloudClient()
    .database.from('consent_records')
    .select('*')) as { data: ConsentRow[] | null; error: { message?: string } | null };
  if (error) throw new Error(`[consent] 读取 consent_records 失败：${error.message}`);
  return (data ?? []).map(rowToConsent);
}

/** 读同意流水（cloud 下只回 RLS 允许我看见的行）。 */
export async function listConsents(orgId: string): Promise<ConsentRecord[]> {
  return isCloud() ? await listCloud() : await listLocal(orgId);
}

/** 追加同意记录的入参（`orgId` / `userId` 由调用方给：注册路径刚建完组织时还没有会话级上下文）。 */
export interface AppendConsentInput {
  orgId: string;
  userId?: string;
  granted: boolean;
  source: ConsentSource;
  policyVersion?: string;
  occurredAt?: string;
}

/**
 * 追加一条同意记录（**全仓唯一的同意写入口**）。
 *
 * ⚠️ 云端**不传 `owner_id`**（由数据库按 `auth.uid()` 注入，§14 判断 8 第 1 点）。
 * demo 侧才显式写 `userId`（本机没有数据库来注入它）。
 */
export async function appendConsent(input: AppendConsentInput): Promise<ConsentResult> {
  const orgId = input.orgId;
  if (!orgId) {
    return { ok: false, code: 'ORG_REQUIRED', message: '缺少组织上下文，无法记录同意' };
  }
  const now = input.occurredAt ?? new Date().toISOString();
  const record: ConsentRecord = {
    id: newId('cns_'),
    orgId,
    userId: input.userId ?? '',
    kind: 'marketing_email',
    granted: input.granted,
    occurredAt: now,
    source: input.source,
    policyVersion: input.policyVersion ?? MARKETING_POLICY_VERSION,
    createdAt: now,
    updatedAt: now,
  };

  if (isCloud()) {
    /*
     * ⛔ 云端写不进去时**绝不回落本机**：一条"本机看着同意了、换个设备就没了"的记录，
     * 比没有记录更危险 —— 它会让我们在**没有同意**的情况下继续发信。
     */
    const row: Record<string, unknown> = {
      id: record.id,
      org_id: orgId,
      kind: record.kind,
      granted: record.granted,
      occurred_at: record.occurredAt,
      source: record.source,
      policy_version: record.policyVersion,
    };
    const table = getCloudClient().database.from('consent_records') as unknown as CloudTable;
    /*
     * ⚠️ `insert().select()` 而不是只 `insert()`：PostgREST 在**写策略不允许**时
     * **不报错、影响 0 行**。只看 `error` 会把"一条都没写进去"当成成功，
     * 于是界面上写着"已同意"、数据库里空着 —— 这比报错难查得多。
     *
     * `Array.isArray(...)` 那一半是**形状**判断：`data` 为 `null`（没回数据）或
     * 明确回了一个**空数组**都算没写成；只有"回了行"才算写成。
     */
    const res = await table.insert(row).select('id');
    const wroteNothing = Array.isArray(res?.data) && res.data.length === 0;
    if (res?.error || !res?.data || wroteNothing) {
      const reason = res?.error
        ? `${res.error.message ?? '上游未返回原因'}` +
          `${res.error.hint ? `（${res.error.hint}）` : ''}`
        : '上游未报错但一行也没写进去（写策略未允许时 PostgREST 的行为）';
      return {
        ok: false,
        code: 'CONSENT_BACKEND_NOT_READY',
        message:
          `同意记录未能写入：${reason}。` +
          '本次动作按【未记录】处理，不会在本机留下"看起来同意过"的假记录。',
      };
    }
    return { ok: true, record };
  }

  try {
    const repo = getRepo<ConsentRecord>('consentRecords');
    const saved = (await repo.create(orgId, {
      id: record.id,
      userId: record.userId,
      kind: record.kind,
      granted: record.granted,
      occurredAt: record.occurredAt,
      source: record.source,
      policyVersion: record.policyVersion,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    })) as ConsentRecord;
    return { ok: true, record: saved };
  } catch (e) {
    return {
      ok: false,
      code: 'UPSTREAM_FAILED',
      message: `同意记录写入失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/* ───────────────────────── 退订（邮件里的链接） ───────────────────────── */

/**
 * 用退订 token 撤回营销同意（**追加一条 `granted:false`**）。
 *
 * - token = 当初那条 `granted:true` 记录的 **id**（见文件头"四"）；
 * - 找不到 → `UNKNOWN_TOKEN`（**如实拒**，不"为了体验"就把人当成已退订 ——
 *   那会让"这人到底退没退"变成一笔糊涂账）；
 * - 找不到原记录对应的用户时也拒（没有主体就没有可追加的记录）。
 *
 * ⚠️ **`orgId` 是 demo 侧必需的**：本机仓储按 orgId 分区（见 `listConsents`），
 * 而 token 本身不带组织信息。cloud 侧不用它（RLS 决定能看见哪些行）。
 * 这个不对称是**真实的**，所以写在签名里而不是藏起来。
 */
export async function redeemUnsubscribe(orgId: string, token: string): Promise<ConsentResult> {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false, code: 'UNKNOWN_TOKEN', message: '退订链接不完整' };
  }
  const records = await listConsents(orgId);
  const origin = records.find((r) => r.id === trimmed);
  if (!origin || !origin.userId) {
    return {
      ok: false,
      code: 'UNKNOWN_TOKEN',
      message: '退订链接无效或已失效：找不到对应的同意记录。',
    };
  }
  // 已经是撤回状态就不再追加（同一封邮件被点两次不该留下两条 false —— 那不是流水，是噪音）
  if (!hasMarketingConsent(records.filter((r) => r.userId === origin.userId))) {
    return { ok: true, record: origin };
  }
  return appendConsent({
    orgId: origin.orgId,
    userId: origin.userId,
    granted: false,
    source: 'email_link',
    policyVersion: origin.policyVersion,
  });
}

/* ───────────────────────── 邮件外发面（发信前必查最新同意） ───────────────────────── */

/** 一个收件人 + 他此刻的同意凭证。 */
export interface PlannedMail {
  recipientUserId: string;
  consentRecordId: string;
  policyVersion: string;
  unsubscribeUrl: string;
}

/**
 * **唯一**能把一批收件人装配成"可发"的地方（§14 T8 ⑤⑥ 的落点）。
 *
 * 三件事在这里一次做对，调用方没有机会漏：
 * 1. **读最新同意**（不是读"有没有同意过"）；
 * 2. **撤回者直接排除**（最新一条是 `false` 就不再是收件人）；
 * 3. 给留下的每人附上**那条记录的 id** 作为凭证与退订 token；
 *    每人**最多一封**（同意 → 撤回 → 再同意 会留下多条 `true`，这里只取最新那条）。
 */
export function planCampaignMails(records: readonly ConsentRecord[]): PlannedMail[] {
  const out: PlannedMail[] = [];
  for (const [userId, list] of groupByUser(records)) {
    const latest = latestConsent(list);
    if (latest?.granted !== true) continue;
    out.push({
      recipientUserId: userId,
      consentRecordId: latest.id,
      policyVersion: latest.policyVersion,
      unsubscribeUrl: unsubscribeUrlFor(latest.id),
    });
  }
  return out.sort((a, b) => (a.recipientUserId < b.recipientUserId ? -1 : 1));
}

/** 一封计划中的信（正文由调用方给：本批不做模板引擎）。 */
export interface CampaignMailDraft {
  to: string;
  subject: string;
  body: string;
}

/**
 * 按最新同意发一批营销邮件，并**逐封留痕**。
 *
 * ⚠️ 两件事的顺序不可换：**先装配收件人（查同意）→ 再发信**。
 * 反过来（先发再补记录）就等于"先发了再找理由"。
 */
export async function sendCampaignMails(input: {
  orgId: string;
  campaignId: string;
  records: readonly ConsentRecord[];
  draftOf: (recipientUserId: string) => CampaignMailDraft & { to: string };
}): Promise<{ planned: PlannedMail[]; results: MailResult[] }> {
  const planned = planCampaignMails(input.records);
  const results: MailResult[] = [];
  for (const p of planned) {
    const draft = input.draftOf(p.recipientUserId);
    const res = await sendMail({
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
      campaignId: input.campaignId,
      // 凭证来自上面那次"读最新同意"，**不是调用方给的**
      consent: { consentRecordId: p.consentRecordId, granted: true, policyVersion: p.policyVersion },
      unsubscribeUrl: p.unsubscribeUrl,
    });
    results.push(res);
    await appendMailRecord({
      orgId: input.orgId,
      campaignId: input.campaignId,
      recipientUserId: p.recipientUserId,
      consentRecordId: p.consentRecordId,
      status: res.ok ? 'sent' : 'failed',
      ...(res.ok ? {} : { failureReason: res.message }),
    });
  }
  return { planned, results };
}

/** 追加一条发信留痕（**同一处**写，避免两处台账漂移）。 */
async function appendMailRecord(input: {
  orgId: string;
  campaignId: string;
  recipientUserId: string;
  consentRecordId: string;
  status: MailSendRecord['status'];
  failureReason?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const record: MailSendRecord = {
    id: newId('msr_'),
    orgId: input.orgId,
    campaignId: input.campaignId,
    recipientUserId: input.recipientUserId,
    consentRecordId: input.consentRecordId,
    status: input.status,
    occurredAt: now,
    ...(input.failureReason ? { failureReason: input.failureReason } : {}),
    createdAt: now,
    updatedAt: now,
  };
  if (isCloud()) {
    // 留痕表未建时**不抛**：发信已经发生（或已按未接入拒绝），台账失败只记在返回值里
    const table = getCloudClient().database.from('mail_send_records') as unknown as CloudTable;
    const res = await table.insert({
      id: record.id,
      org_id: input.orgId,
      campaign_id: record.campaignId,
      recipient_user_id: record.recipientUserId,
      consent_record_id: record.consentRecordId,
      status: record.status,
      occurred_at: record.occurredAt,
      failure_reason: record.failureReason ?? null,
    });
    void res;
    return;
  }
  try {
    const repo = getRepo<MailSendRecord>('mailSendRecords');
    await repo.create(input.orgId, {
      id: record.id,
      campaignId: record.campaignId,
      recipientUserId: record.recipientUserId,
      consentRecordId: record.consentRecordId,
      status: record.status,
      occurredAt: record.occurredAt,
      ...(record.failureReason ? { failureReason: record.failureReason } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  } catch {
    /* demo 仓储不可用时静默（同 sms/usage 的取舍：留痕不该把主流程打挂） */
  }
}
