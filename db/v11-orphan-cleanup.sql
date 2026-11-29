-- ══════════════════════════════════════════════════════════════════════════════
-- Acme Auth Demo · V11 —— 孤儿账号自动清理数据底座（审计表 + 双通道共用清理函数）
-- 产出片：T01 · 与 `db/v11-signup-grants.sql`（权益批）、
--         `db/v11-rollback.sql`（成对回滚）三件成套使用。
--
-- ⛔ **本批只写文件，不执行。** 真库 DDL 与 pg_cron 注册均由创始人按门执行；
--    本文件的 cron 段落**全部是注释**，整文件跑完也不会创建任何定时任务。
--
-- ── 设计依据 ─────────────────────────────────────────────────────────────────
--   架构 §3.3 表 2 / §3.4 三个函数 / §3.5 cron 模板 / §8 第 9、10 条；
--   PRD v2.2 §5.1 M4：不区分点错/中断，>3 天 + 无组织 + last_login IS NULL 全删。
--   Q5（v3 实测解除）：SECURITY DEFINER 下 insert/delete auth.users 可行。
--
-- ── 双通道共用一套逻辑（架构 N7）─────────────────────────────────────────────
--   · 核心 `cleanup_orphan_accounts(p_source)`：**不授权**给前端，只由函数 owner
--     （pg_cron 以 owner 身份）与管理员包装函数在 DB 内转调；
--   · 包装 `admin_cleanup_orphan_accounts()`：先校验 auth.uid() ∈ platform_admins，
--     再转调核心并记 source='manual'；
--   · 删号逻辑只有一份，杜绝 cron 与后台两套实现漂移。
--
-- ── 删号顺序与事务（Q4）──────────────────────────────────────────────────────
--   单事务内：二次确认筛选条件 → 按依赖顺序删关联表（terms_acceptances /
--   memberships / consent_records / rebind_requests / rebind_audit_log /
--   mail_send_records / orgs 兜底）→ 删 auth.users → 写审计日志。
--   任一失败抛错，整笔回滚；日志 deleted_count 只统计关联表行数，不含 auth.users。
--   ⚠️ 关联表清单以真库 schema 复核为准；本文件落盘后须创始人先在测试库演练。
--
-- ── 执行纪律 ─────────────────────────────────────────────────────────────────
--   一次调用只发一条语句；`-- ▶ 语句 N` 分隔，按序逐条跑。
--   幂等：建表 `if not exists`、函数 `create or replace`。
-- ⚠️ 平台 uid 是 text 不是 uuid，全文不得出现把它强转 uuid 的写法。
-- ══════════════════════════════════════════════════════════════════════════════


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 1 节 · orphan_cleanup_log：清理审计（**只追加**，普通用户不可读）
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 1
create table if not exists public.orphan_cleanup_log (
  id                text primary key,            -- 'ocl_' || 无横线 uuid
  uid               text not null,               -- 被删 UID
  identifier_masked text not null,               -- 脱敏：a***@domain / +86 ******0000
  channel           text,                        -- 'email' | 'phone' | null（两者皆空）
  source            text not null,               -- 'cron' | 'manual'
  deleted_tables    jsonb not null default '[]'::jsonb, -- 按删除顺序记表名 + 行数
  deleted_count     integer not null default 0,  -- 关联表删除行数合计（不含 auth.users）
  occurred_at       timestamptz not null default now(),
  actor             text not null,               -- 'cron:pg_cron' | 管理员 uid

  constraint orphan_cleanup_source_chk check (source in ('cron', 'manual')),
  constraint orphan_cleanup_channel_chk check (channel in ('email', 'phone')),
  constraint orphan_cleanup_id_prefix_chk check (id ~ '^ocl_[0-9a-zA-Z]+$'),
  constraint orphan_cleanup_deleted_count_chk check (deleted_count >= 0)
);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2 节 · RLS + 权限：无 authenticated/anon 读 policy；写只经核心函数
-- ──────────────────────────────────────────────────────────────────────────────
-- Q3 默认口径：日志含 UID / 脱敏标识，不给普通用户读；后台审计视图
-- 经管理员函数读取（本批只交付写入与结果回显，日志阅读函数另案）。
-- SECURITY DEFINER 函数以 owner 身份写表，不受本表 RLS 限制。

