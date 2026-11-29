-- ══════════════════════════════════════════════════════════════════════════════
-- Acme Auth Demo · V6 云端**建表**定义（唯一一处 `CREATE TABLE`）
-- 产出片：V6-T9（数据隔离验收 · 数据库层）· 文档依据：`docs/…-architecture.md` §14
--
-- ⛔ **它与 `db/v6-rls.sql` 职责严格分开，两者不要互相搬东西**：
--    | 文件 | 管什么 | 不管什么 |
--    |---|---|---|
--    | **本文件 `v6-schema.sql`** | **只建表**（`CREATE TABLE` / 索引） | 不写 policy、不写函数、不 enable RLS |
--    | `db/v6-rls.sql` | 隔离边界：`ENABLE RLS` / `CREATE POLICY` / `CREATE FUNCTION` | **不得出现 `CREATE TABLE`**（该文件 D3 守卫钉着） |
--    `db/verify-t9.mjs` 的 D 段**只读 `v6-rls.sql`**（`ORBIT_T9_DDL` 默认值），
--    所以"隔离定义"仍在那一个文件里；本文件是把"表从哪来"这件事**补上并说清**。
--
-- ══════════════════════════════════════════════════════════════════════════════
--
-- ## 🔒 版本前提（L181 · v3 钉死）：**最低 PostgreSQL 13**
--
-- 本文件是 6 个 SQL 的**执行链第 1 个**（见 `<workspace>/docs/cloud-migration-checklist.md` 附录 C-2 五·2），
-- 版本前提因此写在这里，后面几个文件头只**指向本段**，不各写一份（两份必然漂）。
--
-- **为什么是 13**：`db/*.sql` 共 8 处调用 `gen_random_uuid()`（v6-rls 3 / v7-rls 4 /
-- v7-rollback 1），用于生成 `org_` / `mem_` / `uev_` / `aud_` 前缀主键。该函数自
-- **PostgreSQL 13 起进入核心**，不再需要 `pgcrypto` 扩展；≤ 12 才需要扩展。
--
-- **真库实测（v3，`<APP_ID>`）**：
--   `current_setting('server_version')` = **17.11**；
--   `select gen_random_uuid()` 直接返回合法 UUID（实测探针通过）；
--   `select count(*) from pg_extension where extname='pgcrypto'` = **0**。
-- ⇒ 目标库远高于下限，且**没装 pgcrypto 也能跑**，内置函数这条路径已被实证。
--
-- ⛔ **因此本仓库不写 `create extension if not exists pgcrypto;`**：
--    ① 目标库 17.11 用不上，写了只是无用 DDL；
--    ② 托管 Postgres 上 `CREATE EXTENSION` 常受白名单/权限限制，写了反而可能让
--       整份脚本在第 1 条就中断；
--    ③ 它属于"环境准备"，不是"应用 schema"，混进 schema 文件会把两件事绑在一起。
--    ⇒ 若将来真迁到 **PG ≤ 12 的自建库**，由运维在**建库阶段**单独执行那一条，
--      再回来按 6 个 SQL 的顺序重放；**不要**把它加进这些文件。
--    ⇒ 迁移到自建库前的检查清单：`select current_setting('server_version');`
--       ≥ 13 才继续；否则先按上面处理，别让 `gen_random_uuid()` 在半路报 `42883`。
--
-- ## ⛔ 为什么会出现这个文件（一段被实测推翻的假设，必须写下来）
--
-- `v6-rls.sql` 原本写着「**V6 是零迁移：表已由平台侧建好**，本文件只定义隔离、不建表」。
-- **这个前提在云端是不成立的** —— v1 用真普通用户会话做**只读对象盘点**，实测：
--
--     [表]   public.orgs                → ❌ PGRST205（schema cache 里没有这张表）
--     [表]   public.memberships         → ❌ PGRST205
--     [表]   public.consent_records     → ❌ PGRST205
--     [表]   public.mail_send_records   → ❌ PGRST205
--     [函数] admin_list_orgs() 等 4 个   → ❌ PGRST202（schema cache 里没有这个函数）
--
-- 也就是说：**云端 0 张表**。后果有两层，都要记住：
--   1. `v6-rls.sql` 那份"隔离的最终边界"**当时没有任何落点** —— 表不存在时
--      `create policy … on public.xxx` 必然失败，整份文件跑不上去。
--   2. **C4/C5/C6 那三条"报错或 0 行"的 PASS 含金量为 0**：它们报的是
--      `PGRST202`（函数不存在），**不是**"函数存在但被 RLS 拒绝"。
--      ⇒ 修好之后必须复验成 **`42501`**（权限拒绝），那才是隔离证据。
--
-- 所以本文件是**补上缺的那一步**，不是把脚本越界成迁移器：
-- **验收脚本 `db/verify-t9.mjs` 永远只验不建（零 DDL）**，建表是**独立的一次性 setup**。
--
-- ## 执行方式（官方指定路径）
--
-- 官方 `references/database/management.md` 首句即：「Create the schema an app needs
-- (**tables**, RLS policies, functions) … All of this runs through the built-in MCP tools」，
-- 且把 `CREATE TABLE` / `CREATE FUNCTION` / `CREATE POLICY` / `DROP POLICY IF EXISTS`
-- 明确列为 **Safe (no confirmation)**。
-- ⇒ 本文件用 `workbuddy_cloudservice_db_exec_sql`（`applicationId` = 部署的那个 App）
--   **逐条 apply**；`mode: "migrate"` 用于 DDL。**一次调用只发一条语句**。
-- ⇒ 它不是"脚本偷偷建库"，而是**官方指定的应用初始化路径**。
--
-- ## 幂等
--
-- 全部 `create table if not exists` / `create index if not exists` —— 可重复执行。
--
-- ## 列从哪来（不许只信反向工程，所以逐条给出处）
--
-- 下列列**全部**来自 `src/` 的**实际读写**（不是猜的），来源逐条标注：
--
--   · `orgs`              ← `src/lib/session.ts:174-184`（`select('*')`）、
--                            `src/services/releaseService.ts:70,100`（`settings` 读写）、
--                            `src/lib/adminData.ts:146,170`（`plan` / `settings` 写）、
--                            `db/v6-rls.sql` 的 `admin_*`（`last_active_at` / `trial_ends_at` / `created_at`）
--   · `memberships`       ← `src/lib/session.ts:101-110`（行形状）、`src/services/membershipService.ts:275-294`
--   · `consent_records`   ← `src/services/consentService.ts:75-86`（行形状）、`:252-260`（写 payload）
--   · `mail_send_records` ← `src/services/consentService.ts:456-465`（写 payload）
--   · `platform_admins`   ← `db/v6-rls.sql` 的 6 个函数的自证子查询（`a.user_id = auth.uid()`）
--
-- ⚠️ **一处已知的文档漂移（我是"停下报"而不是"随手挑一个"，此处如实记录）**：
--    到期列在本仓有**三个名字**：
--      `db/v6-rls.sql`（4 处）+ `src/services/adminService.ts:345` → **`trial_ends_at`**
--      `docs/…-architecture.md` §14 → `expires_at`（散文表述）
--      `docs/design-c1-c2-cloudbackend.md` → `orgs.plan_expires_at`（**已被 §14 取代的早期设计**）
--    本文件取 **`trial_ends_at`**：因为**两份可执行的来源（RLS 函数 + 前端代码）一致**，
--    而另外两个是散文/已取代文档。**若要让文档与库重新对齐，那是 docs 侧的动作，不在本片。**
--
-- ## ⛔ 本片**不**建的几张表（不是忘了，是刻意划出去）
--
-- 6 个函数里还引用了 `usage_events`（`admin_org_stats` / `admin_list_usage_events`）、
-- `order_states`（`admin_list_orders`，**它是视图不是表**）、`admin_audit_log`（`admin_apply_action` 写）。
-- §14 判断 3 / 判断 5 另外点名了 `profiles` / `billing_adjustments`。
-- 它们归属 **T6（用量与计费台账）** 那一片，本片只建 **T9 验收真正需要**的 5 张。
--
-- ⚠️ **必须说清的后果**：因此这 6 个函数对**真管理员**暂时跑不通（会报 `42P01` 表不存在）。
--    但对**普通用户**它们**照样给出正确的拒绝** —— 因为每个函数都是
--    「**先自证 `platform_admins`、后查任何业务表**」，而 `platform_admins` **存在且为空**
--    ⇒ 自证必然失败 ⇒ 在碰到任何缺失的表之前就 `raise exception … 42501`。
--    **这正是收紧后的 C4~C8 要的证据**（`42501`，而不是 `PGRST202`）。
-- ══════════════════════════════════════════════════════════════════════════════


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 1 节 · 前端**直读**的四张表
-- ──────────────────────────────────────────────────────────────────────────────
-- 「前端直读」= `src/` 里出现 `.from('<表>')` 的表。全仓**只有这四张**，
-- 由 `db/verify-t9.mjs` 的 **D1** 复核（代码直读集合 ↔ `v6-rls.sql` 第 1 节的表集合必须相等）。
--
-- ## 两条贯穿四张表的约定（写错会在**运行期**才炸）
--
-- 1. **`owner_id` 一律 `text`，且 `default auth.uid()`** —— `auth.uid()` 返回 `text` 不是 `uuid`
--    （§14 判断 8 第 2 点）。**前端一个字节都不许传** 它：写入路径不含 `owner_id`，
--    由这个列默认值注入（§14 判断 8 第 1 点）。`DEFAULT auth.uid()` 在
--    `security definer` 函数里同样生效（`auth.uid()` 取的是**会话**，不是执行角色）。
-- 2. **`NOT NULL` 是安全特性**：未认证会话里 `auth.uid()` 为 NULL ⇒ 插入直接被
--    非空约束挡下 ⇒ **匿名者不能凭空写行**。这是"没有会话就写不进"的第一道闸。
--
-- ⚠️ **`updated_at` 刻意没有触发器**：它是**只读展示**字段
--    （代码里的用法是 `updated_at || created_at` 兜底，见 `session.ts:141`），
--    本片不引入触发器去自动维护它 —— 不想让"值是不是最新的"变成一个没人验证的承诺。
--    真需要自动维护时，那是单独一片的事。

