/**
 * 手机号账号判定 + 工作台引导本地状态（密码登录 T04）。
 *
 * ## 判定路径（为什么不用 `AuthUser.phone`）
 *
 * `src/lib/session.ts:40-49` 的 `AuthUser` 只投影 `{id, email}`，**没有 phone**；
 * 手机号账号在平台侧的 email 是空串。我方库 `memberships.phone` 虽有该列，但
 * `rowToMembership()`（`session.ts:130-143`）的投影**没有把它带出来**，走那条路会得到
 * 恒为 `undefined` 的假阴性。因此本模块采用唯一可靠路径：
 *
 * 1. `getCloudAuthUser()?.email === ''` 判「无邮箱」；
 * 2. SDK `getCloudClient().auth.getUser()` 的**原始 user.phone** 判「有手机号」
 *    （与 `LoginMethodsCard.tsx:89-96` 读法一致）；
 * 3. 两者合取 ⇒ 手机号账号。demo 模式直接 false（本地与 CI 零联网）。
 *
 * SDK 的 `getUser()` 对「无 token / 网络错误」返回 `{ data: null, error }` 而**不抛异常**，
 * 且 `getSession()` 的 user 由 `userFromSessionPayload()` 生成、只有 `raw`（`phone_number`
 * 在 `raw` 里，没有顶层 `phone`）。因此探测必须检查 `error`，并在读不到 phone 时回退
 * `getSession()` 且兼容两种 user 形态，否则手机号账号会被永久误判 false（导览跳过后
 * PhoneSecurityGuide 再也不弹）。
 *
 * 纯函数 {@link isPhoneOnlyAccount} 把「无 email 且有 phone」这条口径单独钉住，
 * 便于测试反复打；{@link detectPhoneOnlyAccount} 只负责把运行期两处真相源取来交给它。
 *
 * ## 本地状态
 *
 * 全部 localStorage 键带 uid 后缀，避免 A 账号跳过/设密码提示串到 B 账号。
 * 隐私模式下 `getItem/setItem/removeItem` 可能抛错，一律静默吞掉（不阻断工作台）。
 */
import { getCloudAuthUser } from '@/lib/auth';
import { getCloudClient } from '@/lib/cloud';
import { isCloud } from '@/lib/mode';

const GUIDE_KEY_PREFIX = 'orbit:phone-guide:';
const EMAIL_GUIDE_KEY_PREFIX = 'orbit:email-guide:';
const PROMPT_KEY_PREFIX = 'orbit:password-prompt:';
const DISMISS_KEY_PREFIX = 'orbit:password-prompt-dismissed:';
const ACCOUNT_SHAPE_KEY_PREFIX = 'orbit:account-shape:';
const PASSWORD_SET_KEY_PREFIX = 'orbit:password-set:';

/** 持久化在 localStorage 的引导开关（两步状态由 listMyRequests() 现场推导，不落盘）。 */
export interface PhoneGuidePersistedState {
  skipped: boolean;
  done: boolean;
}

const DEFAULT_GUIDE_STATE: PhoneGuidePersistedState = { skipped: false, done: false };

/**
 * 「是否手机号账号」的唯一判定口径：无 email 且有 phone。
 *
 * 第一个入参同时接受 `{email}` 对象与直接的 email 字符串（兼容架构稿 §3.5 的单参签名），
 * 但无论哪种形态都必须带 phone 才返回 true —— 只有 email 为空串而没有 phone 的脏数据
 * 不算手机号账号，否则会把「读不到 phone」误判成触发引导。
 */
export function isPhoneOnlyAccount(
  user: { email?: string } | string | null | undefined,
  membershipPhone?: string | null,
): boolean {
  const email = typeof user === 'string' ? user : (user?.email ?? '');
  const phone = typeof membershipPhone === 'string' ? membershipPhone.trim() : '';
  return email.trim() === '' && phone !== '';
}

