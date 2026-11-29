-- ══════════════════════════════════════════════════════════════════════════════
-- Acme Auth Demo · V6 数据隔离定义（RLS policy + 管理侧安全函数）
-- 产出片：V6-T9（数据隔离验收 · 数据库层）· 文档依据：`docs/…-architecture.md` §14 T9
--
-- ⛔ **隔离的最终边界在此定义。**
--    上云后 RLS 说了算 —— 前端清理只是 UX（§14 T9 ① + 判断 8 第 7 点）。
--
-- 🔒 **版本前提：最低 PostgreSQL 13**（L181）。本文件 3 处调用 `gen_random_uuid()`，
--    权威说明与真库实测证据见 **`db/v6-schema.sql` 文件头「版本前提」段**，此处不重复。
-- ══════════════════════════════════════════════════════════════════════════════
--
-- ## 它为什么落在这里（`orbit-ops/db/`）
--
-- §14 T9 的落点 1 明写「管理侧 RLS policy DDL（**不入 `src/`**）」—— 所以它不能放 `src/`：
-- `isolation.verification.test.ts` 断言 ⑩ 有**机器守卫**，`src/` 里 `CREATE POLICY` /
-- `CREATE TABLE` / `CREATE FUNCTION` 必须零命中（"前端零 DDL"）。
--
-- 但它**必须入库**：这份文件定义的是**本批唯一真正的安全边界**（上云后 RLS 说了算）。
-- 若它只活在某个临时目录里就等于**不可复现** —— 将来没人能回答"边界到底是什么"。
-- 所以它与代码同级入库，代码评审时能被一起 diff。落点由 team-lead 裁定为 `db/`
-- （不是 `docs/`）：`docs/` 是架构侧的地盘，`db/` 归数据库侧。
--
-- ⚠️ **它不会被自动执行**：与构建 / 测试 / 部署**均无关联**（`src/` 里没有任何东西引用它）。
--    要真正生效，必须由**管理侧**在平台控制台 / 服务端迁移里**人工执行一次**。
--    入库的作用是"边界**可复现、可评审、可 diff**"，不是"自动生效"。
--    配套的机器校验：`db/verify-t9.mjs` 的 **D 段**（DDL ↔ 代码不漂移）。
--
-- ## 与 `db/v6-schema.sql` 的职责分离（⚠️ v1 加上，别再合并回去）
--
-- | 文件 | 管什么 | 不管什么 |
-- |---|---|---|
-- | **`db/v6-schema.sql`** | **只建表**：`CREATE TABLE` + 索引 + 表级 `GRANT` | 不写 policy、不写函数、不 `enable RLS` |
-- | **本文件** | 隔离边界：`ENABLE ROW LEVEL SECURITY` / `CREATE POLICY` / `CREATE FUNCTION` | **不得出现 `CREATE TABLE`**（下面 D3 守卫钉着） |
--
-- 理由：本文件被 `db/verify-t9.mjs` 的 D 段逐条解析（D1 表集合 / D2 函数名 / D3 禁建表 /
-- D5 权限成对），它**是"边界定义"而不是"迁移脚本"** —— 一旦允许建表，D1/D3 的语义会被稀释。
-- 建表是**独立的一次性 setup**，落在另一个文件、按官方 MCP 路径逐条 apply。
--
-- ## 执行原则（四条，都有理由）
--
-- 1. **只定义隔离，不建表** —— 本文件只有 `ENABLE ROW LEVEL SECURITY` / `CREATE POLICY`
--    / `CREATE FUNCTION`；**建表在 `db/v6-schema.sql`**。
--    （`db/verify-t9.mjs` 的 **D3** 有守卫：本文件**不得**出现 `CREATE TABLE`。）
--
--    ⛔ **"零迁移：表已由平台侧建好"这个前提，v1 被实测推翻** ——
--    用真普通用户会话做只读对象盘点，云端 **0 张表**（四张直读表**全报 `PGRST205`**）。
--    后果两层，都要记住：
--      · 本文件当时**根本跑不上去**（表不存在 ⇒ `create policy … on public.xxx` 必然失败）；
--      · 那时 C4/C5/C6 的"报错"报的是 **`PGRST202`（函数不存在）**，
--        **不是**"函数存在但被 RLS 拒绝" ⇒ **那三条 PASS 的隔离证据是 0**。
--    ⇒ 缺的那一步由 **`db/v6-schema.sql`** 补上；本文件的边界**一字未改**。
--    ⇒ **apply 顺序：先 `v6-schema.sql`（建表 + GRANT），再本文件（RLS + policy + 函数）。**
--       中间不要停在"有表无 policy"的状态上。
-- 2. **幂等**：`drop policy if exists` + `create or replace function`，可重复执行。
-- 3. **`auth.uid()` 返回 `text`，不是 `uuid`** —— 所以锚点列 `owner_id` 是 `text`，
--    并且本文件**任何地方都不得出现 `auth.uid()::uuid`**（写错的症状是**运行期才炸**）。
-- 4. **默认拒绝**：Postgres 的 RLS 是"未定义 policy 的操作 = 拒绝"。所以"跨租户写"
--    不需要额外拦 —— 它**没有**可用的 policy。
--
-- ## 它对应哪几条负向验收
--
-- 本文件的每一条都有对应的 `db/verify-t9.mjs` 用例，见文件末尾的对照表。
-- ⛔ **验收必须用普通用户会话**：管理员会话跑跨租户读**永远成功**，那不构成证据。
-- ══════════════════════════════════════════════════════════════════════════════


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 0 节 · 前置自检：锚点列的类型必须是 text
-- ──────────────────────────────────────────────────────────────────────────────
-- 这不是"仪式性检查"：`owner_id uuid` 是一个**静默过期**的错误 —— 在建表时看不出问题，
-- 直到真实登录（`auth.uid()` 返回 text）那一刻才炸，而那时前端只能看到"登录后什么都读不到"。
-- 这段 `do $$` 是这条不变量的**机器实现**（对应验收 C9）。
do $$
declare dt text;
begin
  select c.data_type into dt
    from information_schema.columns c
   where c.table_schema = current_schema()
     and c.table_name   = 'memberships'
     and c.column_name  = 'owner_id';

  if dt is null then
    raise exception '[V6-T9] memberships.owner_id 不存在：RLS 的锚点列缺失，隔离无从谈起';
  end if;
  if dt <> 'text' then
    raise exception '[V6-T9] memberships.owner_id 的类型是 %，必须是 text（auth.uid() 返回 text，不是 uuid）', dt;
  end if;
