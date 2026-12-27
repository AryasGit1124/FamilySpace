-- 撤销导入 RPC：按 batch_id 整批删除
-- 用法：Supabase Dashboard → SQL Editor → 粘贴执行；可重复执行
--
-- 背景（2026-12 修复）：
--   前端原先直接 delete from bill_ods where batch_id = ...
--   但 bill_dwd.ods_id 指向 bill_ods 的外键是 ON DELETE SET NULL，
--   删除 bill_ods 时会把 bill_dwd.ods_id 置空；而 bill_dwd 上的
--   check 约束 bill_dwd_ods_source_check 要求 entry_source = 'import'
--   的行必须有 ods_id，于是报错：
--     new row for relation "bill_dwd" violates check constraint
--     "bill_dwd_ods_source_check"
--   并回滚整笔删除，撤销失败。
--
-- 处理：改为按 bill_dwd_drop → bill_dwd → bill_ods 的顺序删除，
--   dwd 行先消失，外键置空永远不会发生。
--
-- 诊断（可选，想核对外键定义时单独执行）：
--   select c.conname, pg_get_constraintdef(c.oid) as definition
--     from pg_constraint c
--    where c.conrelid = 'public.bill_dwd'::regclass
--      and c.contype = 'f'
--    order by c.conname;

create or replace function public.delete_bill_batch(p_batch_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_family_id  uuid := public.current_family_id();
    v_dwd_count  integer := 0;
    v_drop_count integer := 0;
    v_ods_count  integer := 0;
begin
    if p_batch_id is null or trim(p_batch_id) = '' then
        raise exception 'batch_id 不能为空';
    end if;

    if v_family_id is null then
        raise exception '当前账号没有关联家庭';
    end if;

    -- 1. 先删剔除行
    --    除了本批次，还要删 ods_id 指向本批次原始行的残留行：
    --    重复导入覆盖时 batch_id 会被改成新批次，只按 batch_id 删会漏。
    delete from public.bill_dwd_drop d
     where d.family_id = v_family_id
       and (
         d.batch_id = p_batch_id
         or d.ods_id in (
           select o.id from public.bill_ods o
            where o.batch_id = p_batch_id and o.family_id = v_family_id
         )
       );
    get diagnostics v_drop_count = row_count;

    -- 2. 再删有效行（必须在 bill_ods 之前，否则外键会尝试置空 ods_id）
    delete from public.bill_dwd d
     where d.family_id = v_family_id
       and (
         d.batch_id = p_batch_id
         or d.ods_id in (
           select o.id from public.bill_ods o
            where o.batch_id = p_batch_id and o.family_id = v_family_id
         )
       );
    get diagnostics v_dwd_count = row_count;

    -- 3. 最后删原始行
    delete from public.bill_ods o
     where o.batch_id = p_batch_id
       and o.family_id = v_family_id;
    get diagnostics v_ods_count = row_count;

    return jsonb_build_object(
        'success', true,
        'batch_id', p_batch_id,
        'ods_count', v_ods_count,
        'dwd_count', v_dwd_count,
        'drop_count', v_drop_count
    );
end;
$$;

comment on function public.delete_bill_batch(text) is
  '撤销一次导入：按 batch_id 顺序删除 bill_dwd_drop / bill_dwd / bill_ods，返回各表删除条数。';

grant execute on function public.delete_bill_batch(text) to authenticated;

notify pgrst, 'reload schema';
