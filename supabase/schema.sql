-- FIRSTONE HRMS — Supabase schema
-- 在 Supabase 项目的 SQL Editor 里整份贴上执行一次即可。
-- 执行顺序:先建 profiles,再建 7 张业务表,最后设 RLS。

create extension if not exists pgcrypto;

-- ============================================================
-- 1. profiles(跟 auth.users 一对一,存 role)
-- ============================================================
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','boss')),
  display_name text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles_select_own"
  on public.profiles for select
  using (auth.uid() = id);

-- 判断当前登入用户角色的辅助函数(security definer 绕开 RLS 递归问题)
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  );
$$;

create or replace function public.is_boss()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'boss'
  );
$$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================
-- 2. employees 员工资料
-- ============================================================
create table public.employees (
  id uuid primary key default gen_random_uuid(),
  nric text,
  ic_file_url text,
  name_en text not null,
  name_cn text,
  gender text,
  nationality text,
  email text,
  contact text,
  address text,
  company text,
  department text,
  position text,
  join_date date,
  employee_type text,               -- '正式员工' / '兼职'
  has_payslip text,                 -- '有Payslip' / '无Payslip'
  payment_method text,              -- '银行转账' / '现金'
  basic_salary numeric default 0,
  allowance numeric default 0,
  hourly_rate numeric default 0,
  annual_leave_override numeric,    -- 留空则按年资自动算
  emergency_name text,
  emergency_number text,
  emergency_rel text,
  bank_name text,
  account_holder text,
  bank_account_number text,
  kwsp_number text,
  pcb_number text,
  status text not null default '在职',  -- '在职' / '离职',离职不删除
  resign_date date,                     -- 离职日期,留空的话薪水计算没办法判断哪几个月该算他
  no_benefits boolean not null default false,  -- 人头员工:不享有假期/MC/借支等福利,只在薪水计算出现
  cost_branch text,                     -- 实际成本归属:留空=跟公司一样,或 'FIRSTONE'/'CS FIRSTONE'/'split'(两间平分)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_employees_updated_at
  before update on public.employees
  for each row execute function public.set_updated_at();

-- ============================================================
-- 3. payroll_records 月薪水记录(一行 = 一个员工某月的输入)
-- ============================================================
create table public.payroll_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  month text not null,              -- 'YYYY-MM'
  basic_salary numeric,             -- 留空(null)=沿用员工资料的底薪;有填值=这个月手动覆盖(例如离职员工最后一个月)
  allowance numeric default 0,
  ph_days numeric default 0,
  ot_hours numeric default 0,
  ot_amount_override numeric,       -- 留空(null)=照 底薪/26/10×小时×1.5 公式算;有填值=直接用这个金额,不套公式
  team_bonus numeric default 0,
  commission_sharing numeric default 0,
  bonus numeric default 0,
  other_adjustment numeric default 0, -- 不常见的临时调整(上月补扣补发等,真的会影响这个月实拿薪水的),正数=加钱,负数=扣钱,配合备注栏写原因
  mistake_amount numeric default 0,   -- 员工犯错金额,纯粹记录给老板看,不影响净工资、也不计入公司总支出
  epf_socso numeric default 0,
  pcb numeric default 0,
  employer_epf_socso numeric default 0, -- 老板要出的EPF/SOCSO/EIS,纯粹记录公司真正成本,不影响员工净工资
  hours numeric default 0,          -- 兼职员工时数
  hourly_rate numeric,              -- 留空(null)=沿用员工资料的时薪;有填值=这个月锁住的时薪(之后员工资料涨薪不会往回改旧月份)
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (employee_id, month)
);

create trigger trg_payroll_updated_at
  before update on public.payroll_records
  for each row execute function public.set_updated_at();

-- ============================================================
-- 4. mc_claims 医药费报销
-- ============================================================
create table public.mc_claims (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  date date not null,
  bill_amount numeric not null default 0,
  claim_amount numeric not null default 0,
  clinic text,
  receipt_url text,
  notes text,
  created_at timestamptz not null default now()
);

-- ============================================================
-- 5. loan_records 借支/还款记录
-- ============================================================
create table public.loan_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  type text not null check (type in ('borrow','repay')),
  date date not null,
  amount numeric not null default 0,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_loan_updated_at
  before update on public.loan_records
  for each row execute function public.set_updated_at();

