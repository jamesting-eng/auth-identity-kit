/**
 * Requires WorkBuddy managed cloud platform; deployed on EdgeOne. Other providers untested.
 * 注册编排（V6-T4）· **创始人需求③「软件真的能注册、注册数据真的进后台」的落点**。
 *
 * ## 这个文件要交付的一句话
 *
 * 注册一次 → 数据库里**真的**多一条 `orgs` 行 + 一条 `memberships` 行
 * （同意勾选另加一条 `consent_records`），且这些记录里**没有一条演示数据**。
 *
 * ## 编排的三步（顺序不能换，每一步都有理由）
 *
 * ```
 * ① 验码（verifyOtp）        —— 没有会话，后面两步都会被 RLS 拒绝（anon 身份）
 *                               ⚠️ 手机号通道若**已有会话**（面板刚验过）就跳过：验证码一次性
 * ② 建租户（**一次 rpc**）    —— `register_org_with_owner()`：在**一个事务**里
 *                              建 `orgs` 行 + 建它的第一条 `memberships` 行（owner）
 * ③ （可选）追加 consent_records —— 用户勾了营销同意才有这一步
 * ```
 *
 * ②③ 收在 `createTenantAndConsent()` 一处 —— 两条通道共用，不各写一份。
 *
 * ⚠️ **② 为什么是"一次 rpc"，而不是两次前端 insert（V6-T9 的收口）**：
 *
 * 客户端直插 `memberships` 的**唯一安全写法**必须**同时**限住 `org_id`
 * （只准把自己加进"自己刚建的组织"）—— **写漏一半**就是"A 把自己加进 B 的组织"，
 * 而症状是**什么都没发生**（A 自己看得见、B 也看不出异常）。这类**静默越权**
 * 正是隔离验收要防的东西，所以 `db/v6-rls.sql` 对 `memberships` **不定义 INSERT policy**
 * （Postgres 的 RLS 是"未定义即拒绝"），建租户改由 `register_org_with_owner()` 这个
 * `security definer` 函数承担：它自证调用者（必须是**已认证会话**）、固定 `search_path`、
 * 只写最小列、不接任何可拼的 SQL 字符串。
 *
 * 顺带修掉一个既有痛点：此前"先建 org、再建 membership"是两次独立调用，第二步失败会留下
 * **半成品**（组织已建，但用户**看不到**它）。一个函数 = 一个事务 = 要么都在、要么都不在。
 *
 * （V6-T4 当时是两步 `insertOne`；本次收口发生在 V6-T9。`db/verify-t9.mjs` 的 **D 段**
 *  守卫"代码里调用的 rpc 名 ↔ `db/v6-rls.sql` 里的函数定义"不再漂移。）
 *
 * ## 三条刻意的"不做"
 *
 * 1. **不导入演示数据**（§14 判断 3 第 3 点）：注册出来的组织里**项目数为 0**。
 *    把演示种子搬进真实账号 = "让假数据看起来像真数据"。
 * 2. **不构造 `owner_id`**（§14 判断 8 第 1 点）：平台明令前端不得手传，
 *    由列默认值 `DEFAULT auth.uid()` 注入。本文件的 rpc 入参里**没有**这个键。
 * 3. **不写 `user_id` 到 payload 之外的任何地方**：身份只来自会话。
 *
 * ## 零迁移（本批的硬约束）
 *
 * demo 数据在 `orbit:tenant` / `orbitcb:` 两个命名空间，云端数据在 PostgREST 表里，
 * **两套命名空间不做双向同步**；`lib/persist.ts` 的 `SCHEMA_VERSION` 本批不碰。
 */
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';
import { getCloudAuthUser } from '@/lib/auth';
import { listMyMemberships, listMyOrgs } from '@/lib/session';
import { logger } from '@/lib/logger';
import { resolveOrgId, useTenantStore } from '@/stores/tenantStore';
import { verifyOtp } from '@/services/otpService';
import { appendConsent } from '@/services/consentService';

