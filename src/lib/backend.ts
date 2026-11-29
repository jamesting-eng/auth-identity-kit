/**
 * 数据存取抽象层（T-CB01 仓储基座）。
 *
 * - DataBackend<T>：统一的 CRUD 接口，未来可由 LocalBackend 平滑切换到 CloudBackend，
 *   各 store 仅依赖该接口，不关心底层实现。
 * - LocalBackend<T>：基于独立 localStorage 命名空间 `orbitcb:<collection>` 的本地实现，
 *   与现有 zustand persist（前缀 `orbit:`）完全隔离，互不干扰。
 * - createBackend<T>：工厂函数。**V6-T1 起按运行模式分流，且每次操作重新解析**
 *   （见文末「模式解析」一节）—— 不再是"模块加载时固化 LocalBackend"。
 *
 * C2 修复（见 docs/c1-c2-refactor-spec.md）：
 *   旧实现 create/update/remove 都是 `readAll() → 改内存 → writeAll()`，且整个集合存为
 *   单个 localStorage JSON 数组，并发时后者覆盖前者 → 静默丢数据；writeAll 还用
 *   `catch {}` 把写入失败（隐私模式/配额/序列化）吞掉，完全无感知。
 *   现改为**每集合写入串行化**（enqueueWrite 队列），保证 read→改→write 在同一微任务链
 *   内完成；writeAll 不再静默吞异常，失败经调用方（syncToRepo）上报。
 */
import dayjs from 'dayjs';
import type { BaseDoc } from '@/types/tenant';
import { withBase } from '@/types/tenant';
import { isCloud } from '@/lib/mode';

/** 本地仓储命名空间前缀，与 zustand persist 的 `orbit:` 严格区分。 */
const LOCAL_PREFIX = 'orbitcb:';

/**
 * 每集合写入串行化队列：key = `orbitcb:<collection>`。
 * 保证同一集合的 read→mutate→write 互不交错，杜绝并发批量写"只有最后一个生效"。
 */
const writeQueues = new Map<string, Promise<void>>();

/** 统一数据存取接口。所有方法按 orgId 做租户隔离。 */
export interface DataBackend<T extends BaseDoc> {
  list(orgId: string, query?: Partial<T>): Promise<T[]>;
  get(orgId: string, id: string): Promise<T | null>;
  create(orgId: string, data: Omit<T, 'id' | 'orgId' | 'createdAt' | 'updatedAt'> & Partial<BaseDoc>): Promise<T>;
  update(orgId: string, id: string, patch: Partial<T>): Promise<T>;
  remove(orgId: string, id: string): Promise<void>;
}

function matchesQuery<T>(item: T, query?: Partial<T>): boolean {
  if (!query) return true;
  return (Object.keys(query) as (keyof T)[]).every((k) => item[k] === query[k]);
}

/** 基于独立 localStorage 命名空间的本地实现（离线兜底）。 */
export class LocalBackend<T extends BaseDoc> implements DataBackend<T> {
  private readonly key: string;

  constructor(private readonly collection: string) {
    this.key = LOCAL_PREFIX + collection;
  }

  private readAll(): T[] {
    try {
      const raw = window.localStorage.getItem(this.key);
      return raw ? (JSON.parse(raw) as T[]) : [];
    } catch {
      // 仅容错"外部不可控损坏"（localStorage 值被手工改坏/JSON 损坏），
      // 返回空集合而非抛错，避免一次坏数据卡死整个集合读取。
      return [];
    }
  }

  private writeAll(list: T[]): void {
    // C2：不再静默吞异常。写入失败（隐私模式禁用存储 / 配额超限 / 序列化失败）
    // 应让调用方感知，由 syncToRepo 上报，而不是悄悄丢数据。
    window.localStorage.setItem(this.key, JSON.stringify(list));
  }

  /**
   * 串行化一次完整的 read→mutate→write。
   * mutate 直接改并返回新数组（可抛错，如 update 找不到文档，错误会传给调用方）。
   * 队列自身吞掉"推进错误"以保证后续写入仍能被调度，真实失败已由调用方（syncToRepo）捕获。
   */
  private enqueueWrite(mutate: (list: T[]) => T[]): Promise<void> {
    const prev = writeQueues.get(this.key) ?? Promise.resolve();
    const next = prev.then(() => {
      const list = this.readAll();
      this.writeAll(mutate(list));
    });
    writeQueues.set(this.key, next.then(() => undefined, () => undefined));
    return next;
  }

  async list(orgId: string, query?: Partial<T>): Promise<T[]> {
    return this.readAll().filter((d) => d.orgId === orgId && matchesQuery(d, query));
  }

  async get(orgId: string, id: string): Promise<T | null> {
    return this.readAll().find((d) => d.orgId === orgId && d.id === id) ?? null;
  }

  async create(
    orgId: string,
    data: Omit<T, 'id' | 'orgId' | 'createdAt' | 'updatedAt'> & Partial<BaseDoc>,
  ): Promise<T> {
    const doc = withBase(orgId, data) as T;
    await this.enqueueWrite((list) => {
      list.push(doc);
      return list;
    });
    return doc;
  }

  async update(orgId: string, id: string, patch: Partial<T>): Promise<T> {
    let updated: T | null = null;
    await this.enqueueWrite((list) => {
      const idx = list.findIndex((d) => d.orgId === orgId && d.id === id);
      if (idx === -1) {
        throw new Error(`[LocalBackend] 未找到文档 ${this.collection}/${id} (org=${orgId})`);
      }
      updated = { ...list[idx], ...patch, updatedAt: dayjs().toISOString() } as T;
      list[idx] = updated;
      return list;
    });
    if (!updated) {
      // enqueueWrite 成功但未写入（理论上不会到这，update 找不到时上面已抛）
      throw new Error(`[LocalBackend] 更新后未取到文档 ${this.collection}/${id} (org=${orgId})`);
    }
    return updated;
  }

