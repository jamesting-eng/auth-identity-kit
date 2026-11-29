/**
 * Requires WorkBuddy managed cloud platform; deployed on EdgeOne. Other providers untested.
 * 云服务接入点（V6-T2）· **全项目唯一的云端客户端入口**。
 *
 * ## 为什么要有这个模块（它是 §14 切片表里漏掉的一环）
 *
 * §14 的 T2/T4/T5/T6/T8 都要用云端能力（Auth / Database / RPC），但都没有"客户端从哪来"
 * 这一项。若不收口，每个 slice 各自 `createWorkBuddyCloud(...)` 一次，就会出现：
 * 多份配置副本、多份会话内存态、登出只清掉其中一份。故集中在此一处。
 *
 * ## `publicConfig` 的来源与用法（铁律）
 *
 * 下面 `PUBLIC_CONFIG` 里的三个值**逐字来自平台为应用
 * `<APP_ID>` 签发的 `publicConfig`**（v1 取自平台开通结果）：
 *
 * | 字段 | 值 | 性质 |
 * |---|---|---|
 * | `endpoint` | `https://preview.example.com` | 发布域名（公开） |
 * | `publishableKey` | `<PUBLISHABLE_KEY>…` | **可公开**密钥，随请求头 `x-wb-webapp-access-key` 发出 |
 * | `resourceId` | `<RESOURCE_ID>` | 资源标识（公开；SDK 构造参数不使用，保留供排查/后续接入） |
 *
 * 三条铁律（由 `cloud.test.ts` 的源码守卫钉死）：
 * 1. **只此一处**：`<PUBLISHABLE_KEY>` 字面量不得出现在其它任何源码文件里（散落 = 换环境时漏改一处）；
 * 2. **不得推导**：绝不从 `window.location` / `import.meta.env` / 任何相对路径拼出
 *    `endpoint` 与 `publishableKey`（拼出来的值在 preview 域上是错的，而错得**看不出来**）；
 * 3. **长期密钥永不进前端**：本模块只允许出现 `<PUBLISHABLE_KEY>` 这一种凭据形态，
 *    不得出现 `secret` / 服务端 token 之类的字段。
 *
 * ## 延迟构造
 *
 * 客户端**不在模块加载时构造**（`demo` 模式下整条云端链路必须零副作用，否则本地
 * 与 CI 会出现"莫名其妙要联网"的行为）；只有第一次真正调用云端能力时才 lazy 构造。
 */
import { createWorkBuddyCloud, type WorkBuddyCloudClient } from '@example/cloud-sdk';
import { isCloud } from '@/lib/mode';

/** 平台 `publicConfig` 的逐字快照（唯一来源，禁止在别处再写一份）。 */
export const PUBLIC_CONFIG = {
  /** 云端数据面基址（发布域名）。 */
  endpoint: 'https://preview.example.com',
  /** 可公开密钥（请求头 `x-wb-webapp-access-key`）。**不含任何服务端密钥**。 */
  publishableKey: '<PUBLISHABLE_KEY>',
  /** 资源标识（公开）。 */
  resourceId: '<RESOURCE_ID>',
} as const;

/**
 * SDK 四个模块（auth / database / storage / llm）统一使用的路径前缀。
 * 由 `createWorkBuddyCloud({ fetch })` 注入的自定义 fetch 一次性改写，无需逐点补丁。
 */