/**
 * 从 SDK user 取非空 phone（`getUser` 与 `getSession` 两处共用同一口径）。
 *
 * 兼容两种 user 形态：
 * - `parseUser()`（`getUser()` 用）已把 `phone_number` 映射为顶层 `phone`；
 * - `userFromSessionPayload()`（`getSession()` 用）只返回 `{id, isAnonymous, raw}`，
 *   phone 在 `raw.phone_number` / `raw.phone` 里，**没有顶层 phone**。
 */
type PhoneBearingUser = {
  phone?: string | null;
  raw?: Record<string, unknown> | null;
} | null | undefined;

function phoneOfUser(user: PhoneBearingUser): string | null {
  for (const candidate of [user?.phone, user?.raw?.phone_number, user?.raw?.phone]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return null;
}

/**
 * 从 SDK user 取非空 email（与 {@link phoneOfUser} 同风格、两处 user 形态共用）。
 *
 * - `parseUser()`（`getUser()` 用）把 email 映射为顶层 `email`；
 * - `userFromSessionPayload()`（`getSession()` 用）只返回 `{id, isAnonymous, raw}`，
 *   email 藏在 `raw.email`，顶层没有；`toAuthUser()` 读顶层得到空串正是老账号刷新
 *   路径的 bug 来源。这里两个来源都看，快照 email 为空时据此兜底。
 */
type EmailBearingUser = {
  email?: string | null;
  raw?: Record<string, unknown> | null;
} | null | undefined;

function emailOfUser(user: EmailBearingUser): string | null {
  for (const candidate of [user?.email, user?.raw?.email]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return null;
}

/**
 * 运行期判定：从会话快照取 email，从 SDK 原始 user 取 phone，合成判定。
 *
 * - demo 模式恒 false（不发任何请求）；
 * - 有 email 恒 false；
 * - 先读 `getUser()`：SDK 失败是返回 `{data:null, error}` 而非抛错，必须**检查 error**；
 * - 读不到 phone 时回退 `getSession()` 的 `data.user`（`phoneOfUser` 读 `raw.phone_number`）；
 * - 两处都读不到 / 返回 null / phone 为空 ⇒ false（宁可不弹，也不误判）；
 * - 任何异常都吞掉并降级为 false：引导是加分项，不许把工作台带崩。
 */
export async function detectPhoneOnlyAccount(): Promise<boolean> {
  if (!isCloud()) return false;
  const session = getCloudAuthUser();
  if (session === null || session.email.trim() !== '') return false;

  let phone: string | null = null;
  try {
    const result = await getCloudClient().auth.getUser();
    // 不能只靠 try/catch：SDK 对无 token / 网络错误返回 error 信封，不抛异常。
    if (!result.error && result.data) phone = phoneOfUser(result.data);
  } catch {
    /* getUser 抛错也走下面的会话快照回退 */
  }
  if (phone === null) {
    try {
      const snapshot = await getCloudClient().auth.getSession();
      // getSession 的 user 没有顶层 phone，真实 phone 在 raw.phone_number。
      const sessionUser = !snapshot.error ? snapshot.data?.user : undefined;
      if (sessionUser) phone = phoneOfUser(sessionUser);
    } catch {
      /* 两处都读不到才保持 null */
    }
  }
  return isPhoneOnlyAccount({ email: session.email }, phone);
}

/**
 * 「是否邮箱账号」的镜像判定：有 email 且无 phone（v3 创始人拍板补齐镜像）。
 * 与 isPhoneOnlyAccount 严格互补的一组前提：账号的真相源是 auth.users 的 email/phone，
 * 只有 email 非空、phone 为空才算「邮箱账号」，才引导去绑手机号。脏数据（两者都空）
 * 不算，避免把「读不到」误判成该弹引导。
 */
export function isEmailOnlyAccount(
  user: { email?: string } | string | null | undefined,
  membershipPhone?: string | null,
): boolean {
  const email = typeof user === 'string' ? user : (user?.email ?? '');
  const phone = typeof membershipPhone === 'string' ? membershipPhone.trim() : '';
  return email.trim() !== '' && phone === '';
}

/**
 * 运行期镜像判定：有 email + SDK 原始 user 无 phone ⇒ 邮箱账号（demo 恒 false）。
 *
 * email 真相源：会话快照优先；老账号刷新路径快照 email 是空串（`toAuthUser` 只读顶层
 * `u.email`，而 `getSession()` 的 user 只有 `raw.email`），故快照为空时用已有的
 * `getUser()` / `getSession()` 调用结果兜底，不再因空串早退导致引导卡永久不弹。
 */
export async function detectEmailOnlyAccount(): Promise<boolean> {
  if (!isCloud()) return false;
  const session = getCloudAuthUser();
  // 不再因快照 email 空串早退：老账号靠下面已有 SDK 调用补 email。
  if (session === null) return false;

  let email = session.email.trim();
  let phone: string | null = null;
  try {
    const result = await getCloudClient().auth.getUser();
    // 不能只靠 try/catch：SDK 对无 token / 网络错误返回 error 信封，不抛异常。
    // error 时 data=null 不是「phone 为空」——若直接当空会把有手机的用户误判成邮箱账号。
    if (!result.error && result.data) {
      if (email === '') email = emailOfUser(result.data) ?? '';
      phone = phoneOfUser(result.data);
    }
  } catch {
    /* getUser 抛错也走下面的会话快照回退 */
  }
  if (phone === null) {
    try {
      const snapshot = await getCloudClient().auth.getSession();
      // getSession 的 user 顶层没有 email/phone，真值都在 raw 里。
      const sessionUser = snapshot && !snapshot.error ? snapshot.data?.user : undefined;
      if (sessionUser) {
        if (email === '') email = emailOfUser(sessionUser) ?? '';
        if (phone === null) phone = phoneOfUser(sessionUser);
      }
    } catch {
      /* 两处都读不到才保持 null */
    }
  }
  return isEmailOnlyAccount({ email }, phone);
}

/** 邮箱账号绑定引导的本地状态（与手机号账号那套 uid 隔离，互不串）。 */
export function readEmailGuideState(uid: string): PhoneGuidePersistedState {
  if (uid.trim() === '') return { ...DEFAULT_GUIDE_STATE };
  try {
    const raw = localStorage.getItem(`${EMAIL_GUIDE_KEY_PREFIX}${uid}`);
    if (raw === null) return { ...DEFAULT_GUIDE_STATE };
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_GUIDE_STATE };
    }
    const row = parsed as Record<string, unknown>;
    return { skipped: row.skipped === true, done: row.done === true };
  } catch {
    return { ...DEFAULT_GUIDE_STATE };
  }
}

