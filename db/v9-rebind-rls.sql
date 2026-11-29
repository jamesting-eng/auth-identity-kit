-- ══════════════════════════════════════════════════════════════════════════════
-- Acme Auth Demo · V9 —— 自动化换绑数据底座 · **平台相关部分**：GRANT / RLS / POLICY / 带 uid 的函数
-- 产出片：T01 · 与 `db/v9-rebind.sql`（纯标准 Postgres）、
--         `db/v9-rebind-rollback.sql`（成对回滚）**三件成套使用**
--
-- ⛔ **本批只写文件，不执行。** 真库 DDL 由创始人按门执行；本文档不声称云端已生效。
--
-- 平台特有隔离、执行纪律、迁移替换法 —— 与 `db/v7-rls.sql` / `db/v8-admin-role-rls.sql`
-- 文件头逐字一致，此处不重复，只说明本文件新增的对象与边界。
--
-- ── 顺序 ─────────────────────────────────────────────────────────────────────
--   先执行 `db/v9-rebind.sql` 全部语句（表 / 索引存在）
--   ⇒ 再按本文件顺序：0 覆盖 uid 默认 → 1 GRANT → 2 RLS+POLICY → 2.5 审计表权限 → 3 函数 → 4 函数授权
--
-- ── 三闸（A 方案最终口径，架构 §7-2）─────────────────────────────────────────
--   闸 1：user_id 列默认值 = 会话 uid；INSERT policy 同时锁 `status='S5'`。
--   闸 2：**前端平台验码 + automation 完整性核对，非独立复核**；平台验码发生在前端，
--         automation 运行时码/token 已过期，物理上不能再 verify。
--   闸 3：我方库自定 24h 窗口，从 `verified_at` 起算（不看平台 token 的 5min exp）。
--
-- ── 权限边界（架构 §7-6，先写函数版本，权限实测留 T02）───────────────────────
--   `rebind_apply_result()` 用 platform_admins 自证 + security definer；函数 owner 是否
--   具备对 auth schema 的 UPDATE 权限尚未实测。若运行时报权限错，由 automation prompt
--   回落到「同一事务内固定 SQL 模板」（见架构 §7-6），本文件不预先放宽函数权限。
--
-- ⚠️ 平台 uid 返回 text 不是 uuid，全文不得出现把它强转 uuid 的写法。
-- ══════════════════════════════════════════════════════════════════════════════


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 0 节 · 把「当前用户」接成平台会话 uid（闸 1 的会话注入点）
-- ──────────────────────────────────────────────────────────────────────────────
-- 与 v6 的 `owner_id default auth.uid()` / v8 第 0 节同款写法差异：v9 建表文件保持纯标准
-- PostgreSQL，故这里用 `alter table … alter column user_id set default …`。
-- 前端 INSERT 时不传 user_id ⇒ 由这一列默认值注入；前端也不能传 status（默认 'S5'）。

-- ▶ 语句 1
alter table public.rebind_requests alter column user_id set default auth.uid();


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 1 节 · 表级 GRANT（**前端直读表**；本节只放申请表）
-- ──────────────────────────────────────────────────────────────────────────────
--   · 申请表：authenticated 可读自己的行 + 可 INSERT（否则前端直插 S5 无从谈起）；
--     **不给 update / delete**：状态只能由 automation 经 SECURITY DEFINER 函数改。
--
-- ⛔ **审计表的 GRANT / REVOKE 不放在本节**，单独成节放在 RLS 那节之后（第 2.5 节）：
--    `db/verify-t9.mjs` 的 **D1** 把"**第 1 节**里出现的表集合"钉死为
--    "前端 `.from('x')` 直读表集合"（它从本节标题切到下一个节标题）。
--    `rebind_audit_log` **不是**前端直读表（管理侧 `listAuditForAdmin` 尚未接线），
--    放进本节会**立刻**把 D1 判红；它的 RLS policy 已在 RLS 那节，授权放第 2.5 节。

-- ▶ 语句 2
grant select, insert on public.rebind_requests to authenticated;

-- ▶ 语句 3  申请表：收回平台默认授予的写权限（只留 INSERT）
revoke update, delete, truncate, references, trigger on public.rebind_requests from authenticated, anon;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2 节 · RLS + POLICY
-- ──────────────────────────────────────────────────────────────────────────────
-- 申请表 SELECT：本人读自己的申请；平台管理员可读（客服追溯）。
-- 申请表 INSERT：user_id 必须是会话 uid 且 status 必须仍是 'S5'（前端不能替别人提交、
--               也不能插一条已生效的行）。**没有 update / delete policy**。
-- 审计表 SELECT：只 platform_admins 自证；**没有任何 authenticated 写 policy**。
-- ⚠️ automation 的 db_exec_sql 调用里没有用户 JWT，靠 policy 读不到 S5 行；主读通道是
--    SECURITY DEFINER 函数（T02 定稿），这里不为 automation 放宽普通用户 RLS。