/**
 * 注册入参（V6-T4c 起是**判别联合**：两条通道的字段不同，写错编译不过）。
 *
 * ⚠️ **与 §14 T4 ③ 的差异（如实记录）**：
 *
 * | 字段 | §14 是否列出 | 说明 |
 * |---|---|---|
 * | `verificationId` | ❌ 未列 | `verifyOtp` 的必需参数（SDK 契约），不带上就断链 |
 * | `isExistingUser` | ❌ 未列 | 上游在发码时已判定，**不能猜**；注册路径必须能区分"已有账号" |
 * | `channel` / `acceptTerms` | ✅ T4 升级后新增 | 手机号通道 + 服务条款（必需） |
 * | `countryCode` / `phone` | ✅ T4 升级后新增 | 手机号通道的入参 |
 *
 * ## 两条通道现在**都能落生产库**（L197 / L201）
 *
 * | 通道 | 模式 | 结果 |
 * |---|---|---|
 * | 邮箱 | `cloud` | 真验码 → 真写库（`provenance: 'real'`） |
 * | 邮箱 | `demo` | `DEMO_MODE`（失败，本地没有后端） |
 * | 手机号 | `cloud` | 真验码 → 真写库（`provenance: 'real'`，L201 起） |
 * | 手机号 | `demo` | 建在**本地演示库**（`provenance: 'simulated'`） |
 *
 * ⚠️ **验证码是一次性的**：手机号面板（`PhoneOtpPanel`）在 cloud 下通常已经验过一次并建好了会话，
 * 所以本文件**在会话确属该手机号账号时**不再验第二次（再验必然 `CODE_EXPIRED`）；
 * 会话不属于（没有 / 是邮箱账号）时仍要求带凭据验码 —— 绝不拿别人的会话建组织。
 */
export type RegisterInput = {
  orgName: string;
  displayName: string;
  /** 服务条款勾选（**必需**）。未勾选直接拒绝，不给"继续即视为同意"的口子。 */
  acceptTerms: boolean;
  /**
   * 营销邮件同意。**默认必须是 false**（明示同意，§14 判断 7 硬要求 1）。
   *
   * ⚠️ 它**不是 `orgs` 的字段**，落到的是 `consent_records`（追加式，T8 的中心）。
   * `false` 时**不写任何记录** —— "没勾"不等于"明确拒绝"，
   * 只有"撤回"才追加 `granted: false`（把两者混起来会让可举证性失效）。
   */
  acceptMarketing: boolean;
} & (
  | {
      channel: 'email';
      email: string;
      /** 发码时拿到的凭据（见上表）。 */
      verificationId: string;
      /** 上游判定：true = 这个邮箱已注册过。 */
      isExistingUser: boolean;
      /** 用户填的验证码。 */
      otpToken: string;
    }
  | {
      channel: 'phone';
      countryCode: string;
      phone: string;
      /** 与邮箱同形的三个凭据（cloud 下补验码要用；demo 下忽略）。 */
      verificationId: string;
      /** 上游判定：true = 这个号已注册过。 */
      isExistingUser: boolean;
      /** 用户填的验证码（一次性）。 */
      otpToken: string;
    }
);

/** 注册失败码。 */
export type RegisterErrorCode =
  /** 演示模式：**邮箱通道**不做假注册（平台明令禁止 mock 身份）。 */
  | 'DEMO_MODE'
  /** 未勾选服务条款（**必需项**，不是"建议勾选"）。 */
  | 'TERMS_REQUIRED'
  /** 该邮箱 / 手机号已有账号 —— 引导去登录，而不是再建一个组织。 */
  | 'ALREADY_REGISTERED'
  /** 验码失败（码错 / 过期 / 凭据缺失）。 */
  | 'OTP_FAILED'
  /**
   * 当前会话与刚验过的邮箱不是同一个身份（登录页新用户并网路径）。
   *
   * 防止拿上一个账号的会话建租户 —— 症状是"组织建到了别人名下"，
   * 用户自己看不见，属于最危险的一类静默错。
   */
  | 'SESSION_MISMATCH'
  /**
   * 建租户失败（`register_org_with_owner` 报错 / 未返回标识；含 RLS 拒绝 ——
   * `hint` 会由上游给出修复 SQL）。
   *
   * ⚠️ 这里**没有** `MEMBERSHIP_CREATE_FAILED`：V6-T9 把"建 org + 建第一条 membership"
   * 收进了同一个服务端函数（一个事务），"组织建了但成员没建成"这个中间状态
   * **已经不可能出现** —— 于是它不再需要一个错误码。码留着不用 = 让读代码的人
   * 以为还有那条路，那比没有更糟。
   */
  | 'ORG_CREATE_FAILED'
  /** 同意记录写入失败（**不阻断注册**：注册已完成，同意是附加动作）。 */
  | 'CONSENT_FAILED';