export function writeEmailGuideState(uid: string, patch: Partial<PhoneGuidePersistedState>): void {
  if (uid.trim() === '') return;
  try {
    const current = readEmailGuideState(uid);
    const next: PhoneGuidePersistedState = {
      skipped: patch.skipped ?? current.skipped,
      done: patch.done ?? current.done,
    };
    localStorage.setItem(`${EMAIL_GUIDE_KEY_PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    /* 隐私模式静默 */
  }
}

/** 读引导状态；缺键 / 坏 JSON / 隐私模式一律回全 false（默认弹出一次）。 */
export function readPhoneGuideState(uid: string): PhoneGuidePersistedState {
  if (uid.trim() === '') return { ...DEFAULT_GUIDE_STATE };
  try {
    const raw = localStorage.getItem(`${GUIDE_KEY_PREFIX}${uid}`);
    if (raw === null) return { ...DEFAULT_GUIDE_STATE };
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_GUIDE_STATE };
    }
    const row = parsed as Record<string, unknown>;
    return { skipped: row.skipped === true, done: row.done === true };
  } catch {
    return { ...DEFAULT_GUIDE_STATE };
  }
}

/** 合并式写引导状态（只覆盖 patch 里出现的字段，保留另一字段）。 */
export function writePhoneGuideState(
  uid: string,
  patch: Partial<PhoneGuidePersistedState>,
): void {
  if (uid.trim() === '') return;
  try {
    const current = readPhoneGuideState(uid);
    const next: PhoneGuidePersistedState = {
      skipped: patch.skipped ?? current.skipped,
      done: patch.done ?? current.done,
    };
    localStorage.setItem(`${GUIDE_KEY_PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    /* 隐私模式静默 */
  }
}

/**
 * 账号形态标记（新用户验码建号时形态已知，标记是权威来源）。
 *
 * `detectPhoneOnlyAccount()` / `detectEmailOnlyAccount()` 靠 SDK `getUser()` 首帧读 phone，
 * 首帧常返回 error 信封或拿不到 phone，一次判死会让两张引导卡永远不弹。建号那一刻
 * `afterEmailVerified()` 已经知道是手机验码还是邮箱验码，于是把这个事实按 uid 落盘。
 * SDK 探测只作兜底：仅在本标记缺失（历史账号 / 无标记场景）时才启用，绝不覆盖标记。
 *
 * 与引导状态一样按 uid 隔离，避免 A 账号的形态串到 B 账号；隐私模式静默吞错，不阻断工作台。
 */
export type AccountShape = 'phone' | 'email';

/** 写账号形态标记；uid 为空不写，避免脏数据。 */
export function setAccountShapeFlag(uid: string, shape: AccountShape): void {
  if (uid.trim() === '') return;
  try {
    localStorage.setItem(`${ACCOUNT_SHAPE_KEY_PREFIX}${uid}`, shape);
  } catch {
    /* 隐私模式静默 */
  }
}

/**
 * 读账号形态标记但**不清**——闸门挡住卡片时标记必须留着，等放行的卡片挂载时再消费。
 * 未写 / 坏值 / 隐私模式一律返回 null（调用方据此回退到 SDK 探测）。
 */
export function peekAccountShapeFlag(uid: string): AccountShape | null {
  if (uid.trim() === '') return null;
  try {
    const raw = localStorage.getItem(`${ACCOUNT_SHAPE_KEY_PREFIX}${uid}`);
    return raw === 'phone' || raw === 'email' ? raw : null;
  } catch {
    return null;
  }
}

/** Q4：就地验码成功的老账号写入「建议设密码」提示（按 uid 隔离）。 */
export function setPasswordPromptFlag(uid: string, email: string): void {
  const cleanEmail = email.trim();
  if (uid.trim() === '' || cleanEmail === '') return;
  try {
    localStorage.setItem(`${PROMPT_KEY_PREFIX}${uid}`, cleanEmail);
  } catch {
    /* 隐私模式静默 */
  }
}

/**
 * Q4：读一次 flag 的共用口径——只判断、不清除；peek 与 consume 必须完全一致，故抽此私有函数。
 *
 * 若该 uid 曾以同一个邮箱主动关闭过提示（{@link dismissPasswordPromptFlag}），
 * 即使有残留 flag 也返回 null；换邮箱则是新的提示，照常返回。
 */
function readPasswordPromptEmail(uid: string): string | null {
  if (uid.trim() === '') return null;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(`${PROMPT_KEY_PREFIX}${uid}`);
  } catch {
    return null;
  }
  if (raw === null || raw.trim() === '') return null;
  const email = raw.trim();
  try {
    if (localStorage.getItem(`${DISMISS_KEY_PREFIX}${uid}`) === email.toLowerCase()) {
      return null;
    }
  } catch {
    /* 读不到关闭标记不影响本次读取 */
  }
  return email;
}

/**
 * Q4：只读窥视 flag —— **不 remove**。
 *
 * 供「挂载时判断要不要渲染设密码卡」使用。首启前台闸门（onboarding / 导览）占用时
 * 卡片不渲染，flag 必须留着；等卡片真正挂载（闸门放行）再由它自行消费一次。
 * 这样既不会「消费早于渲染」丢卡，也保留读后即清、同邮箱不重复弹的语义。
 */
export function peekPasswordPromptFlag(uid: string): string | null {
  return readPasswordPromptEmail(uid);
}

/**
 * Q4：读后即清的提示 flag —— 只有一次机会，绝不重复弹。
 *
 * 与 {@link peekPasswordPromptFlag} 共用判断口径，唯一区别是无论有无 flag 都清一次键。
 */
export function consumePasswordPromptFlag(uid: string): string | null {
  if (uid.trim() === '') return null;
  const email = readPasswordPromptEmail(uid);
  try {
    localStorage.removeItem(`${PROMPT_KEY_PREFIX}${uid}`);
  } catch {
    return null;
  }
  return email;
}

/** 用户关闭提示卡：清 flag 并记住这个邮箱，后续同邮箱不再打扰。 */
export function dismissPasswordPromptFlag(uid: string, email: string): void {
  if (uid.trim() === '' || email.trim() === '') return;
  try {
    localStorage.removeItem(`${PROMPT_KEY_PREFIX}${uid}`);
    localStorage.setItem(`${DISMISS_KEY_PREFIX}${uid}`, email.trim().toLowerCase());
  } catch {
    /* 隐私模式静默 */
  }
}

/**
 * 「已设密码」标记（按 uid 隔离、读而不清）。
 *
 * 与一次性的 `setPasswordPromptFlag` 不同：这个标记表示"这个账号已经有过密码"这一事实，
 * 个人中心首次设密码引导卡用它来退场。只在 **cloud 真会话**下写，demo 不写假标记；
 * 空 uid 不写，避免脏数据。隐私模式静默吞错，不阻断设密码主流程。
 *
 * 写点：注册页完整注册、验码建号带 password、个人中心改密码成功、重置页/同页向导重设成功。
 */
export function markPasswordSet(uid: string): void {
  if (!isCloud() || uid.trim() === '') return;
  try {
    localStorage.setItem(`${PASSWORD_SET_KEY_PREFIX}${uid}`, '1');
    // 同一套机制：设过密码就不该再残留"建议设密码"提示，清掉一次性 flag（不动 dismiss 记忆）。
    localStorage.removeItem(`${PROMPT_KEY_PREFIX}${uid}`);
  } catch {
    /* 隐私模式静默 */
  }
}

/** 只读窥视「已设密码」标记；demo / 空 uid 一律 false（不把演示态当真密码状态）。 */
export function hasPasswordSet(uid: string): boolean {
  if (!isCloud() || uid.trim() === '') return false;
  try {
    return localStorage.getItem(`${PASSWORD_SET_KEY_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

/**
 * 「账号安全已完成」的旧判据：会话已有 email（绑定成功）且该 uid 已设过密码。
 *
 * ⚠️ 已不再作为工作台账号安全引导卡的闸门（v3 创始人真机新规则）：
 * 邮箱验码建号用户有 email + 密码却没绑手机，旧判据误判「完成」导致引导卡不弹。
 * 闸门现改用形态探测结果本身——emailOnly→补手机卡 / phoneOnly→补邮箱卡 / 都不成立→不弹。
 * 本函数仅为兼容历史测试保留，勿在新代码里把它当弹出判据。
 *
 * 引导卡里的「跳过」只表示**本次关掉**，`skipped` 字段保留在持久化形态里但**不再参与弹出判定**。
 * demo 下 `markPasswordSet` 从不写标记，故本判据恒 false（演示态不误判为已完成）。
 */
export function accountSecurityDone(uid: string): boolean {
  if (uid.trim() === '') return false;
  const email = getCloudAuthUser()?.email ?? '';
  return email.trim() !== '' && hasPasswordSet(uid);
}
