/**
 * 注册流程 V2.2 的**共享类型契约** —— T01 只定类型，不含网络调用与页面实现。
 *
 * 设计真相源：`docs/login-gate-v2-architecture.md` §3.2（Type 签名）、§3.1（类图）；
 * 功能口径：`docs/login-gate-v2-prd.md` v2.2。文件边界与 §2.1 文件列表一致：
 * 本轮类型层只新增本文件，服务层结果类型（`GrantTrialResult` / `CleanupResult`）
 * 按 §3.2 定义在使用它们的 T02 服务文件中，避免跨文件重复定义。
 *
 * 纪律（架构 §8）：
 *   - 补绑是内部实现，本文件的字段与命名不向 UI 暴露"补绑"字样；
 *   - `isExistingUser` 只来自发码回执，类型层不允许前端凭空猜测；
 *   - UID 只来自会话，故这里没有任何 `uid` 入参类型（只在结果里回传）。
 */

/** 验码通道：邮箱建号验码 / 手机纯验码补绑。与 DDL `kind` 列同值。 */
export type SignupChannel = 'email' | 'phone';

/** 单个验码动作的状态机（发码 → 验码中 → 通过 / 失败）。 */
export type VerifyPhase = 'idle' | 'sent' | 'verifying' | 'passed' | 'failed';

/**
 * 一个验码动作的页面状态。页面为每个通道各持一个实例，互不串号。
 *
 * `verificationId` 是发码回执凭据；`isExistingUser` 原样透传上游回执，
 * 未发码时应保持 `false` 且不得据此猜新老（架构 §8 查重安全）。
 */
export interface VerifyAttempt {
  phase: VerifyPhase;
  verificationId: string;
  isExistingUser: boolean;
  error: string | null;
}

/**
 * 三个勾选框。`acceptTerms` 必选；两个可选项默认 `false`（PRD D6）。
 */
export interface SignupConsent {
  acceptTerms: boolean;
  acceptMarketing: boolean;
  /** 用户体验改进计划：默认不勾，不与必选项捆绑，也不混入营销同意。 */
  acceptExperience: boolean;
}

/**
 * 注册编排的机器码。UI 按码映射三语文案，不把上游英文错误直接显示给用户。
 *
 * `TRIAL_GRANT_FAILED` 特殊：权益发放失败不阻断进工作台，只如实提示稍后重试（Q9）。
 */
export type SignupErrorCode =
  | 'CHANNEL_REQUIRED'
  | 'CODE_REQUIRED'
  | 'PASSWORD_INVALID'
  | 'PHONE_FORMAT_INVALID'
  | 'EMAIL_ALREADY_EXIST'
  | 'VERIFY_FAILED'
  | 'REBIND_FAILED'
  | 'SESSION_MISMATCH'
  | 'ORG_CREATE_FAILED'
  | 'TRIAL_GRANT_FAILED';

/**
 * 编排结果：成功回 UID（与发码回执），失败回机器码 + 可呈现消息。
 *
 * 判别联合让调用方必须分别处理两态，杜绝 `{ok:true, code:...}` 这类含糊形状。
 */
export type SignupOrchestrationResult =
  | { ok: true; uid: string; verificationId?: string }
  | { ok: false; code: SignupErrorCode; message: string };

/**
 * 类图 §3.1 中 `VerifyAttempt.isPassed()` 的纯函数实现。
 *
 * 刻意不把方法塞进 `VerifyAttempt` 接口：页面状态是普通数据对象，
 * 保持接口为纯数据结构，T03 可用对象字面量直接构造，无需绑定方法。
 */
export function isVerifyAttemptPassed(attempt: VerifyAttempt): boolean {
  return attempt.phase === 'passed' && attempt.error === null;
}