-- ▶ 语句 4
alter table public.rebind_requests enable row level security;

-- ▶ 语句 5
drop policy if exists rebind_req_select_self on public.rebind_requests;

-- ▶ 语句 6
create policy rebind_req_select_self on public.rebind_requests
  for select
  using (user_id = auth.uid() or exists (
    select 1 from public.platform_admins p where p.user_id = auth.uid()));

-- ▶ 语句 7
drop policy if exists rebind_req_insert_self on public.rebind_requests;

-- ▶ 语句 8
create policy rebind_req_insert_self on public.rebind_requests
  for insert
  with check (user_id = auth.uid() and status = 'S5');

-- ▶ 语句 9
alter table public.rebind_audit_log enable row level security;

-- ▶ 语句 10
drop policy if exists rebind_audit_admin_read on public.rebind_audit_log;

-- ▶ 语句 11
create policy rebind_audit_admin_read on public.rebind_audit_log
  for select
  using (exists (select 1 from public.platform_admins p where p.user_id = auth.uid()));


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2.5 节 · 审计表权限（非前端直读，管理员函数通道）
-- ──────────────────────────────────────────────────────────────────────────────
-- ⛔ **为什么单独一节、而不是并进第 1 节**（改的人很容易顺手并进去，然后弄红 D1）：
--    `db/verify-t9.mjs` 的 **D1** 把"**第 1 节**里出现的表集合"钉死为
--    "前端 `.from('x')` 直读表集合"。`rebind_audit_log` **不是**前端直读表
--    （`listAuditForAdmin` 还是未接线桩；写只经 `rebind_apply_result()` 的 SECURITY
--    DEFINER 通道，读只给 platform_admins 自证的 select policy），
--    放进第 1 节会**立刻**把 D1 判红。⇒ 所以它单独成节，放在 RLS 那节之后。
--    SQL 语义与挪动前逐字一致，只是换了位置和节标题。

-- ▶ 语句 12
grant select on public.rebind_audit_log to authenticated;

-- ▶ 语句 13  审计表：收回一切写权限（**只追加**，写只经 rebind_apply_result）
revoke insert, update, delete, truncate, references, trigger on public.rebind_audit_log from authenticated, anon;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 3 节 · 函数：rebind_apply_result()（automation 的唯一原子写入口）
-- ──────────────────────────────────────────────────────────────────────────────
-- 在一个事务里完成：UPDATE auth.users → INSERT rebind_audit_log → UPDATE 申请 S6。
--   · security definer + 固定 search_path（防 search_path 劫持），与 v8-rls 第 3 节同款；
--   · platform_admins 自证：非管理员 42501，不伪造 automation 的用户身份；
--   · 幂等：`select … for update` + `where status='S5'`，重复执行不产生第二条轨迹；
--   · 闸 2 由 automation 在调用前完成；这里再做一次 new_value 正则兜底，不重新验码；
--   · 失败一律抛错（S8 由 automation 回填 + 写 result='S8' 审计），不半途留 S5。
--   · 审计里的 actor 固定 `'automation:rebind-v1'` / actor_kind='automation'（§7-4）。