export type RegisterResult =
  | {
      ok: true;
      orgId: string;
      membershipId: string;
      consentRecorded: boolean;
      /** 本次注册的真相：`simulated` = 组织建在**本地演示库**（UI 必须标注）。 */
      provenance: 'real' | 'simulated';
    }
  | { ok: false; code: RegisterErrorCode; message: string };

/**
 * 营销同意的**政策版本**（`consent_records.policy_version`）—— 定义已迁到
 * `services/consentService.ts`（V6-T8）。
 *
 * 迁移理由（V6-T4 当时就写在原处）：`policy_version` 是 **consent 的字段**，
 * 不是注册的字段。这里**不再重复导出**（重复导出 = 两份值可能漂），
 * 注册路径改为直接调 `consentService.appendConsent()` —— 同意的写入口也就此收敛成一处。
 */

/** 云端返回信封（无类型生成的表，故显式声明形状而不是靠 any 满天飞）。 */
type Row = Record<string, unknown>;
interface DbEnvelope<T> {
  data: T | null;
  error: { message?: string; hint?: string } | null;
}

/**
 * 调一个**服务端安全函数**（`rpc`），返回信封。
 *
 * ⚠️ 为什么要有这个 helper：SDK 的 `Database = unknown`，`rpc` 的返回泛型同样退化，
 * 把这一处 cast 收在一个函数里，业务代码就干净了，且 **cast 的理由局部可见**
 * （换成 `as any` 散落在多处才是隐患）。返回形状由 {@link DbEnvelope} 守卫：
 * `data` 为 null 或 `error` 非空都视为失败。
 *
 * 用它的**唯一**调用点是建租户（见 `register_org_with_owner()` 的定义在
 * `db/v6-rls.sql`）：那一步必须"在一个事务里原子完成"，前端直插做不到这点 ——
 * 而且客户端对 `memberships` **没有** INSERT 权限（RLS 未定义即拒绝）。
 */
async function rpcOne(fn: string, args: Record<string, unknown>): Promise<DbEnvelope<Row>> {
  const rpc = getCloudClient().database.rpc as unknown as (
    name: string,
    a?: Record<string, unknown>,
  ) => Promise<DbEnvelope<Row[]>>;
  const res = await rpc(fn, args);
  // SDK 的 rpc 回的是数组（表函数）；取第一行作为结果行。
  // ⚠️ 空数组要当成失败：那是"函数跑了但没返回标识"，
  //    继续往下走会拿到空 orgId，把问题推到更远的地方才炸。
  const row = Array.isArray(res?.data) ? res.data[0] : undefined;
  if (res?.error || !row) return { data: null, error: res?.error ?? { message: '上游未返回结果行' } };
  return { data: row, error: null };
}

/** 把上游错误拼成一句**用户可读**的话；`hint` 一并带上（权限类错误的修复 SQL 就在里面）。 */
function upstreamMessage(prefix: string, error: { message?: string; hint?: string } | null): string {
  const msg = error?.message ?? '上游未返回原因';
  return error?.hint ? `${prefix}：${msg}（${error.hint}）` : `${prefix}：${msg}`;
}

/**
 * 执行注册编排。**唯一入口** —— 页面不得自己拼这几步（顺序与"不传 owner_id"都在这里守着）。
 *
 * 返回 `{ orgId, membershipId, consentRecorded }`；失败一律返回**带码的失败结果**
 * 而不是抛异常（页面只需要展示 `message`）。
 */
