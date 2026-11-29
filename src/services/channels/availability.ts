/**
 * 通道可用性判定（V6-T4b）· §14「一·附」原则 2 / 3 的物理载体。
 *
 * ## 它解决什么问题
 *
 * 每一处外部依赖（短信 / 邮件 / 支付 / Auth 用户管理）都只有两种命：
 * **已接入**（`available`）或**未接入**。而"未接入"在 UI 上**必须分成两种形态**：
 *
 * | 三态 | 什么时候 | UI 必须怎么渲染 |
 * |---|---|---|
 * | `available` | **平台云服务真的提供**该能力（当前：仅 `sms`，见下表） | 正常功能 |
 * | `simulated` | **demo 模式**且该通道有 stub | 功能可用 **+ 显式「开发模式：未真实发送」标注** |
 * | `not_provisioned` | 该能力平台没有 / 连 stub 都没有 | 入口**可见但禁用** + 「暂未开放」 |
 *
 * ⚠️ **`not_provisioned` 时不允许隐藏入口**（§14 明写）：隐藏 = 后人以为功能没做，
 * 而实际上功能是**做完的**，缺的只是资质。入口 + 禁用 + 说明，才是诚实的渲染。
 *
 * ## 两条设计约束（都来自 §14，别"顺手"破坏）
 *
 * 1. **零业务依赖**：本文件只 import `@/lib/mode`（它零依赖）。不得 import 任何
 *    store / repo / 业务服务 —— 否则它会成为依赖环的一环，UI 也没法在最早时机问它。
 * 2. **文案单一来源**：三态文案与"缺什么"的说明**集中在下面这几张表**。
 *    散落的后果是可预期的：某天某个页面会写出「验证码已发送成功」这种假话
 *    （与 `planCopy.ts` 的措辞纪律同源）。
 *
 * ## 补齐通道时要改哪里
 *
 * 把 `CHANNEL_PROVISIONED` 里对应那一项改成 `true`，并把 `channels/*.ts` 里那**一个**
 * 导出函数换成真实实现 —— 除此之外一行不改。这是"单点可插拔"这句承诺的**可验证形式**。
 *
 * ⚠️ L197 的实例说明"真实实现"不一定落在 `channels/*.ts`：**平台云 auth 直接提供手机
 * 验证码**，所以真实实现落在 `services/otpService.ts` 的 phone 分支，`channels/sms.ts`
 * 反而退回"只在 demo 用"。判据始终是「平台云服务是否真的提供该能力」，而不是
 * 「我们的 stub 能不能冒充真实实现」。
 *
 * ## 为什么本文件"只导出一个函数"
 *
 * §14 对 `channels/` 下的文件有硬要求：**一文件一导出（函数）** —— 目的是让"补齐通道"
 * 这件事有唯一的落点。本文件把自己限制在 `channelAvailability()` 一个函数上，
 * 其余一律是**常量表**（文案、缺失说明、待办标记），因为它们不需要"实现"。
 */
import { isDemo } from '@/lib/mode';

/** 受本机制管辖的外部通道（新增通道时同步扩这里）。 */
export type ChannelName = 'sms' | 'mail' | 'payment' | 'authAdmin' | 'wechat';

/** 三态可用性。 */
export type ChannelAvailability = 'available' | 'simulated' | 'not_provisioned';

/**
 * 通道是否已接入（**唯一的"开关"**，补齐通道时只改这里的一个布尔）。
 *
 * ⚠️ 判据是「**平台云服务真的提供这个能力**」，不是「我们有没有自办服务商」。
 *
 * 当前状态（L197）：**恰好只有 `sms` 一项是 `true`**。
 * 其余四项仍是 `false`：这是**事实**，不是遗漏。
 */
export const CHANNEL_PROVISIONED: Record<ChannelName, boolean> = {
  // L197：手机验证码由**平台云 auth** 提供（`auth.sendOtp({ phone })` /
  // `auth.verifyOtp({ phone })`），**不是**自办短信服务商、**不需要**通道密钥。
  // 依据：ADR-0158 + 上云清单 L197；调用点见 `services/otpService.ts` 的 phone 分支。
  // ⚠️ 本项为 true **不代表** `channels/sms.ts` 的 stub 可以在生产用 —— 那份 stub
  // 仍非 demo 一律 `NOT_PROVISIONED`（真实发码/验码走 otpService → 云 auth）。
  sms: true,
  mail: false,
  payment: false,
  // 平台明确排除 admin user mutations → 这一项**没有自行补齐的路径**，
  // 但它仍是"未接入"，不是"功能不做"（动作流程全真做，见 T5）。
  authAdmin: false,
  // V6-T8：平台侧**没有**面向 Web 的微信 OAuth（`signInWithOAuth` 只有过 Google 且已下线；
  // `signInWithWechat` 是小程序 wx.login 换会话，不是网页授权）。所以这一项缺的是
  // **微信开放平台资质 + 自建服务端** —— 属"暂时缺资质"，不是"平台永久不支持"。
  wechat: false,
};