-- ▶ 语句 2
alter table public.orphan_cleanup_log enable row level security;
-- 刻意不 create policy：本表对 authenticated / anon 完全不可见。

-- ▶ 语句 3
revoke all on public.orphan_cleanup_log from public, authenticated, anon;

-- ▶ 语句 4  只为审计表按时间倒序翻页而建（后台审计视图用）
create index if not exists orphan_cleanup_log_occurred_idx
  on public.orphan_cleanup_log (occurred_at desc);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 3 节 · cleanup_orphan_accounts(p_source)：核心受保护函数（**不授权给前端**）
-- ──────────────────────────────────────────────────────────────────────────────
-- p_source 只接受 'cron' | 'manual'，仅用于日志区分触发来源；
-- 权限边界靠"不 grant"，不靠调用者传参自证（否则任何用户可传 'cron' 绕过）。

-- ▶ 语句 5
create or replace function public.cleanup_orphan_accounts(p_source text)
returns table (uid text, deleted_count integer, log_id text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now          timestamptz := now();
  v_uid          text;
  v_email        text;
  v_phone        text;
  v_masked       text;
  v_channel      text;
  v_actor        text;
  v_log_id       text;
  v_deleted      integer := 0;
  v_n            integer := 0;
  v_terms        integer := 0;
  v_memberships  integer := 0;
  v_consents     integer := 0;
  v_rebinds      integer := 0;
  v_rebind_audit integer := 0;
  v_mails        integer := 0;
  v_orgs         integer := 0;
  v_tables       jsonb;
begin
  -- ① 来源白名单：只影响审计字段，不构成权限判断
  if p_source is null or p_source not in ('cron', 'manual') then
    raise exception 'DB_FAILED_invalid_source' using errcode = '22023';
  end if;

  v_actor := case
    when p_source = 'cron' then 'cron:pg_cron'
    else coalesce(auth.uid()::text, 'manual:unknown')
  end;

  -- ② 筛选窗口：>3 天 + 从未登录 + 无组织。单事务内逐个处理，重复运行不二次删。
  for v_uid, v_email, v_phone in
    select u.id::text, u.email, u.phone_number
      from auth.users u
     where u.created_at < v_now - interval '3 days'
       and u.last_login is null
       and not exists (select 1 from public.orgs o where o.owner_id = u.id::text)
     order by u.created_at
  loop
    -- ②b 事务内二次确认：并发两路同时跑到时，后到者直接跳过该 UID
    if not exists (
      select 1 from auth.users u
       where u.id::text = v_uid
         and u.created_at < v_now - interval '3 days'
         and u.last_login is null
         and not exists (select 1 from public.orgs o where o.owner_id = u.id::text)
    ) then
      continue;
    end if;

    v_deleted := 0;

    -- ③ 按依赖顺序删关联表（先子后父；计数只记关联表，不含 auth.users）
    delete from public.terms_acceptances t where t.user_id = v_uid;
    get diagnostics v_terms = row_count;
    v_deleted := v_deleted + coalesce(v_terms, 0);

    delete from public.memberships m where m.owner_id = v_uid;
    get diagnostics v_memberships = row_count;
    v_deleted := v_deleted + coalesce(v_memberships, 0);

    delete from public.consent_records c where c.owner_id = v_uid;
    get diagnostics v_consents = row_count;
    v_deleted := v_deleted + coalesce(v_consents, 0);

    delete from public.rebind_requests r where r.user_id = v_uid;
    get diagnostics v_rebinds = row_count;
    v_deleted := v_deleted + coalesce(v_rebinds, 0);

    delete from public.rebind_audit_log a where a.user_id = v_uid;
    get diagnostics v_rebind_audit = row_count;
    v_deleted := v_deleted + coalesce(v_rebind_audit, 0);

    delete from public.mail_send_records s where s.owner_id = v_uid;
    get diagnostics v_mails = row_count;
    v_deleted := v_deleted + coalesce(v_mails, 0);

    -- 兜底：筛选已保证无组织，这里只防并发新建的孤立 org
    delete from public.orgs o where o.owner_id = v_uid;
    get diagnostics v_orgs = row_count;
    v_deleted := v_deleted + coalesce(v_orgs, 0);

    -- ④ 最后删 auth.users（Q5 实测可行）；删不动就抛错整笔回滚
    delete from auth.users u where u.id::text = v_uid;
    get diagnostics v_n = row_count;
    if coalesce(v_n, 0) = 0 then
      raise exception 'DB_FAILED_auth_delete' using errcode = 'P0002';
    end if;

    -- ⑤ 标识脱敏：邮箱保留首字母 + 域名，手机保留后四位
    if coalesce(btrim(v_email), '') <> '' then
      v_masked := left(v_email, 1) || '***@' || split_part(v_email, '@', 2);
      v_channel := 'email';
    elsif coalesce(btrim(v_phone), '') <> '' then
      v_masked := '+86 ******' || right(v_phone, 4);
      v_channel := 'phone';
    else
      v_masked := '';
      v_channel := null;
    end if;

    -- ⑥ 按删除顺序记录表名 + 行数，供审计举证
    v_tables := jsonb_build_array(
      jsonb_build_object('table', 'terms_acceptances', 'deleted', coalesce(v_terms, 0)),
      jsonb_build_object('table', 'memberships', 'deleted', coalesce(v_memberships, 0)),
      jsonb_build_object('table', 'consent_records', 'deleted', coalesce(v_consents, 0)),
      jsonb_build_object('table', 'rebind_requests', 'deleted', coalesce(v_rebinds, 0)),
      jsonb_build_object('table', 'rebind_audit_log', 'deleted', coalesce(v_rebind_audit, 0)),
      jsonb_build_object('table', 'mail_send_records', 'deleted', coalesce(v_mails, 0)),
      jsonb_build_object('table', 'orgs', 'deleted', coalesce(v_orgs, 0))
    );

    -- ⑦ 只追加审计日志
    v_log_id := 'ocl_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.orphan_cleanup_log (
      id, uid, identifier_masked, channel, source,
      deleted_tables, deleted_count, occurred_at, actor
    ) values (
      v_log_id, v_uid, v_masked, v_channel, p_source,
      v_tables, v_deleted, v_now, v_actor
    );

    return query select v_uid, v_deleted, v_log_id;
  end loop;
