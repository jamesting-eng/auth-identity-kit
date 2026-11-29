-- ══════════════════════════════════════════════════════════════════════════════
-- Acme Auth Demo · V9 —— 自动化换绑数据底座 · **纯标准 PostgreSQL** 部分
-- 产出片：T01 · 与 `db/v9-rebind-rls.sql`（GRANT/RLS/POLICY/函数）、
--         `db/v9-rebind-rollback.sql`（成对回滚）**三件成套使用**
--
-- ⛔ **本批只写文件，不执行。** 真库 DDL 由创始人按门执行；本文档不声称云端已生效。
--
-- ── 一份文件管一件事（与 v6 / v7 / v8 分工逐字一致）────────────────────────────
--   | 文件 | 管什么 | 不管什么 |
--   |---|---|---|
--   | **本文件 `v9-rebind.sql`** | 表 / 索引 / CHECK 约束 | 不写 policy、不 enable RLS、不 GRANT、不写平台 uid 函数 |
--   | `db/v9-rebind-rls.sql` | GRANT / RLS / POLICY / 带 `auth.uid()` 的默认值与函数 | **不得出现 `CREATE TABLE`** |
--   | `db/v9-rebind-rollback.sql` | 按相反顺序 drop 上述全部对象 | 不重建、不改数据 |
--
-- ── 闸 1（会话注入，前端不可指定）─────────────────────────────────────────────
--   `rebind_requests.user_id` 的列默认值**不在本文件写**：平台特有的 uid 注入统一放
--   `v9-rebind-rls.sql`（`alter table … alter column user_id set default auth.uid()`）。
--   前端 INSERT 一个字节都不传 UID / status；两列分别由默认值 `auth.uid()` 与 `'S5'` 注入。
--   ⚠️ 平台 uid 是 text 不是 uuid，全文不得出现把 uid 强转 uuid 的写法。
--
-- ── A 方案口径（架构 §7-2 已拍板）────────────────────────────────────────────
--   · 平台验码在**前端**完成；本表只落 token 指纹/摘要，不落完整 token。
--   · `verification_code` 列仅保留兼容位，**恒为 NULL**，不承载任何当前实现。
--   · `verified_at` 是闸 3 的 24h 窗口起算点；`submitted_at` 只记 DB 收单行时刻。
--   · `old_value` 只是展示快照，**不作权限依据**；automation 以 auth.users 实读为准。
--
-- ── 可移植性 / 执行纪律（与 v6 / v7 同源）──────────────────────────────────────
--   1. 本文件只写标准 PostgreSQL；平台特有语法隔离在 rls 文件，迁移时本文件无需改。
--   2. 一次调用只发一条语句；`-- ▶ 语句 N` 分隔，按序逐条跑。
--   3. 幂等：全部 `if not exists`；建表与 RLS 是两道独立的门，本文件跑完 = 表存在但
--      **完全没有边界**，必须紧接着 apply `v9-rebind-rls.sql`。
-- ══════════════════════════════════════════════════════════════════════════════


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 1 节 · rebind_requests：待改库申请（产品 → automation 的唯一输入）
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 1
create table if not exists public.rebind_requests (
  id            text        primary key,  -- 'rbq_' 前缀，前端生成
  -- UID 由 rls 文件里的列默认值注入；本文件不写平台特有语法。
  user_id       text        not null,
  kind          text        not null,
  old_value     text,  -- 展示快照；automation 以 auth.users 实读为准
  new_value     text        not null,
  verification_id                 text not null,
  verification_code               text,  -- A 方案恒 NULL：明文码只在前端内存
  verification_token_fingerprint  text not null,  -- token 指纹/摘要，不存完整 token
  verified_at                     timestamptz,    -- 前端验码成功时刻；闸 3 起算点
  key_fingerprint text        not null,  -- publishableKey 后 8 位
  status        text        not null default 'S5',  -- 前端不能指定
  reason        text,        -- S7/S8 机器码，UI 映射三语文案
  source        text        not null default 'settings',
  submitted_at  timestamptz not null default now(),  -- DB 时钟：收单行时刻
  claimed_at    timestamptz, -- automation 认领时刻（2min 未结束视为 orphan 可重认）
  attempt_count integer     not null default 0,    -- 幂等与重试阈值（<3 才自动重试）
  finished_at   timestamptz, -- S6/S7/S8 回填时刻
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  constraint rebind_requests_kind_chk
    check (kind in ('email', 'phone')),
  -- new_value 格式白名单兜底：与 automation 闸 2 同一对正则，写错就进不了 S5 队列。
  constraint rebind_requests_new_value_fmt_chk
    check (
      (kind = 'email' and new_value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
      or (kind = 'phone' and new_value ~ '^\+86 \d{11}$')
    ),
  constraint rebind_requests_status_chk
    check (status in ('S5', 'S6', 'S7', 'S8')),
  constraint rebind_requests_reason_chk
    check (reason is null or reason in (
      'CODE_EXPIRED', 'TOKEN_MISMATCH', 'UID_CHANGED',
      'DB_FAILED', 'LOGIN_FAILED', 'MANUAL_REQUIRED'
    )),
  constraint rebind_requests_id_prefix_chk
    check (id ~ '^rbq_[0-9a-zA-Z]+$')
);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 2 节 · rebind_audit_log：换绑审计（**只追加**，参照 v7 的 admin_audit_log）
-- ──────────────────────────────────────────────────────────────────────────────
--   · 没有给 authenticated 的 insert/update/delete policy：写只经
--     `rebind_apply_result()`（见 v9-rebind-rls.sql），普通会话结构上写不进。
--   · 全文仅管理员可读；`old_value` / `new_value` 全文供 ⑥ 回滚原样取用，
--     用户侧与一般后台只读 masked 值。
--   · 改历史行不允许；回滚也只 INSERT 一条 `result='ROLLBACK'` 的新记录。

-- ▶ 语句 2
create table if not exists public.rebind_audit_log (
  id               text        primary key,  -- 'rba_' 前缀
  request_id       text        not null,     -- 关联 rebind_requests.id
  occurred_at      timestamptz not null default now(),
  actor            text        not null,     -- 'automation:rebind-v1' 或创始人 uid
  actor_kind       text        not null,     -- 'automation' | 'human'
  user_id          text        not null,     -- 目标 UID
  kind             text        not null,
  old_value        text,                     -- 全文，仅管理员可读
  new_value        text,
  old_value_masked text,                     -- 用户侧 / 一般后台只看这个
  new_value_masked text,
  token_fingerprint text,                    -- 指纹，不存完整 token / code / key
  source           text        not null default 'settings',
  result           text        not null,     -- 'S6' | 'S7' | 'S8' | 'ROLLBACK'
  reason           text,
  is_rolled_back   boolean     not null default false,

  constraint rebind_audit_log_actor_kind_chk
    check (actor_kind in ('automation', 'human')),
  constraint rebind_audit_log_kind_chk
    check (kind in ('email', 'phone')),
  constraint rebind_audit_log_result_chk
    check (result in ('S6', 'S7', 'S8', 'ROLLBACK')),
  constraint rebind_audit_log_reason_chk
    check (reason is null or reason in (
      'CODE_EXPIRED', 'TOKEN_MISMATCH', 'UID_CHANGED',
      'DB_FAILED', 'LOGIN_FAILED', 'MANUAL_REQUIRED'
    ))
);


-- ──────────────────────────────────────────────────────────────────────────────
-- 第 3 节 · 索引：只为已存在的查询路径而建（照 v7-admin-console 第 2 节纪律）
-- ──────────────────────────────────────────────────────────────────────────────

-- ▶ 语句 3  服务 `listMyRequests()`：按本人 + 提交时间倒序
create index if not exists rebind_requests_user_submitted_idx
  on public.rebind_requests (user_id, submitted_at desc);

-- ▶ 语句 4  服务 automation 队列：只扫 S5，按提交时间正序（先到先处理）
create index if not exists rebind_requests_s5_queue_idx
  on public.rebind_requests (status, submitted_at)
  where status = 'S5';

-- ▶ 语句 5  服务审计页按时间倒序翻页
create index if not exists rebind_audit_log_occurred_idx
  on public.rebind_audit_log (occurred_at desc);

-- ▶ 语句 6  服务按申请id查审计（S8 客服追溯 / 回滚取证）
create index if not exists rebind_audit_log_request_idx
  on public.rebind_audit_log (request_id);
