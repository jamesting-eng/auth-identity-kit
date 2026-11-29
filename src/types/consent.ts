/**
 * 营销同意 / 第三方绑定 / 邮件外发记录（V6-T8）· **三个类型，三个不同的"账"**。
 *
 * ## 为什么它们在同一文件里
 *
 * 它们三者的共同点是"**是记录，不是偏好**"：
 *
 * | 类型 | 性质 | 存放 |
 * |---|---|---|
 * | `ConsentRecord` | **追加式**流水（只插不改不删） | `consentRecords` 仓储 → 云端 `consent_records` 表 |
 * | `Bindings` | **当前状态**（可被改写） | `Org.settings.bindings`（偏好类字段的既有载体） |
 * | `MailSendRecord` | **追加式**流水（发信留痕） | `mailSendRecords` 仓储 → 云端 `mail_send_records` 表 |
 *
 * ⛔ **不要把 `ConsentRecord` 做成"一个布尔字段"**：那正是本批在治的病。
 * 布尔只能回答"现在同意吗"，回答不了"**当时他同意过吗**" —— 而后者才是合规要能举证的。
 * 撤回 = 追加一条 `granted: false`，两条都在。
 *
 * ## ⛔ 与"通知偏好"严格分开（ADR-0055）
 *
 * `NOTIFY_KEY = 'oo_notify'`（`features/profile/ProfilePage.tsx`）是**产品通知偏好**
 * （报告完成提醒 / 站内铃铛 / 每周摘要），是**用户体验设置**；
 * 本文件里的 `ConsentRecord` 是**营销邮件的法定同意**。
 * 二者**不得共用存储、不得互相推导** —— 把"他开了报告通知"当成"他同意收营销邮件"，
 * 就是把产品设置变成一份从未取得的同意（§14 T8 ⑤⑤）。
 */
import type { BaseDoc } from '@/types/tenant';

/** 同意事项（当前只有营销邮件；扩项就是扩这个联合）。 */
export type ConsentKind = 'marketing_email';

/**
 * 同意的**来源**。
 *
 * ⚠️ `'email_link'` 是必需的第三值：`⑥` 要求「**退订链接写 `granted:false`**」，
 * 而"从邮件里的链接点进来退订"既不是注册（`register`）也不是在个人中心里操作（`profile`）。
 * 只给两个值的话，退订只能被记成其中某一个 —— 那会让"当时是在哪儿撤回的"变成假话。
 */
export type ConsentSource = 'register' | 'profile' | 'email_link';

/** 营销同意记录（**追加式：只插不改不删**）。 */
export interface ConsentRecord extends BaseDoc {
  /** 同意/撤回的主体（cloud 下由数据库按 `auth.uid()` 注入，前端不传）。 */
  userId: string;
  kind: ConsentKind;
  /** `true` = 同意，`false` = 撤回。**撤回是追加一条 `false`，不是删记录**。 */
  granted: boolean;
  /** 动作发生时间（ISO）—— 与 `createdAt` 分开：记录可能被补录。 */
  occurredAt: string;
  source: ConsentSource;
  /** 作出该决定时生效的**政策版本**。政策更新后旧同意**不自动延续**。 */
  policyVersion: string;
}

/* ───────────────────────── 第三方绑定 ───────────────────────── */

/** 微信绑定状态（**只有两态**：没绑 / 绑上了）。 */
export type WechatBindingStatus = 'unbound' | 'bound';

/**
 * 微信绑定。
 *
 * ⚠️ §14 T8 ③ 修订后 **`boundAt` 回来了** —— 因为 **OAuth 流程真的做了**。
 * 但纪律没变：**只有真完成绑定才写 `boundAt`**。
 * 未接入资质时该入口**可见 + 禁用 + 显式标注**，且**绝不写 `boundAt`**
 * （断言 ④：`not_provisioned` 状态下不得产生任何 `boundAt` 写入）。
 */
export interface WechatBinding {
  status: WechatBindingStatus;
  /** 绑定完成时间（ISO）。**只在真绑上时存在**。 */
  boundAt?: string;
  /**
   * 微信侧的用户标识（`openid`/`unionid`）。
   *
   * ⚠️ 它**来自真实回调换来的凭据**，不是前端编的 —— 所以未接入时它也不存在。
   */
  providerSubject?: string;
}

/** 用户在当前组织下的第三方绑定集合。 */
export interface Bindings {
  wechat: WechatBinding;
}

/** 未绑定的初始值（**唯一来源**：不写 `boundAt`，不编 `providerSubject`）。 */
export const UNBOUND_BINDINGS: Bindings = { wechat: { status: 'unbound' } };

/* ───────────────────────── 邮件外发留痕 ───────────────────────── */

/**
 * 一条外发邮件的留痕（**追加式**）。
 *
 * ⚠️ `consentRecordId` 是**必填且不可省**的：它把"这封信"与"当时那条同意"钉在一起。
 * 没有它，一封信发出去之后就再也说不清"发的时候他同意吗"
 * —— 这正是 §14 ⑥ 那条"发信前置断言"要保住的**可举证性**。
 *
 * `status` 只有三态，且**没有 `'simulated'`**：模拟发送也必须如实记成
 * `'sent'` + 通道自证的 `simulated` 由渠道层表达（见 `channels/mail.ts` 的
 * `provenance`），台账这一层的语义是"我们有没有把这个动作记下来"。
 */
export interface MailSendRecord extends BaseDoc {
  campaignId: string;
  /** 收件人（**用户 id**，不是邮箱 —— 邮箱会变，id 不会）。 */
  recipientUserId: string;
  /** 发信时所依据的同意记录 id（**必填**）。 */
  consentRecordId: string;
  status: 'queued' | 'sent' | 'failed';
  occurredAt: string;
  failureReason?: string;
}