end $$;

-- ▶ 语句 6  核心函数不授权：只有 owner（cron / 管理员包装的 definer 身份）能调
revoke all on function public.cleanup_orphan_accounts(text) from public, authenticated, anon;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 4 节 · admin_cleanup_orphan_accounts()：管理员薄包装（后台手动通道）
-- ──────────────────────────────────────────────────────────────────────────────
-- platform_admins 是管理员身份唯一真相源（架构 §8 第 9 条）。
-- 非管理员抛 42501 not_admin；前端不直连删号 SQL，也不传任何 uid。

-- ▶ 语句 7
create or replace function public.admin_cleanup_orphan_accounts()
returns table (uid text, deleted_count integer, log_id text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (
    select 1 from public.platform_admins p where p.user_id = auth.uid()::text
  ) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  return query
    select c.uid, c.deleted_count, c.log_id
      from public.cleanup_orphan_accounts('manual') as c;
end $$;

-- ▶ 语句 8
revoke all on function public.admin_cleanup_orphan_accounts() from public;

-- ▶ 语句 9
grant execute on function public.admin_cleanup_orphan_accounts() to authenticated;

-- ▶ 语句 10
revoke all on function public.admin_cleanup_orphan_accounts() from anon;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 5 节 · pg_cron 注册模板 —— ⛔ **全是注释，只落盘不执行**（架构 §3.5）
-- ──────────────────────────────────────────────────────────────────────────────
-- 创始人确认 DDL 已在真库生效、并完成测试库演练后，才手工去掉下面几行的行首
-- `-- ` 并**单独**执行本节；不要解注释后整文件重跑。
-- 调度名固定、先卸载再注册，避免重复注册导致每天跑多次。
-- cron.job 中应只保留这一条业务任务（B15 的探测任务已清零）。

-- select cron.unschedule('orbit-orphan-cleanup-0300')
--   where exists (select 1 from cron.job where jobname = 'orbit-orphan-cleanup-0300');

-- select cron.schedule(
--   'orbit-orphan-cleanup-0300',
--   '0 3 * * *',
--   $$select * from public.cleanup_orphan_accounts('cron')$$
-- );