export async function register(input: RegisterInput): Promise<RegisterResult> {
  // 服务条款是**必需项**，与通道无关：没勾就是没同意，不给"继续即视为同意"的口子。
  if (!input.acceptTerms) {
    return {
      ok: false,
      code: 'TERMS_REQUIRED',
      message: '请先阅读并同意服务条款与隐私政策。',
    };
  }

  /* ── 手机号通道 ── */
  if (input.channel === 'phone') {
    // demo：落点是本地演示库（流程一步不少，只是不碰生产数据）。
    if (!isCloud()) return registerDemoPhone(input);

    /* cloud：手机号已是真通道（L197）。已注册的号不许再建组织 —— 否则会出现
     * "同一个人两个自己的组织"，而他无法判断哪个是脏数据。 */
    if (input.isExistingUser) {
      return {
        ok: false,
        code: 'ALREADY_REGISTERED',
        message: '该手机号已经注册过，请直接登录；如需新组织，可在登录后新建。',
      };
    }

    /* ① 会话归属判定（L201 补）——
     * `AuthUser` 只有 `{id, email}`、**没有 phone**，所以"这个会话是不是这个手机号"无法直接核对。
     * 能核对的两件事，正好覆盖最危险的那条路：
     *   · 没有会话 → 必须自己验码（凭据缺失就明确拒绝，**不拿空凭据去试**）；
     *   · 会话是**邮箱账号**（手机号账号的 email 投影是空串）⇒ 它不可能是本次手机号验证的产物，
     *     **绝不许拿它建组织**（否则组织会建到上一个账号名下）；此路要求带凭据重新验码，
     *     验过之后会话才会换成手机号账号；
     *   · 会话是手机号账号（email 为空）⇒ 面板刚建好的那个，跳过重验（验证码是一次性的）。
     *
     * ⚠️ 残余风险（如实记账，不糊）：若浏览器里残留的**恰好也是另一个手机号账号**，
     *    上面第三条无法区分 —— 现有 SDK 拿不到会话的 phone，这一格**结构上判不了**。
     */
    const sessionUser = getCloudAuthUser();
    const sessionIsPhoneAccount = sessionUser !== null && sessionUser.email.trim() === '';
    if (!sessionIsPhoneAccount) {
      if (!input.verificationId || !input.otpToken) {
        return {
          ok: false,
          code: 'OTP_FAILED',
          message: '请先完成手机号验证后再创建组织（当前登录身份与本次手机号不一致）。',
        };
      }
      const verified = await verifyOtp({
        kind: 'phone',
        countryCode: input.countryCode,
        phone: input.phone,
        token: input.otpToken,
        isExistingUser: input.isExistingUser,
        verificationId: input.verificationId,
      });
      if (!verified.ok) {
        return { ok: false, code: 'OTP_FAILED', message: verified.message };
      }
    }

    /* ②③ 与邮箱通道**同一段**：建租户 +（可选）写同意。
     * 手机号账号没有邮箱 —— `p_email` 走函数默认值（`db/v6-rls.sql` 是 `default null`）；
     * 但**手机号本身要落我方库** —— `p_phone` 原样传给 `memberships.phone`。 */
    return createTenantAndConsent(input, null, input.phone);
  }

  /* ── 邮箱通道 ── */
  if (!isCloud()) {
    return {
      ok: false,
      code: 'DEMO_MODE',
      message:
        '演示模式不支持邮箱真实注册：本地没有任何后端可写（平台明令禁止用 mock 身份让数据看起来能用）。' +
        '可在演示模式用手机号通道演练完整流程，或在已发布的正式站点注册。',
    };
  }

  // 已有账号 → 不再往下走。若继续，会给同一个邮箱**再建一个组织**，
  // 用户下次登录时看到两个"自己的组织"，且无法判断哪个是脏数据。
  if (input.isExistingUser) {
    return {
      ok: false,
      code: 'ALREADY_REGISTERED',
      message: '该邮箱已经注册过，请直接登录；如需新组织，可在登录后新建。',
    };
  }

  /* ① 验码：拿会话。没有它，②③ 会以 anon 身份发出并被 RLS 拒绝。 */
  const verified = await verifyOtp({
    kind: 'email',
    email: input.email,
    token: input.otpToken,
    isExistingUser: input.isExistingUser,
    verificationId: input.verificationId,
  });
  if (!verified.ok) {
    return { ok: false, code: 'OTP_FAILED', message: verified.message };
  }

  /* ②③ 与手机号通道**同一段**（建租户 + 可选写同意），只在"身份标识"上不同。
   * 邮箱通道没有手机号 ⇒ `p_phone` 走函数默认值 null。 */
  return createTenantAndConsent(input, input.email);
}

/**
 * 登录页并网路径：**邮箱已验过、会话已建立**的新用户自动开租户。
 *
 * 为什么不直接复用 `register()`：`register()` 的第 ① 步会再调一次 `verifyOtp`，而验证码是
 * 一次性的 —— 登录页已经用它换过会话，再验必然失败。这里把"验码"留在登录页，
 * 只把②③交给同一个 {@link createTenantAndConsent}：**没有第二套 RPC 调用**。
 *
 * 两道闸门仍然照旧，一行没放宽：
 * 1. `acceptTerms` 为 false 直接 `TERMS_REQUIRED` —— 登录页必须让用户先勾服务条款；
 * 2. 会话邮箱必须与刚验证的邮箱一致，否则 `SESSION_MISMATCH` —— 绝不拿上一个账号的
 *    会话给别人建组织（那是看不见的静默串号）。
 *
 * `acceptMarketing` 在登录页恒为 false：没有营销同意的勾选就不写同意记录。
 */