/** 未接入时是否有可用的模拟实现（demo 下可走通）。 */
export const CHANNEL_HAS_SIMULATOR: Record<ChannelName, boolean> = {
  sms: true,
  mail: true,
  // ⛔ "扣真钱"是红线：连 stub 都不模拟资金动作，所以支付没有 simulator。
  // 订单表 / 状态机 / 台账 / 退款记录照做（T6），只有"扣款"这一跳未接。
  payment: false,
  authAdmin: false,
  /*
   * ⛔ 微信绑定**刻意没有** simulator（V6-T8 的判断，不是漏了）：
   * 短信 stub 存在的理由是"没有它整个注册流程走不完"；而微信绑定**没有任何下游依赖**
   * （产品里没有一处功能要求"已绑定微信"）。于是模拟绑定的**唯一产出**就是一句
   * "已绑定微信" + 一条 `boundAt` —— 一句我们从未真正取得的事实，换不到任何功能。
   * 所以这里不给模拟实现：未接入就是未接入，入口可见 + 禁用 + 标注。
   */
  wechat: false,
};

/** 缺的是什么 —— 给用户看的说明，也是给创始人看的"待办清单"。 */
export const CHANNEL_MISSING: Record<ChannelName, string> = {
  // ⚠️ 措辞要点（别改回去）：手机验证码已由**平台云 auth** 提供，所以这里
  // **不再**说"缺短信服务商与通道密钥"—— 那从 L197 起就是假话，且会让用户以为
  // 我们缺资质。这一项现在没有"缺什么"。
  sms: '由平台云 auth 提供手机验证码，无需自办短信服务商',
  // ⚠️ 措辞要点（别改回去）：邮件**能发出**，且用户点邮件里的链接**可以**完成验证；
  // 真正不可用的是"在页面里手输 6 位码"那一条。所以这里只描述那一条，并指向能走通的路 ——
  // 写"邮箱验证码暂不可用"会让系统设置页的通道矩阵与发码提示互相打脸（必有一句是假话）。
  mail: '页内输入验证码暂不可用；请在邮件里点链接完成验证',
  payment: '支付服务商资质（平台四模块里没有支付）',
  authAdmin: '平台尚未开放 Auth 用户管理接口（无自行补齐路径）',
  wechat: '微信开放平台网站应用资质 + 自建 OAuth 回调服务端（平台侧没有网页授权）',
};

/**
 * 统一占位检索标记（§14 原则 5）：`TODO(CHANNEL-xxx)`。
 *
 * 便于**一次性盘点"还差哪些资质"**，不用满仓 grep 中文。
 * 测试会断言"每个通道都有标记"，防新增通道时漏登记。
 */
export const CHANNEL_TODOS: Record<ChannelName, string> = {
  sms: 'TODO(CHANNEL-sms)',
  mail: 'TODO(CHANNEL-mail)',
  payment: 'TODO(CHANNEL-payment)',
  authAdmin: 'TODO(CHANNEL-authAdmin)',
  wechat: 'TODO(CHANNEL-wechat)',
};

/** 三态文案（**唯一来源**，页面一律消费它，不得各写一份）。 */
export const CHANNEL_NOTICE: Record<ChannelAvailability, { label: string; detail: string }> = {
  available: { label: '已开放', detail: '' },
  // ⚠️ 措辞要点：必须让人一眼看出"**没有真的发出去**"。任何让人误以为已发送的写法都是假话。
  simulated: {
    label: '开发模式：未真实发送',
    detail: '当前为演示环境，本步骤不会真的发出短信 / 邮件。',
  },
  not_provisioned: {
    label: '暂未开放',
    detail: '该通道尚未接入（功能已就绪，等待资质与通道就位）。',
  },
};

