/**
 * 自动化换绑（A 方案）的**共享类型契约** —— T01 只定类型，不含任何实现与网络调用。
 *
 * 设计真相源：`docs/rebind-flow-architecture.md` §3.4 / §6.1 / §7-2。
 * 与 `db/v9-rebind.sql` / `db/v9-rebind-rls.sql` 的列名逐字对齐（snake_case 落库，
 * 本文件原样保留列名字段名，T04 的 service 直接把行映射成 UI 视图状态）。
 *
 * ⛔ **会话注入、前端不可指定**：`user_id` 由 DB 列默认 `auth.uid()` 注入，
 * `status` 默认 `'S5'`，`submitted_at` 默认 `now()`，`finished_at` / `attempt_count`
 * 只由 automation 回填。`RebindSubmitInput` 里因此没有这些字段，也没有完整 token、
 * 明文验证码与目标 UID —— 由类型层堵死，不是靠注释约定。
 */

/** 新联系方式渠道（与 `OtpChannel` 同域；与 DDL 的 `kind` 列同值）。 */
export type RebindChannel = 'email' | 'phone';

/** 库中的申请状态：S5 待执行 / S6 生效 / S7 驳回 / S8 异常转人工。 */
export type RebindStatus = 'S5' | 'S6' | 'S7' | 'S8';

/**
 * S7 / S8 的机器码（DB `reason` 列只存这些值，UI 映射三语文案，
 * 不把上游英文错误直接显示给用户）。
 */
export type RebindReasonCode =
  | 'CODE_EXPIRED'
  | 'TOKEN_MISMATCH'
  | 'UID_CHANGED'
  | 'DB_FAILED'
  | 'LOGIN_FAILED'
  | 'MANUAL_REQUIRED';

/**
 * 用户可见的九态视图。S0–S4 只存在于组件本地 state（**库中无行**）：
 * S0 未申请 / S1 待发码 / S2 待验码 / S3 核验中 / S4 验证失败。
 * S5–S8 与库中 `status` 一一对应。
 */
export type RebindViewState = 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8';

/**
 * 发码目标（判别联合：两条通道的字段不同，写错编译不过）。
 *
 * `newValue` 即后续要换绑的新联系方式：phone 必须是 `'+86 ' + 11 位数字`（中间有空格）。
 */
export type RebindTarget =
  | { channel: 'email'; newValue: string }
  | { channel: 'phone'; newValue: string };

/**
 * `public.rebind_requests` 的一行。
 *
 * 时间字段统一用 ISO 8601 字符串（与现有 service 层的时间呈现口径一致），
 * `null` 表示库中 NULL。`attempt_count` / `claimed_at` 是 automation 内部字段，
 * 不进用户视图。
 */
export interface RebindRequestRow {
  /** `rbq_` 前缀，前端生成。 */
  id: string;
  /** 会话注入：前端从不提供该字段。 */
  user_id: string;
  kind: RebindChannel;
  /** 旧值展示快照，**不作权限依据**；automation 以 auth.users 实读为准。 */
  old_value: string | null;
  new_value: string;
  /** 平台发码回执，与 new_value 绑定供闸 2 完整性核对。 */
  verification_id: string;
  /** A 方案恒 NULL：明文码只在前端内存里。 */
  verification_code: string | null;
  /** A 方案主路径：token 指纹/摘要（不存完整 token）。 */
  verification_token_fingerprint: string;
  /** 前端验码成功时刻；闸 3 的 24h 窗口从这里起算。 */
  verified_at: string | null;
  /** publishableKey 后 8 位，由 cloud.ts 计算，不硬编码。 */
  key_fingerprint: string;
  status: RebindStatus;
  reason: RebindReasonCode | null;
  source: string;
  submitted_at: string;
  claimed_at: string | null;
  attempt_count: number;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * `public.rebind_audit_log` 的一行（**只追加**，普通用户不可直读）。
 *
 * 全文值只供管理员 / 回滚取用；用户侧与一般后台只读 `*_masked` 字段。
 */
export interface RebindAuditRow {
  id: string;
  request_id: string;
  occurred_at: string;
  /** `'automation:rebind-v1'` 或创始人 uid；automation 不伪造 uid。 */
  actor: string;
  actor_kind: 'automation' | 'human';
  user_id: string;
  kind: RebindChannel;
  old_value: string | null;
  new_value: string | null;
  old_value_masked: string | null;
  new_value_masked: string | null;
  /** 指纹，不含完整 token / code / key。 */
  token_fingerprint: string | null;
  source: string;
  result: 'S6' | 'S7' | 'S8' | 'ROLLBACK';
  reason: RebindReasonCode | null;
  is_rolled_back: boolean;
}

/**
 * 提交「已验证」结果的入参。
 *
 * ⛔ 刻意**不存在** `target_uid` / `user_id` / `status` / `submitted_at` / `verification_token`：
 * UID 与状态由 DB 会话注入，完整 token 只在前端内存中用完即弃。
 * `verificationCode?: never` 是显式的类型层封锁：明文验证码不得进入提交 payload
 * （架构 §3.4「入参中不存在明文验证码」），验码那一步的 `code` 属于
 * `verifyRebindCode()` 的入参，不属于本接口。
 */
export interface RebindSubmitInput {
  /** 新联系方式类型；与发码时同一个。 */
  channel: RebindChannel;
  /** 新值；phone 必须是 `'+86 ' + 11 位`。 */
  newValue: string;
  /** 仅供审计对照，不作权限依据；automation 以 auth.users 实读为准。 */
  oldValue?: string;
  /** 平台发码回执（与发码时拿到的同一个）。 */
  verificationId: string;
  /** 【A 方案，已拍板】明文验证码不可上送；前端验完后只上送指纹。 */
  verificationCode?: never;
  /** 前端已调平台纯验码端点成功；只上送 token 指纹/摘要，不上送完整 token。 */
  tokenFingerprint: string;
  /** 前端验码成功时刻（ISO 8601）；闸 3 在 A 方案下从此时刻起算。 */
  verifiedAt: string;
  /** publishableKey 后 8 位，由 cloud.ts 内计算，不硬编码。 */
  keyFingerprint: string;
}

/** 提交结果：成功只回 S5（尚未生效），失败是可呈现的机器码。 */
export type RebindSubmitResult =
  | { ok: true; requestId: string; status: 'S5'; submittedAt: string }
  | {
      ok: false;
      code: 'INVALID_INPUT' | 'SEND_REQUIRED' | 'NOT_CLOUD' | 'DB_FAILED';
      message: string;
    };

/**
 * `maskContact` 的函数签名（实现在 `src/services/rebindService.ts`，T04）。
 * email 保留首尾、手机形如 `1******8000`；不返回完整联系方式。
 */
export type MaskContactFn = (value: string, channel: RebindChannel) => string;

/**
 * `mapStatusToView` 的函数签名（实现在 `src/services/rebindService.ts`，T04）。
 * 库中无行 ⇒ `'S0'`；S7/S8 的 `reason` 只影响文案，不改变视图状态。
 */
export type MapStatusToViewFn = (row: RebindRequestRow | null) => RebindViewState;