const CLOUD_PATH_PATTERN = /\/\.cloud(?=\/|\?|#|$)/;
/** 同源 EdgeOne Pages 云函数的前缀（见 `cloud-functions/api/cloud/[[default]].js`）。 */
const PROXY_PATH_PREFIX = '/api/cloud';

/** `fetch` 首参允许的全部形态（与 `typeof globalThis.fetch` 的首参一致）。 */
export type CloudFetchInput = string | URL | Request;

/** 纯字符串改写：只替换第一个 `/.cloud` 路径段，其余原样返回。 */
function rewriteCloudPathString(raw: string): string {
  return raw.replace(CLOUD_PATH_PATTERN, PROXY_PATH_PREFIX);
}

/**
 * 把 SDK 的 `/.cloud/**` 请求改写到同源云函数 `/api/cloud/**`（纯函数，零 IO）。
 *
 * 三种输入形态同形返回：string → string；URL → string；Request → 新的 Request
 * （用 `new Request(newUrl, request)` 保留 method / body / headers）。
 * 非 `/.cloud/` 路径原样返回（Request 直接返回原实例，不做无谓复制）。
 */
export function rewriteCloudProxyUrl(input: CloudFetchInput): CloudFetchInput {
  if (typeof input === 'string') {
    return rewriteCloudPathString(input);
  }
  if (input instanceof URL) {
    return rewriteCloudPathString(input.href);
  }
  const rewrittenUrl = rewriteCloudPathString(input.url);
  return rewrittenUrl === input.url ? input : new Request(rewrittenUrl, input);
}

/**
 * 是否运行在外网正式域名（apex 或其子域）。
 *
 * 内部地址 `preview.example.com` 与 demo / 测试（无 `window`）一律返回
 * false：前者平台公钥放行其 Origin，直连平台云即可；后者不应有任何云端副作用。
 */
export function isOfficialDomain(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = window.location.hostname;
  return hostname === 'app.example.com' || hostname.endsWith('.app.example.com');
}

/**
 * 正式域名专用 fetch：把 SDK 发往同源 `/.cloud/**` 的请求改写到 `/api/cloud/**`。
 * 云函数侧再以服务端身份转发到平台云（不带浏览器 Origin，避开 Origin 白名单）。
 */
function createCloudProxyFetch(): typeof globalThis.fetch {
  return (input, init) => globalThis.fetch(rewriteCloudProxyUrl(input), init);
}

/** 云端客户端尚未就绪（未配置 / 非 cloud 模式）。 */
export class CloudUnavailableError extends Error {
  constructor(reason: string) {
    super(`[cloud] 云端不可用：${reason}`);
    this.name = 'CloudUnavailableError';
  }
}

let client: WorkBuddyCloudClient | null = null;

/**
 * 取云端客户端单例（lazy）。
 *
 * ⚠️ 只在 `cloud` 模式下可用。`demo` 模式下调用它一律抛错 —— 本地与 CI **不许**有
 * 任何隐式的云端请求（Auth 在 localhost 本来也不可用，静默失败比报错更难查）。
 */
export function getCloudClient(): WorkBuddyCloudClient {
  if (!isCloud()) {
    throw new CloudUnavailableError('当前为 demo 模式；本地与 CI 一律不联网（见 src/lib/mode.ts）');
  }
  if (!PUBLIC_CONFIG.publishableKey || !PUBLIC_CONFIG.endpoint) {
    throw new CloudUnavailableError('publicConfig 缺失 endpoint / publishableKey');
  }
  if (isOfficialDomain()) {
    // 正式域名：走同源 EdgeOne 云函数代理。浏览器不再直连平台云（跨域预检会被
    // 平台 Origin 白名单拒绝），四个云能力模块由同一个自定义 fetch 统一改写路径。
    client ??= createWorkBuddyCloud({
      endpoint: window.location.origin,
      publishableKey: PUBLIC_CONFIG.publishableKey,
      fetch: createCloudProxyFetch(),
    });
  } else {
    // 内部地址 / demo：维持原有直连行为（平台公钥放行内部域名 Origin）。
    client ??= createWorkBuddyCloud({
      endpoint: PUBLIC_CONFIG.endpoint,
      publishableKey: PUBLIC_CONFIG.publishableKey,
    });
  }
  return client;
}

/**
 * 是否已有已构造的客户端实例（**只用于测试与诊断**，不参与任何业务分支）。
 *
 * 存在的理由：测试要断言"demo 模式下没有把客户端构造出来"（零副作用），
 * 而这无法从行为上观察。
 */
export function hasCloudClient(): boolean {
  return client !== null;
}

/** 仅供测试：丢弃单例，避免用例之间互相污染（生产代码不得调用）。 */
export function __resetCloudClientForTest(): void {
  client = null;
}
