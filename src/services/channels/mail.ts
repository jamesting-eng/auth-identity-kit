/**
 * 邮件通道（V6-T8）· **全仓唯一一处"会碰外部发信能力"的代码**。
 *
 * ## 形状与 `channels/sms.ts` 逐个对齐（§14 硬要求 18）
 *
 * | 对齐项 | 本文件的落法 |
 * |---|---|
 * | 一文件一导出 | 只有 `sendMail()`（其余全是类型与常量表） |
 * | 三态闸门 | 进函数第一件事 `channelAvailability('mail')` |
 * | stub 自证 | 成功形状里带 `provenance: 'real' \| 'simulated'` |
 * | 生产走不通 | `not_provisioned` → `NOT_PROVISIONED`，**零副作用** |
 * | 补齐 = 换一个实现 | 只改 `CHANNEL_PROVISIONED.mail` + 本文件末尾那个分支 |
 *
 * ## ⛔ 与短信通道的**唯一结构差异**：同意凭证是必填入参
 *
 * 短信是"用户自己点了发码"，不需要额外凭证。邮件不同：**它是营销外发**，
 * 所以 §14 T8 ⑤⑥ 那条独有的守卫 —— 「**任何 `sendMail()` 调用之前必先查最新
 * `ConsentRecord`**，且撤回者必被排除」—— 在这里落成**形状约束**：
 *
 * ```ts
 * MailRequest.consent: { consentRecordId: string; granted: true; policyVersion: string }
 * ```
 *
 * 三点是刻意的：
 * 1. **`granted: true` 是字面量类型** —— 写 `granted: false` 的请求**编译不过**。
 *    这不是"运行时记得判一下"，而是"构造不出这种请求"。
 * 2. **`consentRecordId` 必填** —— 没有它，信发出去之后就说不清依据哪条同意。
 * 3. **通道自己再判一次** `granted !== true` → `CONSENT_REQUIRED`。
 *    类型只在编译期存在，而调用方可能拿脏 JSON 构造请求（运行期兜底）。
 *
 * 于是"发信前必查最新同意"这句纪律有了**可执行的形状**：想发信，先拿到一条同意记录。
 * 装配那条记录的唯一地方是 `services/consentService.ts` 的 `planCampaignMails()`
 * （它读最新、排除撤回者、逐人附上凭证）。
 */
import { channelAvailability } from '@/services/channels/availability';

/** 通道错误码。 */
export type MailErrorCode =
  /** 通道未接入（生产环境下的唯一答案）。 */
  | 'NOT_PROVISIONED'
  /** 缺同意凭证 / 凭证是"已撤回"（**这一条是本通道特有的红线**）。 */
  | 'CONSENT_REQUIRED'
  /** 收件地址不合法。 */
  | 'INVALID_RECIPIENT'
  /** 通道侧发送失败。 */
  | 'SEND_FAILED';

/** 发信请求。 */
export interface MailRequest {
  /** 收件邮箱。 */
  to: string;
  subject: string;
  /** 正文（纯文本；本批不做模板引擎）。 */
  body: string;
  /** 营销活动 id（留痕用；系统通知也复用本通道时给 `''`）。 */
  campaignId: string;
  /**
   * **同意凭证（必填）**。`granted` 是字面量 `true` —— 撤回过的同意**构造不出**这个请求。
   */
  consent: {
    consentRecordId: string;
    granted: true;
    policyVersion: string;
  };
  /** 退订链接（点进来会追加一条 `granted:false`）。 */
  unsubscribeUrl: string;
}

/** 通道结果（成功形状里带 `provenance`，与 sms 同款）。 */
export type MailResult =
  | {
      ok: true;
      /** **本次发送的真相**：`simulated` = 没有真的发出去。 */
      provenance: 'real' | 'simulated';
      /** 通道侧消息 id（`simulated` 时是我们自己编的占位，见下）。 */
      messageId: string;
    }
  | { ok: false; code: MailErrorCode; message: string };

/** 邮箱格式的最低限度校验（**不**做 RFC 全量校验：那是通道侧的事）。 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 邮件通道（**唯一导出**）。
 *
 * 调用方（`services/consentService.ts`）负责"发给谁、依据哪条同意"；
 * 本函数只管"这一封能不能发、发出去是什么真相"。
 */
export async function sendMail(request: MailRequest): Promise<MailResult> {
  const availability = channelAvailability('mail');

  // ⛔ 红线闸门（先于一切）：生产环境（= 已发布域名）下这条通道走不通，且零副作用。
  if (availability === 'not_provisioned') {
    return {
      ok: false,
      code: 'NOT_PROVISIONED',
      // TODO(CHANNEL-mail)
      message: '邮件通道暂未开放：功能已就绪，等待邮件服务商与域名 SPF / DKIM 就位。',
    };
  }

  // 运行期兜底（类型只在编译期）：凭证必须是"同意"，撤回过的凭证一律拒。
  // ⚠️ 这一句与上面的闸门顺序不能换 —— 未接入时不许把"缺同意"当成拒因，
  //    否则用户看到的原因会是"你没同意"，而真实原因是"通道没接"。
  if (request.consent?.granted !== true || !request.consent.consentRecordId) {
    return {
      ok: false,
      code: 'CONSENT_REQUIRED',
      message: '该收件人当前没有有效的营销邮件同意，本封不发送。',
    };
  }

  if (!EMAIL_SHAPE.test(request.to)) {
    return { ok: false, code: 'INVALID_RECIPIENT', message: `收件地址不合法：${request.to}` };
  }

  if (availability === 'available') {
    // 真通道尚未实现（`CHANNEL_PROVISIONED.mail` 仍是 false，走不到这里）。
    // 补齐方式见文件末尾：**只替换这一个分支**。
    return {
      ok: false,
      code: 'SEND_FAILED',
      message: '邮件通道已被标记为已接入，但真实实现尚未接线（属内部状态不一致）。',
    };
  }

  /* ───── 以下为 stub（simulated）：仅在 demo 模式下可达 ───── */

  /*
   * ⚠️ `messageId` 带 `sim-` 前缀，且**刻意不是随机串**：
   * 它是"这封信没有真的发出"的自证，任何日志/留痕里一眼可辨。
   * 后人不该把它当成真实通道回执（同 sms stub 把码明着给出来的取舍）。
   */
  return { ok: true, provenance: 'simulated', messageId: `sim-${request.consent.consentRecordId}` };
}

/*
 * ───────────────────── 补齐真实通道时改这里（且只改这里） ─────────────────────
 *
 * 1. 把 `availability.ts` 的 `CHANNEL_PROVISIONED.mail` 改成 `true`；
 * 2. 把上面 `availability === 'available'` 那个分支换成真实实现：
 *    `getCloudClient().llm` / 自建后端调邮件服务商（**密钥只能放服务端**，
 *    前端只调自家后端），并把上游返回的 message id 原样带回；
 * 3. 其余一行不改：`consentService` / UI / 测试都只认 `MailResult` 这个形状。
 *
 * ⛔ 一条不能顺手做的"优化"：**不要在 `not_provisioned` 时退回"直接放行"**。
 *    通道未接入 = 这封信不该发，而不是"发不出去就算了"。
 *
 * TODO(CHANNEL-mail)
 */