end $$;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 1 节 · 前端**直读**的五张表的 RLS（+ 1.6 建租户的唯一入口函数）
-- ──────────────────────────────────────────────────────────────────────────────
-- 「前端直读」= 代码里出现 `.from('<表>')` 的那些表（全仓只有这五张，可由 `db/verify-t9.mjs`
-- 的 **D1** 复核：代码直读集合 ↔ 本节出现的表集合**必须相等**）：
--     memberships / orgs / consent_records / mail_send_records / terms_acceptances
-- 其余表（台账 / 用量 / 邀请）**不开放直读**，只经服务端函数 —— 少一张可直读的表，
-- 就少一处可能写错 policy 的地方。
--
-- ⚠️ 1.6 的函数**不属于**"直读表"，它只是把"建租户"这个写动作收进数据库的一个事务；
--    D1 的表集合不因它改变（它只碰 `orgs` / `memberships` 这两张已在集合里的表）。


-- ── 1.1 memberships：只能看见自己那一行 ────────────────────────────────────────
alter table public.memberships enable row level security;

drop policy if exists memberships_select_own on public.memberships;
create policy memberships_select_own on public.memberships
  for select
  using (owner_id = auth.uid());

-- 允许改自己的成员行（改显示名之类）。`with check` 与 `using` 都要写：
-- 只写 `using` 的话，UPDATE 可以把 owner_id 改成别人（把自己的行"送"给别人），
-- 那是一次**静默的越权**。
drop policy if exists memberships_update_own on public.memberships;
create policy memberships_update_own on public.memberships
  for update
  using      (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ⛔ **刻意不定义 INSERT policy**（= 客户端不能直插成员行）。
--
-- 为什么这条这么严：`memberships` 就是隔离的**轴**。若允许客户端 INSERT，唯一安全的
-- 写法是 `with check (owner_id = auth.uid() and org_id in (select id from orgs where owner_id = auth.uid()))`
-- —— 即"只能把自己加进自己刚建的组织"。一旦这条写漏了 `org_id` 那一半，**A 就能把自己
-- 加进 B 的组织**，而症状是"什么都没发生"（A 自己看得见、B 也看不出异常）。
--
-- ✅ **已定路线（V6-T9 裁定）**：成员行**只能由服务端函数创建**，**不退回前端直插**。
--    今天的唯一调用者是"注册建租户"：`register_org_with_owner()`（见本文件 1.5）。
--    将来"接受邀请"应走 `accept_invite(token)`（同款 `security definer` + 自证调用者）——
--    前端那侧它今天是**如实拒绝**的（`CLOUD_INVITES_NOT_READY`），所以本路线已经成立。
--
--    改这条的人必须同时满足两条，缺一条就是静默越权：
--      ① 函数**自证调用者**、固定 `search_path`、只写最小列、不接可拼的 SQL 字符串；
--      ② 写进 `memberships.org_id` 的值**必须**来自"调用者自己的组织"，
--         **不能**直接信参数 —— 参数就是攻击面。


-- ── 1.2 orgs：只能看见自己所属的组织 ──────────────────────────────────────────
alter table public.orgs enable row level security;

-- 子查询命中 `memberships` 自己的 policy（只回本人在的那几行）—— 这是**嵌套隔离**：
-- 即使有人给 memberships 的 policy 写宽了，orgs 这条也不会连带泄漏。
drop policy if exists orgs_select_member on public.orgs;
create policy orgs_select_member on public.orgs
  for select
  using (id in (select m.org_id from public.memberships m where m.owner_id = auth.uid()));

-- ⛔ **不定义 INSERT policy**：建组织**也走** `register_org_with_owner()`（见 1.5）。
--
-- 一条 `with check (owner_id = auth.uid())` 本身是安全的（只能建自己的），但它会**多留一个
-- 客户端可写面** —— 多一处将来会被写宽的地方。更硬的理由是**原子性**：建组织与建它的第一条
-- 成员关系必须在**同一个事务**里发生，否则第二步失败就会留下"组织已建、但用户看不到它"的
-- 半成品（这正是 V6-T4 两步 insert 时期的既有痛点，V6-T9 收口时一并消掉）。
--
-- 若将来真要做"登录后新建组织"：走**同一个函数**即可 —— 它不限次数，只限"建的是自己的"。

-- 改组织（改名 / 改套餐）：仅 owner / admin 可改，且不能改到自己不属于的组织。
drop policy if exists orgs_update_admin on public.orgs;
create policy orgs_update_admin on public.orgs
  for update
  using (
    id in (
      select m.org_id from public.memberships m
       where m.owner_id = auth.uid() and m.role in ('owner', 'admin')
    )
  )
  with check (owner_id = auth.uid());

-- ⛔ 不定义 DELETE policy：删组织是**管理侧/服务端**的事（要连带处理台账与审计），
--    不能让浏览器一句话删掉。


-- ── 1.3 consent_records：追加式，**只插不改不删** ─────────────────────────────
alter table public.consent_records enable row level security;

drop policy if exists consent_records_select_own on public.consent_records;
create policy consent_records_select_own on public.consent_records
  for select
  using (owner_id = auth.uid());

-- 撤回同意 = **再插一条 `granted = false`**，而不是改旧行。
-- 所以这里只给 INSERT，**刻意不给 UPDATE / DELETE** —— 这样"追加式"就不是一条
-- 靠自觉维持的纪律，而是**结构上唯一可能**：没有任何客户端路径能改写已写下的同意。
drop policy if exists consent_records_insert_own on public.consent_records;
create policy consent_records_insert_own on public.consent_records
  for insert
  with check (owner_id = auth.uid());


-- ── 1.4 mail_send_records：外发留痕，同样只追加 ───────────────────────────────
alter table public.mail_send_records enable row level security;

drop policy if exists mail_send_records_select_own on public.mail_send_records;
create policy mail_send_records_select_own on public.mail_send_records
  for select
  using (owner_id = auth.uid());

-- 留痕是"发过什么"的证据。允许改，等于允许**事后把证据改掉**。
drop policy if exists mail_send_records_insert_own on public.mail_send_records;
create policy mail_send_records_insert_own on public.mail_send_records
  for insert
  with check (owner_id = auth.uid());


-- ── 1.5 terms_acceptances：服务条款同意（**按用户维度**，不绑组织）────────────
-- 与 consent_records（营销同意、按 org）**不同的两张表**：条款同意按 user_id 记，
-- 组织被删/被移出都不影响同意状态，也不会因此反复弹条款闸口。
-- `user_id` 由列 DEFAULT auth.uid() 注入（前端不传，防替别人"同意"）。
alter table public.terms_acceptances enable row level security;

drop policy if exists terms_acceptances_select_self on public.terms_acceptances;
create policy terms_acceptances_select_self on public.terms_acceptances
  for select
  using (user_id = auth.uid());

drop policy if exists terms_acceptances_insert_self on public.terms_acceptances;
create policy terms_acceptances_insert_self on public.terms_acceptances
  for insert
  with check (user_id = auth.uid());

-- upsert 版本升级触发 ON CONFLICT DO UPDATE，需要 UPDATE 策略；USING + WITH CHECK 都写，
-- 防止把同意记录"送"给别人。
drop policy if exists terms_acceptances_update_self on public.terms_acceptances;
create policy terms_acceptances_update_self on public.terms_acceptances
  for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());


