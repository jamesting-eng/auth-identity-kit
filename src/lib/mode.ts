/**
 * 运行模式（V6-T1）· **`AppMode` 的唯一真相源**。
 *
 * 背景：本产品此前是纯本地演示（zustand persist + `orbitcb:` 本地仓储）。V6 起要接
 * WorkBuddy 云服务（真实注册 / 真实后台），于是同一份代码必须有两条路径：
 *   - `demo`：本地演示（**本地开发与 CI 永远走这条**）；
 *   - `cloud`：真实账号 + 真实数据库（**只在已发布的注册域名上有意义**）。
 *
 * ## 三条硬约束（都不是风格偏好）
 *
 * 1. **零依赖**：本模块**不 import 任何东西** —— 不 import store / repo / SDK。
 *    理由（继承 `docs/design-c1-c2-cloudbackend.md` §1.7）：若模式判定下沉到需要读 env 的
 *    数据层，就会与 `getRepo` 形成**依赖环**，启动顺序随即不可控；`import.meta.env`
 *    是构建期替换的**字面量**，不算依赖。由 `mode.test.ts` 的源码守卫钉死（import 列表必须为空）。
 *
 * 2. **编译期定值 · 启动读一次**：`APP_MODE` 在模块求值时确定，之后**不再变化**。
 *    ⛔ **禁止运行时探测**（不得用"能不能连上云"来决定模式）：探测结果会随网络抖动**翻转**，
 *    导致同一个会话里后端中途换人 —— 那是比"模式选错"更难查的一类 bug。
 *
 * 3. **非法值一律回退 `demo`**：回退方向必须朝**更安全**的那一侧（本地）。
 *    若写反（非法值回退 cloud），一个拼错的环境变量就会把用户放进云端半成品；
 *    反过来，拼错只会让人继续看到演示环境 —— 可见、可察、不会污染真实数据。
 *
 * ## 为什么 `demo` 不是"降级"
 *
 * 平台 Auth **只在注册的 HTTPS 发布域名可用**（`localhost` / preview 域没有注册 Origin，
 * OTP 的 callback 绑不上）。所以本地与 CI **只能**跑 `demo` —— 这不是选择，是硬约束：
 * `cloud` 模式下的端到端验收只能在已发布的注册域名上做。演示模式因此是**第一条路径**，
 * 且必须**显式标注**（顶栏 / 页脚出现「演示环境」标记），不得伪装成真实环境。
 */

/** 运行模式：`demo` = 本地演示，`cloud` = 真实账号 + 云端数据库。 */
export type AppMode = 'demo' | 'cloud';

/** 环境变量名（构建期由 Vite 替换）。命名集中一处，避免字符串散落。 */
export const ORBIT_MODE_ENV = 'VITE_ORBIT_MODE';

/** 默认模式 = `demo`（见上文约束 3：回退朝更安全的一侧）。 */
export const DEFAULT_APP_MODE: AppMode = 'demo';

/**
 * 把原始值解析成 `AppMode`（**白名单式**，非黑名单）。
 *
 * 只有精确等于 `'cloud'` 才是云端；其余一切（`undefined` / `''` / `'Cloud'` /
 * `'CLOUD'` / `'production'` / 拼错的任意值）**一律**回退 `demo`。
 *
 * 单独导出是为了可测：`APP_MODE` 是模块求值期的常量，测试无法在运行期改 env，
 * 故把纯函数拆出来直接测边界。
 */
export function resolveMode(raw: unknown): AppMode {
  return raw === 'cloud' ? 'cloud' : DEFAULT_APP_MODE;
}

/** 当前运行模式（**编译期定值**，启动求值一次，此后不变）。 */
export const APP_MODE: AppMode = resolveMode(import.meta.env.VITE_ORBIT_MODE);

/** 是否云端模式。**每次调用重新读 `APP_MODE`** —— 不做模块级缓存，便于测试桩替换。 */
export function isCloud(): boolean {
  return APP_MODE === 'cloud';
}

/** 是否演示模式（`isCloud()` 的补集，供 UI 分支使用，语义比 `!isCloud()` 更可读）。 */
export function isDemo(): boolean {
  return APP_MODE === 'demo';
}
