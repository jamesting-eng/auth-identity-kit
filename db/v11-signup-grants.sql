-- ══════════════════════════════════════════════════════════════════════════════
-- Acme Auth Demo · V11 —— 首次注册并登录权益数据底座（signup_grants + grant_signup_trial）
-- 产出片：T01 · 与 `db/v11-orphan-cleanup.sql`（清理批）、
--         `db/v11-rollback.sql`（成对回滚）三件成套使用。
--
-- ⛔ **本批只写文件，不执行。** 真库 DDL 由创始人按门执行；本文件不声称云端已生效。
--
-- ── 职责分工（沿用 v6 / v7 / v9 的一份文件管一件事）──────────────────────────
--   | 文件 | 管什么 | 不管什么 |
--   |---|---|---|
--   | **本文件** | signup_grants 表 + RLS + grant_signup_trial() + 权限收口 | 不写 cron、不写孤儿清理 |
--   | v11-orphan-cleanup.sql | 审计表 + 两个清理函数 + cron 注册模板（注释态） | 不碰权益表 |
--   | v11-rollback.sql | 按相反顺序 drop 本批全部对象 | 不重建、不改数据 |
--
-- ── 设计依据 ─────────────────────────────────────────────────────────────────
--   架构 §3.3 表 1 / §3.4 grant_signup_trial() / §8 第 9 条；
--   PRD D5 + AC11：7 天试用复用 `orgs.trial_ends_at`，按 UID 幂等，重登不重发。
--   F9：不新造"积分数字"列。
--
-- ── 安全模型 ─────────────────────────────────────────────────────────────────
--   ① UID 由 auth.uid() 自证，函数无入参，前端无法替别人领权益；
--   ② signup_grants.uid 主键 + `on conflict do nothing` 保证一个 UID 只发一次；
--   ③ 只有新插入（ROW_COUNT>0）才更新 orgs.trial_ends_at；重复调用不改时间；
--   ④ 建组织上下文先校验，避免"发了流水却没落到任何组织"的假成功；
--   ⑤ SECURITY DEFINER + 固定 search_path；写只经函数，普通会话无 insert policy；
--   ⑥ revoke from public/anon + 精确 grant execute to authenticated。
--
-- ── 执行纪律 ─────────────────────────────────────────────────────────────────
--   一次调用只发一条语句；`-- ▶ 语句 N` 分隔，按序逐条跑。
--   幂等：建表 `if not exists`、函数 `create or replace`、policy `drop ... if exists`。
-- ⚠️ 平台 uid 是 text 不是 uuid，全文不得出现把它强转 uuid 的写法。
-- ══════════════════════════════════════════════════════════════════════════════


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 1 节 · signup_grants：首次注册并登录权益发放流水（按 UID 幂等）
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 1
create table if not exists public.signup_grants (
  uid        text primary key,                 -- auth.uid()，一个 UID 只发一次
  grant_kind text not null default 'trial_7d',
  granted_at timestamptz not null default now(),

  constraint signup_grants_kind_chk check (grant_kind in ('trial_7d'))
);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2 节 · 表级 GRANT：本人可读自己的流水，写只经 SECURITY DEFINER 函数
-- ──────────────────────────────────────────────────────────────────────────────
-- 不给 authenticated 的 insert/update/delete：权益发放是特权动作，
-- 前端只能通过 grant_signup_trial() 这一个受控入口触发。

-- ▶ 语句 2
grant select on public.signup_grants to authenticated;

-- ▶ 语句 3  收回平台默认可能授予的写权限
revoke insert, update, delete, truncate, references, trigger on public.signup_grants from authenticated, anon;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 3 节 · RLS + POLICY：只允许本人 select，无写 policy
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 4
alter table public.signup_grants enable row level security;

-- ▶ 语句 5
drop policy if exists signup_grants_select_self on public.signup_grants;

-- ▶ 语句 6
create policy signup_grants_select_self on public.signup_grants
  for select
  using (uid = auth.uid()::text);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 4 节 · grant_signup_trial()：无参、自证 uid、建组织后调用一次
-- ──────────────────────────────────────────────────────────────────────────────
-- 返回 granted=false 表示幂等命中（之前发过），不是失败；
-- trial_ends_at 一律从 orgs 实读，不返回"推算值"，避免假成功。

-- ▶ 语句 7
create or replace function public.grant_signup_trial()
returns table (granted boolean, trial_ends_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid     text := auth.uid()::text;
  v_now     timestamptz := now();
  v_changed integer := 0;
  v_ends    timestamptz;
begin
  -- ① 必须登录：无会话不能领权益
  if coalesce(btrim(v_uid), '') = '' then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  -- ② 组织上下文必须就绪（Q9：会话已建立 + 组织就绪后才发放）
  if not exists (select 1 from public.orgs o where o.owner_id = v_uid) then
    raise exception 'DB_FAILED_org_not_found' using errcode = 'P0002';
  end if;

  -- ③ 幂等核心：主键冲突直接吞掉，ROW_COUNT 区分"首次"与"重登"
  insert into public.signup_grants (uid, grant_kind, granted_at)
  values (v_uid, 'trial_7d', v_now)
  on conflict (uid) do nothing;
  get diagnostics v_changed = row_count;

  -- ④ 仅首次写入时把 7 天试用落到 orgs（复用既有列，不新造积分数字）
  if v_changed > 0 then
    update public.orgs o
       set trial_ends_at = v_now + interval '7 days'
     where o.owner_id = v_uid;
  end if;

  -- ⑤ 如实回读：组织没被更新成功时返回 null，不伪造到账
  select o.trial_ends_at into v_ends
    from public.orgs o
   where o.owner_id = v_uid
   limit 1;

  return query select v_changed > 0, v_ends;
end $$;


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 5 节 · 函数权限收口（平台建函数会自动授 anon，必须显式收回）
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 8
revoke all on function public.grant_signup_trial() from public;

-- ▶ 语句 9
grant execute on function public.grant_signup_trial() to authenticated;

-- ▶ 语句 10
revoke all on function public.grant_signup_trial() from anon;