-- ── 1.6 建租户的**唯一入口**：`register_org_with_owner()` ─────────────────────
--
-- 为什么必须有它：注册的"建 org + 建它的第一条 membership"是一个**不可分割的动作**。
-- 客户端直插两张表有两条路，都不合格：
--   · 直插 `memberships` → 见 1.1：写漏 `org_id` 条件就是"A 把自己加进 B 的组织"的静默越权；
--   · 若只允许直插 `orgs`、再让函数补 membership → 又回到"两步调用"，第二步失败会留下
--     **半成品**（组织已建、用户却看不到它）。
-- 所以：**两张表客户端一个字都不写**，改由本函数在**一个事务**里完成两插。
--
-- 自证的口径与第 2 节的管理函数**不同**（这点容易被照抄错）：
--   第 2 节的函数要自证"我是**平台管理员**"（跨租户读）；本函数只要自证
--   "我**是一个已认证的真实用户**"—— 因为它只建**自己的**组织，
--   跨租户能力一点都没有。它不需要 `platform_admins`。
create or replace function public.register_org_with_owner(
  p_org_name     text,
  p_display_name text default null,
  p_email        text default null,
  p_phone        text default null
)
returns table (org_id text, membership_id text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  -- 主键由**函数**生成（前端不传 id）：这样前端就少掉一处"能指定别人 id"的口子。
  -- `gen_random_uuid()` 是 PostgreSQL 13+ 的内置函数（L181 已钉死最低版本，
  -- 权威说明 / 真库实测 17.11 / 为何不写 create extension 见 `db/v6-schema.sql` 文件头）。
  new_org_id text := 'org_' || replace(gen_random_uuid()::text, '-', '');
  new_mem_id text := 'mem_' || replace(gen_random_uuid()::text, '-', '');
begin
  -- ① 自证：必须是**已认证会话**。注册时刚验完 OTP，会话已建立；
  --    没有会话就不该能建租户（否则匿名者能凭空造组织，把表当免费存储用）。
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  -- 参数校验：组织名是必填的（空名字的组织在后台列表里无法辨认）。
  if p_org_name is null or length(btrim(p_org_name)) = 0 then
    raise exception 'org_name_required' using errcode = '22023';
  end if;

  -- ② 建组织。⚠️ **不传 `owner_id`**：由列默认值 `DEFAULT auth.uid()` 注入（§14 判断 8 第 1 点）。
  insert into public.orgs (id, name, plan)
  values (new_org_id, btrim(p_org_name), 'free');

  -- ③ 建第一条成员关系（owner）。同样**不传 `owner_id`**。
  --    `org_id` 用的是**刚建出来的** `new_org_id`（局部变量），**不是**任何来自外面的值 ——
  --    这一行就是"A 不可能把自己加进 B 的组织"的**结构性**保证（它连 b 的 id 都拿不到）。
  --    `p_email` / `p_phone` 是**我方存的登录联系方式**（不是平台身份真相源），
  --    分别落 memberships 的 email / phone；手机号注册只传 p_phone（p_email 走默认 null）。
  insert into public.memberships (id, org_id, role, email, phone, display_name)
  values (new_mem_id, new_org_id, 'owner', p_email, p_phone, p_display_name);

  return query select new_org_id, new_mem_id;
end $$;

-- 权限收口：与第 2 节的函数同款 —— 不给 PUBLIC，只给已认证用户。
revoke all on function public.register_org_with_owner(text, text, text, text) from public;
grant execute on function public.register_org_with_owner(text, text, text, text) to authenticated;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2 节 · 管理侧安全函数（跨租户读的**唯一合法通道**，ADR-0052）
-- ──────────────────────────────────────────────────────────────────────────────
-- ⛔ **`security definer` 是本文件存在的理由，也是本仓唯一允许出现它的地方**
--    （S / D 守卫会数：`src/` 里 `CREATE FUNCTION` 必须零命中，本文件外不得再有提权函数）。
--    `security definer` = **故意绕开 RLS 的提权后门** —— 平台明令只有它能跨租户读。
--    典型错误模式是【静默越权】，常规质量手段发现不了。因此每个函数都必须做到四条，
--    缺一条就是【静默越权】；⚠️ 这四条不是"风格"，是**这个后门唯一的锁**：
--   ① 先**自证调用者**（不是管理员就报错/空集）；
--   ② 固定 `search_path`（不固定 = search_path 注入）；
--   ③ 只 `SELECT`（写动作独立成函数，见 `admin_apply_action`）；
--   ④ 返回**列白名单**（**不得含 email / owner_id** 这类隐私列）。
--
-- ⚠️ 管理员身份的真相源：本文件用 `public.platform_admins(user_id text primary key)`。
--    它由**管理侧**决定（平台若提供管理员判定能力，只需替换 ② 行那一处子查询）。
--    `user_id` 是 `text` —— 与 `auth.uid()` 同型，**不要**写成 uuid。
--
-- ⚠️ 自证失败一律 `raise exception`（而不是返回空集）：空集会被前端当成"这个组织没有数据"，
--    而报错会被当成"没有权限" —— 前者是**猜**，后者是**事实**。

-- ⛔ **这张表的建表语句在 `db/v6-schema.sql`**（职责分离：本文件不建表），
--    且它**必须是空表** —— **插一行 = 授予跨租户管理权**（被插进去的 `user_id`
--    立刻能读**全部租户**的 orgs / orders / usage），属敏感动作，**等创始人拍板**，
--    任何自动化 / 脚本 / 后续切片都**不得**代劳。
--    它的隔离（`ENABLE RLS` + 只许本人读自己那行）在本文件**第 3 节**。
--
-- ⛔ **为什么它必须存在（否则这一批的 C4~C8 会退回"假证据"）**：
--    这 5 个函数都是`security definer`，一被调用**先自证** `platform_admins`。
--    若该表**不存在**，会先报 **`42P01`（表不存在）**而不是 **`42501`（权限拒绝）**；
--    按收紧后的判据 `42P01` **不算**隔离证据 —— 那就又变成"因为环境没装好"冒充"因为没权限"。
--    建成**空表**后：没人是管理员 ⇒ 必然走到 `raise exception 'not_admin' … 42501`。


-- ── 2.1 admin_list_orgs：看全部组织的**白名单列** ─────────────────────────────
create or replace function public.admin_list_orgs()
returns table (
  id            text,
  name          text,
  plan          text,
  member_count  bigint,
  last_active_at timestamptz,
  trial_ends_at timestamptz,
  created_at    timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  -- ① 调用者自证
  if not exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  -- ④ 列白名单：**只有**这七列。email / owner_id 一个都不返回 ——
  --    后台不需要"谁的邮箱"，而 owner_id 是隔离锚点（拿到它等于拿到跨租户的钥匙）。
  return query
    select o.id,
           o.name,
           o.plan::text,
           (select count(*) from public.memberships m where m.org_id = o.id) as member_count,
           o.last_active_at,
           o.trial_ends_at,
           o.created_at
      from public.orgs o
     order by o.created_at desc;
end $$;


-- ── 2.2 admin_org_stats：单组织聚合 ───────────────────────────────────────────
-- ⚠️ 首个返回列叫 `id`，**不能**叫 `org_id` —— 这是被 PostgreSQL 规则逼出来的，
--    不是命名偏好：`returns table` 会把每个列名变成 OUT 参数，而 IN 参数已经叫
--    `org_id`（这个名字是**冻结契约**：`src/services/adminService.ts:390`
--    按名传参、`adminService.test.ts` 断言 17 钉死它、`verify-t9.mjs:1259` 的 C7
--    也按名传参），两者同名 ⇒ 建函数直接 `42P13 parameter name "org_id" used
--    more than once`。既然入参名动不得，就只能动列名；而列名叫什么无人消费
--    （`orgStats()` 只读 `reports_this_month` / `reportsThisMonth`），
--    于是与 2.1 的 `admin_list_orgs` 取同一约定：首个返回列就叫 `id`。
create or replace function public.admin_org_stats(org_id text)
returns table (
  id              text,
  member_count    bigint,
  used_this_month bigint,
  reports_this_month bigint,
  plan            text,
  trial_ends_at   timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  -- 参数不是任意 SQL 字符串（参数白名单由**类型**保证：text 只当值用，从不拼进语句）
  return query
    select o.id,
           (select count(*) from public.memberships m where m.org_id = o.id),
           (select count(*) from public.usage_events u where u.org_id = o.id and u.occurred_at >= date_trunc('month', now())),
           (select count(*) from public.usage_events u where u.org_id = o.id and u.kind = 'report_generated' and u.occurred_at >= date_trunc('month', now())),
           o.plan::text,
           o.trial_ends_at
      from public.orgs o
     where o.id = admin_org_stats.org_id;
end $$;


-- ── 2.3 admin_list_orders：跨租户读订单 ───────────────────────────────────────
create or replace function public.admin_list_orders()
returns table (
  id         text,
  org_id     text,
  plan       text,
  amount_cents integer,
  status     text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  -- 订单的**当前状态**是台账流水的折叠结果（`foldOrders`）：这里只读流水视图，
  -- 不给任何"改订单状态"的入口 —— 状态从来不是一个可写的字段。
  return query
    select v.id, v.org_id, v.plan, v.amount_cents, v.status, v.created_at
      from public.order_states v
     order by v.created_at desc;
end $$;


-- ── 2.4 admin_list_usage_events：跨租户读用量 ─────────────────────────────────
create or replace function public.admin_list_usage_events()
returns table (
  id          text,
  org_id      text,
  kind        text,
  quantity    bigint,
  occurred_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  return query
    select u.id, u.org_id, u.kind, u.quantity, u.occurred_at
      from public.usage_events u
     order by u.occurred_at desc
     limit 500;
end $$;


-- ── 2.5 admin_apply_action：**唯一的写动作**，必须留审计 ──────────────────────
create or replace function public.admin_apply_action(
  org_id  text,
  action  text,
  reason  text,
  value   text default null
)
returns table (audit_id text, applied_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  new_audit_id text := 'aud_' || replace(gen_random_uuid()::text, '-', '');
  now_ts       timestamptz := now();
begin
  if not exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  -- 原因必填：一个"没写原因的后台操作"事后无法复盘，等于没留痕。
  if reason is null or length(btrim(reason)) = 0 then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  -- 动作白名单：**枚举**，不接受任意字符串（防"前端传什么就执行什么"）。
  if action not in ('set_plan', 'extend_trial', 'status_changed', 'no_go', 'goal_set') then
    raise exception 'invalid_action: %', action using errcode = '22023';
  end if;

  -- 写动作的落地（按 action 分支；此处只示范一处，其余同理补全）。
  if action = 'set_plan' then
    update public.orgs o set plan = value where o.id = admin_apply_action.org_id;
  elsif action = 'extend_trial' then
    update public.orgs o
       set trial_ends_at = coalesce(o.trial_ends_at, now_ts) + make_interval(days => coalesce(value::int, 14))
     where o.id = admin_apply_action.org_id;
  end if;

  -- 审计：**先写审计再返回**。返回的 audit_id 是前端"这条动作已留痕"的唯一凭据。
  insert into public.admin_audit_log(id, actor_user_id, org_id, action, reason, value, occurred_at)
  values (new_audit_id, auth.uid(), admin_apply_action.org_id, action, reason, value, now_ts);

  return query select new_audit_id, now_ts;
end $$;


-- ── 2.6 执行权限：只给已认证用户，且**不给 PUBLIC** ───────────────────────────
-- 不 REVOKE 的话，`security definer` 函数默认对 PUBLIC 可执行 —— 那等于把
-- "提权后门"挂在匿名可调的位置上（函数内部的自证是第二道闸，不该是唯一一道）。
revoke all on function public.admin_list_orgs()                  from public;
revoke all on function public.admin_org_stats(text)               from public;
revoke all on function public.admin_list_orders()                 from public;
revoke all on function public.admin_list_usage_events()           from public;
revoke all on function public.admin_apply_action(text, text, text, text) from public;

grant execute on function public.admin_list_orgs()                  to authenticated;
grant execute on function public.admin_org_stats(text)               to authenticated;
grant execute on function public.admin_list_orders()                 to authenticated;
grant execute on function public.admin_list_usage_events()           to authenticated;
grant execute on function public.admin_apply_action(text, text, text, text) to authenticated;
-- ⚠️ 注意：`grant to authenticated` = **每个登录用户都能调**，拦截完全依赖函数内部的
--    调用者自证。这正是验收 C4~C8 存在的理由：**用普通用户会话去调，必须被拒**。

-- ── 2.6b 匿名收口（v3 L183 补）──────────────────────────────────────
-- ⚠️ 上面 2.6 的 `revoke ... from public` **收不掉平台单独授给 `anon` 的 EXECUTE**
--    （11-13 L177 在真云库实测确认）。v3 真库盘点发现这两个函数仍
--    `anon_exec=true`，已当场收回；这里同步补进纸面，否则**按本文件重放后又会冒出来**。
--    位置放在 2.6 之后：两个函数此时都已创建，不会 42883。
revoke all on function public.admin_list_orders() from anon;
revoke all on function public.register_org_with_owner(text, text, text, text) from anon;
-- `register_org_with_owner` 收 anon **不影响注册**：函数体第一句就是
-- `if auth.uid() is null then raise ... 42501`，前端验码拿到会话后才调它；
-- 匿名调用本来就进不去，收掉的只是「能被按到」这个面。

-- ──────────────────────────────────────────────────────────────────────────────
-- 第 3 节 · 平台管理员身份表 `platform_admins` 的隔离
-- ──────────────────────────────────────────────────────────────────────────────
-- ⛔ **为什么单独一节、而不是并进第 1 节**（改的人很容易顺手并进去，然后弄红 D1）：
--    `db/verify-t9.mjs` 的 **D1** 把"**第 1 节**里出现的表集合"钉死为
--    「前端 `.from()` 直读的那四张表」，**多一张少一张都 fail**（守卫实现在 `:1351-1354`，
--    它切片的正是"第 1 节"到"第 2 节"之间）。`platform_admins` **不是**前端直读表，
--    放进第 1 节会**立刻**把 D1 判红。⇒ 所以它单独成节，放在第 2 节**之后**。
--
-- 隔离的目的很具体（§14 判断 4 第 2 点）：**"你是不是管理员"由服务端判，前端只消费结果**。
-- 若不开 RLS，任何已认证用户都能 `select * from platform_admins` 把**管理员名单**捞出来 ——
-- 那是"谁有权"的泄漏：虽然拿不到跨租户数据，但等于把攻击目标公开。
alter table public.platform_admins enable row level security;

-- 只允许**本人读自己那一行**：够前端展示"我是不是管理员"，除此之外一无所获。
drop policy if exists platform_admins_select_self on public.platform_admins;
create policy platform_admins_select_self on public.platform_admins
  for select
  using (user_id = auth.uid());

-- ⛔ **刻意不定义 INSERT / UPDATE / DELETE policy**：写这张表 = 授予管理员权限。
--    于是**没有任何客户端路径**能改它（结构上唯一可能）—— 授权只能由控制台 / 管理侧完成。
--    这与 `v6-schema.sql` 里"只 `grant select` 给它"那条**互相印证**：
--    两道闸（无 GRANT + 无 policy）同时关着，而不是只关一道。
--
-- ⚠️ 第 2 节那 5 个 `admin_*` 函数是 `security definer` ⇒ **不受**本节 policy 限制
--    （它们本来就"故意绕 RLS"）。所以本节的作用是**挡住普通用户**，不是挡住函数。

-- ══════════════════════════════════════════════════════════════════════════════
-- 对照表：本文件的每条 → `db/verify-t9.mjs` 的哪条负向验收
-- ══════════════════════════════════════════════════════════════════════════════
-- | 本文件 | 验收 | 期望结果（**普通用户会话**） |
-- |---|---|---|
-- | 第 0 节 do$$ 自检 | C9 | 执行期即失败，除非 `owner_id` 是 `text` |
-- | memberships_select_own | C1 | A 读 `memberships` → 只回自己那几行，**不含 B 的组织** |
-- | memberships 无 INSERT policy | C3 | A 插 `org_id = B` → 报错或影响 0 行（复读为空） |
-- | orgs_select_member | C2 | A 读 B 的组织 → **0 行** |
-- | orgs_update_admin | — | A 改 B 的组织 → 0 行 |
-- | orgs 无 INSERT policy + 1.5 的函数 | — | 建租户只经 `register_org_with_owner()`：新建的 `org_id` 只来自函数局部变量，**没有任何参数能让 A 指定 B 的组织** |
-- | 1.5 的 `not_authenticated` | — | 无会话调它 → `42501`；这是"匿名者不能凭空造组织"的那道闸 |
-- | consent_records 无 UPDATE/DELETE | — | 撤回 = 追加新行；旧行**改不动** |
-- | 2.1~2.4 的 `not_admin` | C4~C7 | 普通用户调 → `{ code: '42501' }` 报错或 0 行 |
-- | 2.5 的 `not_admin` + 白名单 | C8 | 普通用户调 → 必须报错 |
-- | 2.6 的 `grant to authenticated` | C4~C8 | 证明"拦得住"的**唯一**可能是函数自证（而不是"没授权"） |
--
-- ⛔ 本表**不能用管理员会话**跑。管理员会话跑跨租户读永远成功，得到的"没问题"是
--    零信息量的 —— 这是 §14 T9 最容易被糊弄过去的一条。
--
-- 另：`register_org_with_owner()` 的**正向**用法（注册路径真的建成租户）由
-- `src/services/registrationService.test.ts` 覆盖；本文件这边只保证"它拦得住匿名 + 
-- 不可能指到别人的组织"。