-- ============================================================
-- 6. attendance_late 迟到记录 / attendance_ot OT记录
-- ============================================================
create table public.attendance_late (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  date date not null,
  time text,                        -- 打卡时间文字,例如 "10.12AM"
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_late_updated_at
  before update on public.attendance_late
  for each row execute function public.set_updated_at();

create table public.attendance_ot (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  date date not null,
  time text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_ot_updated_at
  before update on public.attendance_ot
  for each row execute function public.set_updated_at();

-- ============================================================
-- 7. leave_records 请假记录
-- ============================================================
create table public.leave_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  type text not null,               -- 年假/病假/丧假/紧急事假/产假/陪产假/无薪假/其他
  start_date date not null,
  end_date date,
  days numeric not null default 0,  -- 支持 0.5 半天
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_leave_updated_at
  before update on public.leave_records
  for each row execute function public.set_updated_at();

-- ============================================================
-- 8. leave_carry 年假结转记录
-- ============================================================
create table public.leave_carry (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  from_year text not null,
  to_year text not null,
  days numeric not null default 0,
  created_at timestamptz not null default now(),
  unique (employee_id, to_year)
);

-- ============================================================
-- 9. ph_records PH假期换钱/换假期记录
-- ============================================================
create table public.ph_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  company text,
  batch_month text not null,        -- 'YYYY-MM',这批PH对应哪个年月
  description text,                 -- 例如"国庆日调假"
  days numeric not null default 1,
  choice text not null check (choice in ('cash','leave')),  -- 'cash'=换钱, 'leave'=换假期
  created_at timestamptz not null default now()
);

-- ============================================================
-- 10. employee_changes 员工资料变更记录(生效日)
--     薪水/员工类型/公司/成本归属/部门/职位 改的时候会问几号开始生效,
--     薪水计算按月份查「那个月该用的值」。每个栏位第一次变更时会多存一笔
--     effective_date = 1900-01-01 的起始值(改之前的旧值)。
-- ============================================================
create table public.employee_changes (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  field text not null,              -- 'employeeType','basicSalary','allowance','hourlyRate','company','costBranch','department','position'
  effective_date date not null,     -- 从这天所在的月份起套用;1900-01-01 = 起始值
  value text,                       -- 一律存成文字,读出来再按栏位转数字
  created_at timestamptz not null default now(),
  unique (employee_id, field, effective_date)
);

-- ============================================================
-- 11. 排班打卡对账(独立页面 /attendance-reconcile,有自己的员工名单,不读 employees 表)
-- ============================================================
-- 员工名单(每间店一份)
create table public.att_staff (
  id uuid primary key default gen_random_uuid(),
  store text not null check (store in ('fo','cs','fo-boh','cs-boh')),  -- fo/cs = 前场 FOH;fo-boh/cs-boh = 后厨 BOH
  sort_order int not null default 0,
  name text not null default '',
  punch_name text,
  punch_name2 text,
  punch_mode text not null default '' check (punch_mode in ('','io','weio')),
  is_pt boolean not null default false,   -- 兼职 PT:迟到只记录,不扣款
  created_at timestamptz default now()
);

-- 排班表:每位员工每个月一行,codes 是长度 31 的阵列,空格为 ''
create table public.att_roster (
  store text not null,
  month text not null,              -- 'YYYY-MM'
  staff_id uuid not null references public.att_staff(id) on delete cascade,
  codes jsonb not null default '[]',
  updated_at timestamptz default now(),
  primary key (store, month, staff_id)
);

-- 待核对的更正/备注
create table public.att_override (
  store text not null,
  month text not null,
  staff_id uuid not null references public.att_staff(id) on delete cascade,
  day int not null check (day between 1 and 31),
  times text not null default '',   -- '10:02 15:00 16:40 22:00'
  note text not null default '',
  paid_hours numeric,                -- 兼职 PT 出粮时数(迟到/提早下班的日子由人工填)
  ot_ok boolean,                     -- OT 要人工确认:true 算、false 不算、空 还没看
  updated_at timestamptz default now(),
  primary key (store, month, staff_id, day)
);

-- 打卡资料(解析后的结果):每间店每个月,打卡机一份、FeedMe 一份
create table public.att_punch (
  store text not null,
  month text not null,
  source text not null check (source in ('machine','feedme')),
  file_name text,
  format text,
  people jsonb not null,
  uploaded_at timestamptz default now(),
  primary key (store, month, source)
);

-- 排班员工名单配对 HRMS 员工(请假核对、迟到/OT 同步用)
alter table public.att_staff add column if not exists emp_id uuid references public.employees(id) on delete set null;

-- 打卡比对里按过「忽略」的迟到 / OT
create table public.att_sync_skip (
  emp_id uuid not null references public.employees(id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('late','ot')),
  created_at timestamptz default now(),
  primary key (emp_id, date, kind)
);

-- ============================================================
-- RLS:所有业务表一律 admin 全权限、boss 只读
-- ============================================================
do $$
declare
  t text;
begin
  foreach t in array array[
    'employees','payroll_records','mc_claims','loan_records',
    'attendance_late','attendance_ot','leave_records','leave_carry','ph_records','employee_changes',
    'att_staff','att_roster','att_override','att_punch','att_sync_skip'
  ]
  loop
    execute format('alter table public.%I enable row level security;', t);
    execute format('create policy "%1$s_select" on public.%1$s for select using (is_admin() or is_boss());', t);
    execute format('create policy "%1$s_insert" on public.%1$s for insert with check (is_admin());', t);
    execute format('create policy "%1$s_update" on public.%1$s for update using (is_admin()) with check (is_admin());', t);
    execute format('create policy "%1$s_delete" on public.%1$s for delete using (is_admin());', t);
  end loop;
end $$;

-- ============================================================
-- 建好之后手动做的事(Supabase 后台操作,SQL 做不到):
-- 1. Authentication → Users → 新增 2 个用户(admin 的 email + boss 的 email,各设一个密码)
-- 2. 记下这两个用户的 UUID(Users 列表点进去可以看到 id)
-- 3. 回到 SQL Editor 执行(把下面的 UUID 换成真的):
--
--    insert into public.profiles (id, role, display_name) values
--      ('<admin-user-uuid>', 'admin', 'Jolee'),
--      ('<boss-user-uuid>', 'boss', '老板');
-- ============================================================