  async remove(orgId: string, id: string): Promise<void> {
    await this.enqueueWrite((list) =>
      list.filter((d) => !(d.orgId === orgId && d.id === id)),
    );
  }
}

/**
 * 云端后端未接入（V6-T1 的**故意**行为，不是偷懒）。
 *
 * ## 为什么宁可直接报错，也不回退 LocalBackend
 *
 * `docs/design-c1-c2-cloudbackend.md` 把这条列为**陷阱一**：若云端模式下静默使用本地仓储，
 * 症状不是报错，而是"**写入看似成功、重启后数据消失**"，或者更糟 ——
 * 登录后读到的是**本机演示数据**，于是"真实注册"被做成了假的。
 * **静默降级比报错难查一个数量级**，所以这里选择响亮地失败。
 *
 * `src/lib/backend.test.ts` 有断言钉住这一条：cloud 模式下 `getRepo(...)` **不得**
 * 返回 `LocalBackend`（必须抛本错误）。若有人日后为图省事把它改成"回退本地"，
 * 那条断言立刻红。
 */
export class CloudBackendUnavailableError extends Error {
  constructor(collection: string) {
    super(
      `[CloudBackend] 集合 ${collection} 尚无云端实现：当前为 cloud 模式，但仓储层仍未接入云端数据库。` +
        '为避免"静默使用本地数据"，这里直接报错而非回退 LocalBackend。' +
        '（V6 批次的云端读写目前只经服务层：session / otpService / registrationService / adminService / usageService / consentService。）',
    );
    this.name = 'CloudBackendUnavailableError';
  }
}

/**
 * 云端后端工厂（**尚未实现**，故意抛错）。
 *
 * 这里就是 C1 文档预留的接入点。真要实现时，它应包装
 * `WorkBuddyCloudClient.database.from(collection)`（PostgREST 风格），并且：
 *   - 过滤/写入只用 `org_id`（单一隔离轴），**绝不手传 `owner_id`**（由数据库默认值注入）；
 *   - 不做本地缓存兜底 —— 读失败就报错。
 */
function createCloudBackend<T extends BaseDoc>(collection: string): DataBackend<T> {
  throw new CloudBackendUnavailableError(collection);
}

/**
 * 模式感知的仓储代理：**每个方法调用时**才决定用哪个后端。
 *
 * ## 它修的是哪个坑
 *
 * `src/repositories/*.ts` 里全部是**模块级单例**：
 * ```ts
 * export const projectsRepo = getRepo<ProjectDoc>('projects');   // ← 模块加载时求值
 * ```
 * 若 `getRepo` 在模块加载时把后端**固化**成 LocalBackend，那么"登录后切到云端"永远不生效
 * （C1 文档 §1.10 基线 #10 的陷阱一）。把解析下沉到**每次调用**后，即使后端实例被模块级
 * 单例持有，读写的落点仍随当前模式解析 —— 这才是"调用时解析"的可执行含义。
 *
 * 实例按模式**各自复用**（同一模式下不重复 new），避免无谓分配；但**不缓存"用了哪个模式"**。
 */
class ModeAwareBackend<T extends BaseDoc> implements DataBackend<T> {
  private localBackend?: LocalBackend<T>;
  private cloudBackend?: DataBackend<T>;

  constructor(private readonly collection: string) {}

  /** 每次调用都重新问一次模式（不缓存判定结果）。 */
  private target(): DataBackend<T> {
    if (isCloud()) {
      return (this.cloudBackend ??= createCloudBackend<T>(this.collection));
    }
    return (this.localBackend ??= new LocalBackend<T>(this.collection));
  }

  list(orgId: string, query?: Partial<T>): Promise<T[]> {
    return this.target().list(orgId, query);
  }

  get(orgId: string, id: string): Promise<T | null> {
    return this.target().get(orgId, id);
  }

  create(
    orgId: string,
    data: Omit<T, 'id' | 'orgId' | 'createdAt' | 'updatedAt'> & Partial<BaseDoc>,
  ): Promise<T> {
    return this.target().create(orgId, data);
  }

  update(orgId: string, id: string, patch: Partial<T>): Promise<T> {
    return this.target().update(orgId, id, patch);
  }

  remove(orgId: string, id: string): Promise<void> {
    return this.target().remove(orgId, id);
  }
}

/**
 * 仓储工厂：按**当前运行模式**返回后端，且**每次操作重新解析**（见 `ModeAwareBackend`）。
 *
 * - `demo` → `LocalBackend`（`orbitcb:<collection>`，orgId 分区，隔离不放松）；
 * - `cloud` → 目前直接抛 `CloudBackendUnavailableError`（**绝不静默回退本地**）。
 *
 * 历史注：T-CB02 的 `TODO` 原本写"当 isCloudConnected() 为 true 时切换"—— 现已改为
 * **不再探测网络**（模式由 `src/lib/mode.ts` 编译期决定，禁止运行时探测）。
 */
export function createBackend<T extends BaseDoc>(collection: string): DataBackend<T> {
  // 后端适配策略见 docs/adr/0004-local-persistence-and-dual-write.md
  return new ModeAwareBackend<T>(collection);
}