/**
 * 判定某个通道当前处于三态中的哪一种。
 *
 * 规则两句话（L197 重述，**别改回"cloud 下一律 not_provisioned"那句旧口径**）：
 *
 * 1. **demo：从不联网 ⇒ 有 stub 只能说 `simulated`；demo 永不宣称 `available`** ——
 *    这是本函数最硬的一条：演示环境里没有任何真实上游，说"已开放"就是假话。
 * 2. **cloud：只有「平台云服务真的提供该能力」的通道才 `available`**
 *    （判据 = `CHANNEL_PROVISIONED`，当前恰好只有 `sms`）。
 *
 * ⛔ 红线的**准确**表述（旧注释把红线说宽了，反而给了人放宽的理由）：
 * **不是**「cloud 下一个都不能 available」，而是
 * 「cloud 下只有真的接了真实上游的通道才能 available，**且 stub 在任何模式下都不得在
 * cloud 铸造会话**」。所以 `channels/sms.ts` 的 stub 与 `CHANNEL_PROVISIONED.sms = true`
 * 可以同时成立：真实发码/验码走 `services/otpService.ts` → 平台云 auth，stub 只在 demo 可达。
 */
export function channelAvailability(channel: ChannelName): ChannelAvailability {
  // demo：从不联网 ⇒ 有 stub 只能说 simulated；demo **永不宣称 available**（本函数最硬的一条）
  if (isDemo()) return CHANNEL_HAS_SIMULATOR[channel] ? 'simulated' : 'not_provisioned';
  // cloud：只有「平台云服务真的提供该能力」的通道才 available
  return CHANNEL_PROVISIONED[channel] ? 'available' : 'not_provisioned';
}

/* ───────────────────────── 支付方式（支付通道之下的更细一层） ─────────────────────────
 *
 * 上面的 `ChannelName.payment` 只回答"支付有没有整体接入"。
 * 这一层回答"用户具体用哪个方式付"——微信 / 支付宝 / 银联 / Visa / Mastercard。
 *
 * ⚠️ **前端可见性由 `public` 控制，不由 `provisioned` 控制**：
 * - `wxpay` / `alipay`：`public: true`，v1 上云即支持；
 * - `unionpay` / `visa` / `mastercard`：`public: false`，**预设骨架、前端不予展示**，
 *   注册付费用户数超过 `PAYMENT_METHOD_UNLOCK_USERS`(500) 后再逐步迭代开放。
 *   理由：银行通道（尤其众多城商行）对接材料多、审核周期长、可能额外收费；
 *   若上云后验证对接成本过高，可只保留微信 + 支付宝两个通道。
 * - 真实扣款仍走 `channels/payment.ts` 的 `chargePayment`（按 `channel` 分流），
 *   本表只描述"有哪些方式、前端展不展示"，不碰扣款逻辑。
 */

/** 支付方式（v1 仅 wxpay / alipay 对外；其余为预设骨架）。 */
export type PaymentMethodId = 'wxpay' | 'alipay' | 'unionpay' | 'visa' | 'mastercard';

export interface PaymentMethod {
  id: PaymentMethodId;
  label: string;
  /** 前端是否展示。false = 预设骨架、暂不对用户暴露。 */
  public: boolean;
  /** 大类：钱包类 / 银行卡类（影响未来 UI 分组与对接方式）。 */
  kind: 'wallet' | 'card';
}

/** 全部支付方式（含预设但未展示的银行卡类）。 */
export const PAYMENT_METHODS: PaymentMethod[] = [
  { id: 'wxpay', label: '微信支付', public: true, kind: 'wallet' },
  { id: 'alipay', label: '支付宝', public: true, kind: 'wallet' },
  { id: 'unionpay', label: '银联', public: false, kind: 'card' },
  { id: 'visa', label: 'Visa 信用卡', public: false, kind: 'card' },
  { id: 'mastercard', label: 'Mastercard 信用卡', public: false, kind: 'card' },
];

/** 前端实际展示的支付方式（银行卡类默认隐藏）。 */
export const PAYMENT_METHODS_PUBLIC: PaymentMethod[] = PAYMENT_METHODS.filter((m) => m.public);

/**
 * 银行卡类通道开放阈值：注册付费用户数超过该值后才逐步迭代支持。
 * ⚠️ 当前未接入用户计数服务——此常量仅作为"何时开放"的产品决策锚点，
 *   真正开放时由后端按注册用户数判断（见 ADR-订阅模型 待办）。
 */
export const PAYMENT_METHOD_UNLOCK_USERS = 500;