export async function createTenantForVerifiedEmail(input: {
  email: string;
  /** 手机号账号的登录联系方式，透传到 `memberships.phone`；邮箱通道不传。 */
  phone?: string;
  orgName: string;
  displayName: string;
  acceptTerms: boolean;
  acceptMarketing: boolean;
}): Promise<RegisterResult> {
  if (!input.acceptTerms) {
    return {
      ok: false,
      code: 'TERMS_REQUIRED',
      message: '请先阅读并同意服务条款与隐私政策。',
    };
  }
  if (!isCloud()) {
    return {
      ok: false,
      code: 'DEMO_MODE',
      message:
        '演示模式不创建真实组织：本地没有可写入的后端（平台禁止用模拟身份让数据看起来能用）。',
    };
  }

  const sessionUser = getCloudAuthUser();
  const email = input.email.trim();
  if (!sessionUser || sessionUser.email.trim().toLowerCase() !== email.toLowerCase()) {
    return {
      ok: false,
      code: 'SESSION_MISMATCH',
      message: '当前会话与刚验证的邮箱不一致，请重新验证后再创建空间。',
    };
  }

  return createTenantAndConsent(input, email, input.phone ?? null);
}

/**
 * 建租户 + （可选）写同意 —— **两条通道共用的那一段**。
 *
 * 为什么抽出来而不是各写一遍：这段里有三件"改错了不会报错、只会静默出错"的事
 * （不传 `owner_id`、不传主键 id、同意写失败不阻断注册）。复制一份 = 三处各有一份
 * 可以漂的实现，而漂了以后症状都是"看起来注册成功了"。
 *
 * @param email 邮箱通道传邮箱；**手机号通道传 `null`**（该 RPC 的 `p_email` 默认就是 null，
 *   传 null 等于交给数据库默认值，不写空串冒充"有邮箱"）。
 * @param phone 手机号通道传验过的号码 → `memberships.phone`（我方存的登录联系方式）；
 *   邮箱通道不传，默认 null。
 */
async function createTenantAndConsent(
  input: { orgName: string; displayName: string; acceptMarketing: boolean },
  email: string | null,
  phone: string | null = null,
): Promise<RegisterResult> {
  /* ② 建租户：**一次 rpc、一个事务** —— 建 `orgs` 行 + 建它的第一条 `memberships`（owner）。
   *
   * ⚠️ 刻意**没有** `owner_id`（§14 判断 8 第 1 点）：两张表的锚点列都由
   *    `DEFAULT auth.uid()` 注入，函数不接这个参数、前端一个字节都不传。
   * ⚠️ 也刻意**不传 id**：主键由函数内部生成 —— 前端因此少掉一处"能指定别人 id"的口子。
   * ⚠️ 为什么不是两次前端 insert：见文件头"② 为什么是一次 rpc"。 */
  const created = await rpcOne('register_org_with_owner', {
    p_org_name: input.orgName,
    p_display_name: input.displayName,
    ...(email ? { p_email: email } : {}),
    // 四参函数（p_phone 有 default null）：null 表示"这条注册没有手机号"，不写空串冒充。
    p_phone: phone,
  });
  if (created.error || !created.data) {
    return {
      ok: false,
      code: 'ORG_CREATE_FAILED',
      message: upstreamMessage('建租户失败', created.error),
    };
  }
  const createdOrgId = typeof created.data.org_id === 'string' ? created.data.org_id : '';
  const membershipId =
    typeof created.data.membership_id === 'string' ? created.data.membership_id : '';
  if (!createdOrgId || !membershipId) {
    // 形状守卫：函数"成功"但没回标识。继续往下会拿空 orgId 去写同意记录 ——
    // 那会把"注册漏了租户"这个真问题，掩盖成"同意没记上"这种小毛病。
    return {
      ok: false,
      code: 'ORG_CREATE_FAILED',
      message: '建租户失败：上游未返回组织 / 成员标识（服务端函数返回形状不符）。',
    };
  }

  /* ④ 同意：只有勾了才写。写失败**不阻断注册**（注册本身已完成），但必须如实回报。 */
  let consentRecorded = false;
  if (input.acceptMarketing) {
    // V6-T8：走 consentService 的**唯一写入口**（此前是本文件内联 insert —— 两个写点）
    const res = await appendConsent({ orgId: createdOrgId, granted: true, source: 'register' });
    consentRecorded = res.ok;
  }

  return { ok: true, orgId: createdOrgId, membershipId, consentRecorded, provenance: 'real' };
}

