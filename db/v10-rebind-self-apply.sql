-- =============================================================================
-- v10 · 用户自助即时换绑 RPC（创始人 v3 拍板 B 方案）
-- =============================================================================
-- 背景：原 rebind_apply_result() 要求 auth.uid() ∈ platform_admins（创始人会话），
-- 导致换绑依赖创始人个人 WorkBuddy automation，关机/出差时用户换绑卡死。
--
-- 本文件新增 rebind_self_apply()：调用者本人 + 自己的 S5 行 + 验码凭证有效即可自助即时生效。
-- 不动 v9 的 rebind_apply_result()（管理员/兜底通道原样保留，两边守卫互不冲突）。
--
-- 安全模型（防护只增不减）：
--   ① SECURITY DEFINER + 固定 search_path（防 search_path 劫持）；
--   ② 强制 v_row.user_id = auth.uid()：只能改自己的申请，不能碰别人的行；
--   ③ 只处理 status='S5'：幂等，重复调用不会产生第二条审计/第二次改库；
--   ④ 24h 窗口：verified_at 起算，过期判 S7 不改库；
--   ⑤ 凭证指纹非空且与建单时一致（buildSubmitEnvelope 白名单写入，前端不可伪造）；
--   ⑥ new_value 正则白名单兜底（email / +86 11 位手机），不重新验码；
--   ⑦ 一个事务内：UPDATE auth.users（只改本人该列）→ INSERT 审计 → 回填 S6；
--   ⑧ 审计 actor 固定 'self:rebind-b1'，actor_kind='human'；不写完整 token / 明文码 / key；
--   ⑨ 失败一律抛错（前端按 S8 处理），不留半 S5。
-- =============================================================================

create or replace function public.rebind_self_apply(
  p_request_id     text,
  p_verified_value text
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
  v_audit_id   text;
  v_changed    integer;
  v_now        timestamptz := now();
  v_actor      text := 'self:rebind-b1';
begin
  -- ① 自证本人：必须登录；管理员版走 platform_admins，本版只认「申请行属于我」
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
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

  -- ③ 本人校验（核心闸门）：只能处理自己提交的申请
  if v_row.user_id <> auth.uid()::text then
    raise exception 'not_owner' using errcode = '42501';
  end if;

  -- ④ 幂等：只处理 S5，重复调用不会产生第二条轨迹
  if v_row.status <> 'S5' then
    raise exception 'DB_FAILED_invalid_status' using errcode = '40001';
  end if;

  -- ⑤ 24h 时效：从前端验码成功时刻起算
  if v_row.verified_at is null or v_now - v_row.verified_at > interval '24 hours' then
    raise exception 'CODE_EXPIRED' using errcode = '40001';
  end if;

  -- ⑥ 凭证指纹必须存在（前端验码时由平台权威 token 生成，白名单写入）
  if coalesce(btrim(v_row.verification_token_fingerprint), '') = '' then
    raise exception 'DB_FAILED_missing_fingerprint' using errcode = '22023';
  end if;

  -- ⑦ 值必须与已验码的申请行 new_value 完全一致（自助版核心防篡改闸门）
  --    前端提交 S5 时 new_value 是纯验码端点绑定的新联系方式，落库后不可改（无 update policy）。
  --    这里拒绝"拿 A 的验码行、传 B 的值来改库"，防止自助调用被滥用。
  if coalesce(btrim(p_verified_value), '') <> coalesce(btrim(v_row.new_value), '') then
    raise exception 'DB_FAILED_value_mismatch' using errcode = '22023';
  end if;

  -- ⑧ 值白名单兜底（与建表 CHECK 同口径；不重新调平台验码）
  if not (
    (v_row.kind = 'email' and p_verified_value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    or (v_row.kind = 'phone' and p_verified_value ~ '^\+86 \d{11}$')
  ) then
    raise exception 'DB_FAILED_invalid_value' using errcode = '22023';
  end if;

  -- ⑧ 并发对照旧值：真相源是 auth.users，不看申请行的 old_value 快照
  select case when v_row.kind = 'email' then u.email else u.phone_number end
    into v_old_value
    from auth.users u
   where u.id::text = auth.uid()::text;
  if not found then
    raise exception 'DB_FAILED_user_not_found' using errcode = 'P0002';
  end if;

  -- ⑨ 脱敏值
  if v_row.kind = 'email' then
    v_old_masked := case
      when coalesce(v_old_value, '') = '' then ''
      else left(v_old_value, 1) || '***@' || split_part(v_old_value, '@', 2)
    end;
    v_new_masked := left(p_verified_value, 1) || '***@' || split_part(p_verified_value, '@', 2);
  else
    v_old_masked := '+86 ******' || right(coalesce(v_old_value, ''), 4);
    v_new_masked := '+86 ******' || right(p_verified_value, 4);
  end if;

  -- ⑩ 原子写第一步：只改本人 auth.users 的对应列
  update auth.users u
     set email        = case when v_row.kind = 'email' then p_verified_value else u.email end,
         phone_number = case when v_row.kind = 'phone' then p_verified_value else u.phone_number end
   where u.id::text = auth.uid()::text;
  get diagnostics v_changed = row_count;
  if v_changed = 0 then
    raise exception 'DB_FAILED_auth_update' using errcode = 'P0002';
  end if;

  -- ⑪ 原子写第二步：只追加审计
  v_audit_id := 'rba_' || replace(gen_random_uuid()::text, '-', '');
  insert into public.rebind_audit_log (
    id, request_id, occurred_at, actor, actor_kind, user_id, kind,
    old_value, new_value, old_value_masked, new_value_masked,
    token_fingerprint, source, result, reason, is_rolled_back
  ) values (
    v_audit_id, v_row.id, v_now, v_actor, 'human', v_row.user_id, v_row.kind,
    v_old_value, p_verified_value, v_old_masked, v_new_masked,
    v_row.verification_token_fingerprint, v_row.source, 'S6', null, false
  );

  -- ⑫ 原子写第三步：回填 S6（幂等）
  update public.rebind_requests r
     set status = 'S6', finished_at = v_now, updated_at = v_now
   where r.id = v_row.id and r.status = 'S5';
  get diagnostics v_changed = row_count;
  if v_changed = 0 then
    raise exception 'DB_FAILED_status_update' using errcode = '40001';
  end if;

  return query select v_audit_id, 'S6'::text, v_now;
end $$;

-- 权限：本人自助调用；anon 不给（平台建函数会自动授 anon，必须显式收口）
revoke all on function public.rebind_self_apply(text, text) from public;
grant execute on function public.rebind_self_apply(text, text) to authenticated;
revoke all on function public.rebind_self_apply(text, text) from anon;