-- ▶ 语句 14
create or replace function public.rebind_apply_result(
  p_request_id     text,
  p_verified_value text,
  p_actor          text default 'automation:rebind-v1'
)
returns table (audit_id text, result text, finished_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row        public.rebind_requests%rowtype;
  v_old_value  text;
  v_old_masked text;
  v_new_masked text;
  v_actor      text;
  v_audit_id   text;
  v_changed    integer;
  v_now        timestamptz := now();
begin
  -- ① 自证平台管理员（automation 不是产品内用户账号，靠创始人会话身份下的管理员钥匙）
  if not exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  if p_request_id is null or p_verified_value is null then
    raise exception 'DB_FAILED_invalid_input' using errcode = '22023';
  end if;

  -- ② 认领行并锁定，防并发重复处理
  select * into v_row
    from public.rebind_requests r
   where r.id = p_request_id
   for update;
  if not found then
    raise exception 'DB_FAILED_request_not_found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'S5' then
    raise exception 'DB_FAILED_invalid_status' using errcode = '40001';
  end if;

  -- ③ 闸 2 兜底：new_value 正则白名单（与建表 CHECK 同口径）；不调平台 verify
  if not (
    (v_row.kind = 'email' and p_verified_value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    or (v_row.kind = 'phone' and p_verified_value ~ '^\+86 \d{11}$')
  ) then
    raise exception 'DB_FAILED_invalid_value' using errcode = '22023';
  end if;

  -- ④ 并发对照取旧值（真实身份真相源是 auth.users，不是申请行的 old_value 快照）
  select case when v_row.kind = 'email' then u.email else u.phone_number end
    into v_old_value
    from auth.users u
   where u.id::text = v_row.user_id;
  if not found then
    raise exception 'DB_FAILED_user_not_found' using errcode = 'P0002';
  end if;

  -- ⑤ 脱敏值：用户侧只显示这个，全文只进审计供回滚取用
  if v_row.kind = 'email' then
    v_old_masked := case
      when coalesce(v_old_value, '') = '' then ''
      else left(v_old_value, 1) || '***@' || split_part(v_old_value, '@', 2)
    end;
    v_new_masked := left(p_verified_value, 1) || '***@' || split_part(p_verified_value, '@', 2);
  else
    v_old_masked := case
      when coalesce(v_old_value, '') = '' then ''
      else '+86 ******' || right(v_old_value, 4)
    end;
    v_new_masked := '+86 ******' || right(p_verified_value, 4);
  end if;

  -- ⑥ 原子写第一步：改平台身份凭据（只改本行 kind 对应的那一列）
  update auth.users u
     set email        = case when v_row.kind = 'email' then p_verified_value else u.email end,
         phone_number = case when v_row.kind = 'phone' then p_verified_value else u.phone_number end
   where u.id::text = v_row.user_id;
  get diagnostics v_changed = row_count;
  if v_changed = 0 then
    raise exception 'DB_FAILED_auth_update' using errcode = 'P0002';
  end if;

  -- ⑦ 原子写第二步：只追加审计（不写完整 token / code / key）
  v_actor := coalesce(nullif(btrim(p_actor), ''), 'automation:rebind-v1');
  v_audit_id := 'rba_' || replace(gen_random_uuid()::text, '-', '');
  insert into public.rebind_audit_log (
    id, request_id, occurred_at, actor, actor_kind, user_id, kind,
    old_value, new_value, old_value_masked, new_value_masked,
    token_fingerprint, source, result, reason, is_rolled_back
  ) values (
    v_audit_id, v_row.id, v_now, v_actor,
    case when v_actor = 'automation:rebind-v1' then 'automation' else 'human' end,
    v_row.user_id, v_row.kind,
    v_old_value, p_verified_value, v_old_masked, v_new_masked,
    v_row.verification_token_fingerprint, v_row.source, 'S6', null, false
  );

  -- ⑧ 原子写第三步：回填状态（三态互斥，重复执行不会再产生第二条轨迹）
  update public.rebind_requests r
     set status = 'S6', finished_at = v_now, updated_at = v_now
   where r.id = v_row.id and r.status = 'S5';
  get diagnostics v_changed = row_count;
  if v_changed = 0 then
    raise exception 'DB_FAILED_status_update' using errcode = '40001';
  end if;

  return query select v_audit_id, 'S6'::text, v_now;
end $$;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 4 节 · 函数执行权限：revoke from public + grant authenticated + revoke anon
-- ⚠️ 平台建函数会自动授 anon EXECUTE（L177 实测），必须显式收口。
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 15
revoke all on function public.rebind_apply_result(text, text, text) from public;

-- ▶ 语句 16
grant execute on function public.rebind_apply_result(text, text, text) to authenticated;

-- ▶ 语句 17
revoke all on function public.rebind_apply_result(text, text, text) from anon;


-- ══════════════════════════════════════════════════════════════════════════════
-- 迁移到自建库时要改的地方（与 v7-rls / v8-admin-role-rls 第 0 节同源）
--   1. `create role authenticated; create role anon;`（或换成应用连接角色）；
--   2. 全文 `auth.uid()` → `nullif(current_setting('app.uid', true), '')`；
--   3. 第 0 节的 `alter column user_id set default …` 同步换成上面的表达式；
--   4. 其余原样保留：表、索引、policy 逻辑、security definer、search_path 固定。
-- ══════════════════════════════════════════════════════════════════════════════