/**
 * 手机号注册的 **demo 分支**。
 *
 * 本模板**不含本地演示库与业务仓储链**（那是产品自有模块，不属于登录门）。
 * 接入方若需要 demo 注册，请在此接入你自己的本地组织仓储；模板默认如实返回失败，
 * 不伪造"注册成功"的假状态。
 */
async function registerDemoPhone(
  _input: Extract<RegisterInput, { channel: 'phone' }>,
): Promise<RegisterResult> {
  return {
    ok: false,
    code: 'DEMO_MODE',
    message: '演示注册未接入：请在 registerDemoPhone() 中接你的本地组织仓储。',
  };
}

/**
 * 注册成功后的**组织上下文刷新**：按 memberships 重新解析（不是全量读 orgs）。
 *
 * ⚠️ 这是 §14 T4 ⑤③ 要求的收口点：新组织**刚刚**才有一条 membership，
 * 所以"刷新后能看见它"这件事本身就证明了 orgList 的来源是 memberships ——
 * 若哪天有人把它换回 `readRaw('orgs')`，这条路径会立刻在 cloud 下抛错。
 *
 * 这里直接走 `lib/session` 的两个只读查询 + `useTenantStore` 的 setter，
 * 不引入产品自有的 `localSession` / 业务 store 链。
 */
export async function refreshOrgContext(preferredOrgId?: string): Promise<void> {
  const [memberships, orgs] = await Promise.all([listMyMemberships(), listMyOrgs()]);
  const store = useTenantStore.getState();
  store.setMembershipList(memberships);
  store.setOrgList(orgs);
  const preferred = preferredOrgId && orgs.some((o) => o.id === preferredOrgId) ? preferredOrgId : null;
  const fallback = resolveOrgId() ?? orgs[0]?.id ?? null;
  store.setCurrentOrg(preferred ?? fallback);
}

/**
 * 老用户登录后的组织上下文**只读**兜底（L-NOORG → L-TERMS-GATE 改为不再建组织）。
 *
 * 旧实现把"没组织"当成自动建组织的时机，这与条款闸口冲突：
 * 用户可能没点过「同意并创建空间」，平台却先给他建好了 auth 账号，第二次登录就把他
 * 直接送进后台。现在同意状态真落库（terms_acceptances），本函数只回答一个问题：
 * **当前会话有没有组织**。
 *
 * 1. demo 模式 no-op（演示路径本来就有 `DEFAULT_ORG_ID`，不许碰）；
 * 2. 先 `refreshOrgContext()`。它抛错 = 组织信息查询失败（网络 / RLS / RPC），
 *    **不是"没有组织"**：仍返回 `ORG_CONTEXT_QUERY_FAILED`，安全阀不动；
 * 3. 查询成功后用不抛的 {@link resolveOrgId} 判断：有组织 → `{ok:true, orgId}`；
 * 4. 没有组织 → `{ok:false, code:'NO_ORG'}`。**零建组织**，由调用方引导用户
 *    回登录页走条款闸口，主动点同意后才建空间。
 *
 * @param _orgNameSuffix 历史调用点保留的可选参数；L-TERMS-GATE 起**忽略**，
 *   因为本函数不再命名/创建任何组织。调用方无需改签名。
 *
 * 返回带码结果而不是抛错：登录页/启动链据此给人话或重定向，用户能重试。
 */
export type EnsureOrgForExistingUserResult =
  | { ok: true; orgId?: string }
  | { ok: false; code: string; reason: string };

