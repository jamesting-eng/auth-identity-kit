-- =============================================================================
-- v12 · 发码前联系方式占用预检 RPC（问题4：被挡了就不该收到码）
-- =============================================================================
-- 背景：rebindService.sendRebindCode 原先先 fetch 平台 /v1/verification 发码，
-- 之后才用回执 is_user 判占用并拒绝。用户被拒但仍收到验证码（真机已复现）。
--
-- 真机证伪过两条"更省事"的路：平台没有任何只查不发的端点（dry_run /
-- check_only 被引擎静默忽略，照样发码并计数），平台 SDK 12 个 auth 端点也没有
-- exists 类方法；前端直读 auth.users 被 RLS（无 SELECT / REST 404）挡住。
-- 唯一可行解：在**我方库**自建 SECURITY DEFINER RPC，发码前查占用。
--
-- 为什么必须 SECURITY DEFINER：调用者是普通 authenticated 用户，对 auth.users
-- 没有 SELECT 权限（正是上面那条路走不通的原因）。以函数定义者身份执行才能
-- 读到占用事实；同时不把 SELECT 授予前端任何角色。风险用三层收住：
--   ① 固定 search_path = pg_catalog, public（防 search_path 劫持）；
--   ② 强制 auth.uid() 非空，否则抛 42501；
--   ③ 只回一个 boolean，绝不回邮箱/手机号/uid；排除调用者本人（本人重新验证
--      自己的联系方式是合法功能，误判占用会破坏现有换绑链路）。
--
-- 权限：仅 authenticated 可执行；平台建函数会自动单独授 anon，必须显式收回
-- （参照 v10 同款收口；revoke from public 收不掉 anon 的自动授权）。
-- =============================================================================

create or replace function public.rebind_contact_taken(
  p_kind  text,
  p_value text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid text := auth.uid()::text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if p_kind not in ('email', 'phone') or coalesce(btrim(p_value), '') = '' then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  if p_kind = 'email' then
    return exists (
      select 1 from auth.users u
      where lower(u.email) = lower(btrim(p_value))
        and u.id::text <> v_uid
    );
  end if;

  return exists (
    select 1 from auth.users u
    where u.phone_number = btrim(p_value)
      and u.id::text <> v_uid
  );
end $$;

-- 权限收口：本人自助调用；anon 显式收回（平台建函数会自动授 anon）
revoke all on function public.rebind_contact_taken(text, text) from public;
grant execute on function public.rebind_contact_taken(text, text) to authenticated;
revoke all on function public.rebind_contact_taken(text, text) from anon;