-- ── 1.1 orgs：组织。**没有 `org_id` 列** —— 它自己就是组织 ───────────────────
create table if not exists public.orgs (
  id             text        primary key,
  name           text        not null,
  -- 与 `PlanId`（`types/tenant.ts:139`：'free' | 'starter' | 'growth'）同位。
  -- 刻意**不加 CHECK**：档位是产品口径，改档位不该要求一次 DDL。
  plan           text        not null default 'free',
  owner_id       text        not null default auth.uid(),
  -- `ReleaseChannel`（`releaseService.ts`）与微信绑定状态（`wechatBindingService.ts`）
  -- 都**塞在这一列里**（§14 判断 3：非关系型偏好不建新表）。
  settings       jsonb       not null default '{}'::jsonb,
  -- 下面两列只被 `db/v6-rls.sql` 的 `admin_*` 函数读/写，前端不碰。
  last_active_at timestamptz,
  trial_ends_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- ── 1.2 memberships：组织 ↔ 用户。**RLS 的锚点就在这里** ─────────────────────
-- 它是隔离的**轴**：`orgs_select_member` 等 policy 都靠它的子查询命中。
create table if not exists public.memberships (
  id           text        primary key,
  org_id       text        not null,
  owner_id     text        not null default auth.uid(),
  -- 与 `MemberRole`（`types/tenant.ts:70`：'owner' | 'admin' | 'member'）**同一套词**，
  -- 绝不新造第二套角色词。默认 `'member'` = **最小权限**。
  role         text        not null default 'member',
  email        text,
  -- 我方存的登录联系方式，**不是平台身份的真相源**（平台侧能否改绑另行处理）。
  -- 它只回答"这个成员登记的是什么手机号"，不参与 auth 身份判定 / RLS 锚点。
  phone        text,
  display_name text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ── 1.3 consent_records：营销同意。**追加式：只插不改不删** ──────────────────
-- "撤回同意" = **再插一条 `granted = false`**，不是改旧行。
-- ⚠️ "只追加"这件事由 `v6-rls.sql` **不定义 UPDATE / DELETE policy** 来保证
--    （结构上唯一可能），**不是**由本文件的列定义保证的 —— 别在这里找那条约束。
create table if not exists public.consent_records (
  id             text        primary key,
  org_id         text        not null,
  owner_id       text        not null default auth.uid(),
  kind           text        not null,          -- 目前只写 'marketing_email'
  granted        boolean     not null,
  -- 与 `created_at` 并存不是冗余：同毫秒连写两条（勾选后立刻撤回）时，
  -- 折叠流水要用 `occurred_at` 排序、`created_at` 做第二键（`consentService.ts:135-151`）。
  occurred_at    timestamptz not null default now(),
  source         text        not null,          -- 'register' | 'profile' | 'email_link'
  policy_version text,                          -- `MARKETING_POLICY_VERSION`，全仓只有一处定义
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- ── 1.4 mail_send_records：营销外发留痕。同样**只追加** ──────────────────────
-- 留痕是"发过什么"的证据 ⇒ `v6-rls.sql` 不给 UPDATE/DELETE policy，
-- 否则等于**允许事后把证据改掉**。
create table if not exists public.mail_send_records (
  id                text        primary key,
  org_id            text        not null,
  owner_id          text        not null default auth.uid(),
  campaign_id       text,
  recipient_user_id text,
  -- 指向当初那条 `granted: true` 的同意记录（可举证的关键一环）。
  consent_record_id text,
  status            text        not null,
  occurred_at       timestamptz not null default now(),
  failure_reason    text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2 节 · 索引：**只为 RLS 子查询的查找路径**而建，不做多余优化
-- ──────────────────────────────────────────────────────────────────────────────
-- 为什么这两条不是"顺手加的"：
--   `orgs_select_member` 的 policy 体是
--       `id in (select m.org_id from public.memberships m where m.owner_id = auth.uid())`
--   —— 它**在每次读 `orgs` 时都执行**。`memberships.owner_id` 上没索引 = 每次都全表扫；
--   `memberships` 会随成员数增长，所以这两条索引是**隔离设计成立的前提之一**，不是调优。
-- （其余表的过滤列暂不加：没有实测过收益就不加索引 —— 不想留一批没人验证的索引。）
create index if not exists memberships_owner_id_idx on public.memberships (owner_id);
create index if not exists memberships_org_id_idx   on public.memberships (org_id);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 3 节 · platform_admins：**平台管理员身份表**（跨租户能力的唯一钥匙）
-- ──────────────────────────────────────────────────────────────────────────────
-- 它被 `db/v6-rls.sql` 第 2 节那 5 个 `admin_*` 函数**逐个引用**（自证子查询
-- `select 1 from public.platform_admins a where a.user_id = auth.uid()`）。
--
-- ⛔ **为什么必须建它、而且必须建成【空表】**：
--    `v6-rls.sql` 的函数是 `security definer`（故意绕 RLS）。若这张表**不存在**，
--    函数一被调用会先报 **`42P01`（表不存在）**，而不是 **`42501`（权限拒绝）**。
--    按收紧后的判据，`42P01` **不算**隔离证据 —— 那就又回到了
--    "因为环境没装好 / 因为压根没有"冒充"因为没权限"的老问题。
--    建成**空表**之后：没有任何人是管理员 ⇒ 每个 `admin_*` 调用都必然走到
--    `raise exception 'not_admin' using errcode = '42501'` ⇒ **C4~C8 拿到的是真拒绝**。
--
-- ⛔ **不要往里插任何行。** —— **插一行 = 授予跨租户管理权**：
--    被插进去的那个 `user_id` 立刻能读**全部租户**的 orgs / orders / usage。
--    这是**敏感动作，必须创始人拍板**，任何自动化 / 脚本 / 后续切片都**不得**代劳。
--    本文件只建**空表**，不插数据（连注释掉的 seed 都不留，免得有人顺手解注释）。
--
-- ⚠️ 它的隔离（`ENABLE RLS` + "只许本人读自己那行"）在 `db/v6-rls.sql` 第 3 节 ——
--    按职责分离，policy 不写在本文件里。
create table if not exists public.platform_admins (
  user_id    text        primary key,
  created_at timestamptz not null default now()
);


-- ══════════════════════════════════════════════════════════════════════════════
-- 第 4 节 · 表级 GRANT（**必须与 `v6-rls.sql` 的 policy 一起 apply 完**）
-- ══════════════════════════════════════════════════════════════════════════════
-- PostgREST 走 `authenticated` 角色。只 `enable row level security` 而**不给 GRANT**，
-- 连"被 policy 过滤"的机会都没有（直接 `42501`）—— 那是另一种错。
--
-- ⛔ 这里给的是**表级** `select/insert/update/delete`，**不是**"允许这四种操作"：
--    真正的边界是 `v6-rls.sql` 的 policy（**RLS 默认拒绝**：没有对应 policy 的操作一律挡下，
--    "跨租户写"因此不需要额外拦 —— 它没有可用的 policy）。
--    所以**建完表但还没 apply policy 的那段时间里，不要把它当成可用状态**。
-- ⚠️ 授给 `authenticated, anon` **两个角色** —— **这是官方的约定**，不是我多给：
--    官方 `database/management.md` 原文「Grant to `authenticated, anon` together unless you
--    specifically want to lock anonymous callers out」，并点明只授 `authenticated` 会让匿名
--    会话的写入报出**形似 RLS 失效的 `42501`**。本批 C4~C8 读的正是 `42501` 这个信号 ——
--    信号被污染，判读就会错。
--    ⛔ 这不放宽任何边界：**RLS 默认拒绝**，而 policy 全走 `auth.uid()`；
--       `anon` 的 `auth.uid()` 是 **NULL** ⇒ owner 条件恒不成立 ⇒ 一行读不到、一行写不进。
grant select, insert, update, delete on public.orgs              to authenticated, anon;
grant select, insert, update, delete on public.memberships       to authenticated, anon;
grant select, insert, update, delete on public.consent_records   to authenticated, anon;
grant select, insert, update, delete on public.mail_send_records to authenticated, anon;
-- `platform_admins`：**只给 `authenticated` 的 select，且刻意不给 `anon`**。
-- 两条理由，都是"更紧"的方向：
--   ① 写它 = **授予管理员**，所以不能存在任何"客户端可写"的路径（无 INSERT/UPDATE/DELETE）；
--   ② 它是**管理员名单**，连"谁能读"都要收窄 —— 官方"Server-only"形态同款思路：
--      不给 `anon` 任何权限，匿名者连"尝试"的机会都没有（少一个角色 = 少一个面）。
-- ⚠️ 所以这里**故意与上面四张表不一致** —— 是刻意收窄，不是漏改。
grant select on public.platform_admins to authenticated;


-- ══════════════════════════════════════════════════════════════════════════════
-- 对照表：本文件每张表 → 它服务哪条验收
-- ══════════════════════════════════════════════════════════════════════════════
-- | 表 | 服务哪条验收 | 空表状态是否够用 |
-- |---|---|---|
-- | `orgs` | P1（`register_org_with_owner` 真建成 1 行）、C2（A 读 B 的组织 → 0 行） | ✅ 够（P1 自己会建行） |
-- | `memberships` | **P1**（第一条 membership + `owner_id == userId`）、**C1**、**C3** | ✅ 够 |
-- | `consent_records` | 注册链路（`appendConsent`）+ C11 的"无新行"复核 | ✅ 够 |
-- | `mail_send_records` | 外发留痕 + C11 的"无新行"复核 | ✅ 够 |
-- | `platform_admins` | **C4~C8**（身份自证 ⇒ `42501`）、C7 | ⛔ **必须是空的**（见第 3 节） |
--
-- ⛔ 本文件**不定义"谁能看到什么"** —— 那是 `db/v6-rls.sql` 的事。
--    两份文件合起来才构成完整的边界：**表 + GRANT + RLS + policy + 函数**。