/** 把任意异常收成一句可写进日志 / 返回给调用方的原因。 */
function errorReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function ensureOrgForExistingUser(
  _orgNameSuffix?: string,
): Promise<EnsureOrgForExistingUserResult> {
  // ① 演示模式：演示组织是合法真相，这里一步都不许走（尤其不许碰云端 RPC）。
  if (!isCloud()) return { ok: true };

  /* ② 查询失败 ≠ 没有组织。这是本函数最重要的安全阀：
   * 网络抖动 / RLS 拒绝 / RPC 报错时若也自动建组织，用户每登录一次就多一个空组织，
   * 而且他根本看不出哪个是脏数据。 */
  try {
    await refreshOrgContext();
  } catch (err) {
    logger.error('[registrationService] 登录后组织上下文查询失败，不自动建组织', err);
    return { ok: false, code: 'ORG_CONTEXT_QUERY_FAILED', reason: errorReason(err) };
  }

  /* ③ 不抛的读法：这里只判断"有没有"，绝不以任何理由替用户建组织。 */
  const existingOrgId = resolveOrgId();
  if (existingOrgId) {
    logger.info('[registrationService] 登录后组织上下文已就绪', { orgId: existingOrgId });
    return { ok: true, orgId: existingOrgId };
  }

  logger.info('[registrationService] 登录后确认无组织，交回登录页走条款闸口');
  return {
    ok: false,
    code: 'NO_ORG',
    reason: '当前账号还没有空间，需要先阅读并同意服务条款再由用户主动创建。',
  };
}

/** 登录成功后「解析已有组织或首次自动建」的带码结果。 */
export type EnsureOrgOrCreateResult =
  | { ok: true; orgId?: string }
  | { ok: false; code: string; reason: string };

/**
 * 登录页验码成功后的组织收尾（L-LOGIN-FLOW-V2）。
 *
 * 与 {@link ensureOrgForExistingUser} 的区别**必须保持**：
 * - 那个函数给 `main.tsx` 启动链用，**只读**，无组织就回登录页（N1–N8 钉住）；
 * - 这个函数只在用户已经勾了条款、验码成功、同意记录已落库后调用，
 *   所以可以在确认无组织时**自动建一次空间**。
 *
 * 判重靠前端解析（refresh → resolveOrgId），不做 DDL 幂等：
 * 有组织直接返回，一个租户都不建；无组织才调用 createTenantForVerifiedEmail。
 *
 * @param email 验过的邮箱（手机号账号可能是空串，createTenantForVerifiedEmail 会按会话校验）
 * @param orgNameSuffix 三语组织名后缀，保持与既有命名规则一致
 * @param phone 手机号验码成功回调里的号码（LoginPage 透传）；只有建组织时才会用到，
 *   已有组织时完全不写库，号码也不会被记在任何地方
 */
export async function ensureOrgOrCreateForVerifiedUser(
  email: string,
  orgNameSuffix: string,
  phone?: string,
): Promise<EnsureOrgOrCreateResult> {
  // 查询失败 ≠ 没有组织：安全阀与启动链同源，绝不把网络/RLS 故障变成"建一个空组织"。
  try {
    await refreshOrgContext();
  } catch (err) {
    logger.error('[registrationService] 登录后组织查询失败，不建组织', err);
    return { ok: false, code: 'ORG_CONTEXT_QUERY_FAILED', reason: errorReason(err) };
  }

  const existingOrgId = resolveOrgId();
  if (existingOrgId) {
    logger.info('[registrationService] 登录收尾复用已有组织', { orgId: existingOrgId });
    return { ok: true, orgId: existingOrgId };
  }

  const trimmedEmail = email.trim();
  const localPart = trimmedEmail.split('@')[0]?.trim() || 'member';
  let created: Awaited<ReturnType<typeof createTenantForVerifiedEmail>>;
  try {
    created = await createTenantForVerifiedEmail({
      email: trimmedEmail,
      ...(phone ? { phone } : {}),
      orgName: `${localPart}${orgNameSuffix}`,
      displayName: localPart,
      acceptTerms: true,
      acceptMarketing: false,
    });
  } catch (err) {
    logger.error('[registrationService] 登录收尾自动建组织抛异常', err);
    return { ok: false, code: 'ORG_CREATE_FAILED', reason: errorReason(err) };
  }
  if (!created.ok) {
    logger.error('[registrationService] 登录收尾自动建组织失败', {
      code: created.code,
      message: created.message,
    });
    return { ok: false, code: created.code, reason: created.message };
  }

  try {
    await refreshOrgContext(created.orgId);
  } catch (err) {
    logger.error('[registrationService] 登录收尾建组织后刷新上下文失败', err);
    return { ok: false, code: 'ORG_CONTEXT_QUERY_FAILED', reason: errorReason(err) };
  }

  logger.info('[registrationService] 登录收尾自动建组织成功', { orgId: created.orgId });
  return { ok: true, orgId: created.orgId };
}
