begin;

create function palette_private.import_property_csv(p_rows jsonb)
returns table (row_number integer, customer_number text, property_number text, status text, reason text)
language plpgsql security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or (select public.current_role()) is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then
  raise exception '物件CSVの形式が不正です' using errcode='22023';
 end if;
 if jsonb_array_length(p_rows) not between 1 and 1000 or pg_column_size(p_rows) > 262144 then
  raise exception '物件CSVは1回に1000行まで取り込めます' using errcode='22023';
 end if;

 -- Serialize against account changes so checked customers stay eligible until commit.
 perform pg_catalog.pg_advisory_xact_lock(783101821);
 if (select public.current_role()) is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;

 -- Existing manual inserts also write this table. Keep the before-state and results consistent.
 lock table public.properties in share row exclusive mode;
 return query
 with normalized as (
  select x.ordinality,
   case when x.entry->>'row_number' ~ '^[1-9][0-9]{0,7}$'
    then (x.entry->>'row_number')::integer else x.ordinality::integer + 1 end as line_number,
   case when jsonb_typeof(x.entry->'customer_number')='string'
    then upper(btrim(x.entry->>'customer_number')) end as customer_code,
   case when jsonb_typeof(x.entry->'property_number')='string'
    then upper(btrim(x.entry->>'property_number')) end as property_code
  from jsonb_array_elements(p_rows) with ordinality as x(entry,ordinality)
 ), counted as (
  select n.*, count(*) over (partition by n.property_code) as occurrences from normalized n
 ), matched as materialized (
  select n.*, customer.id as customer_id, existing.id as existing_id,
   case
    when n.customer_code is null or n.customer_code !~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'
     then '顧客番号の形式が不正です'
    when n.property_code is null or n.property_code !~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'
     then '物件番号の形式が不正です'
    when n.occurrences > 1 then 'CSV内で同じ物件番号が複数指定されています'
    when customer.id is null then '顧客番号に対応するアカウントが見つかりません'
    when not customer.active or customer.deleted_at is not null then '顧客アカウントは停止または削除されています'
   end as skip_reason
  from counted n
  left join public.profiles customer on customer.customer_number=n.customer_code and customer.role='customer'
  left join public.properties existing on existing.property_number=n.property_code
 ), changed as (
  insert into public.properties as p (property_number,customer_id)
  select m.property_code,m.customer_id from matched m where m.skip_reason is null
  order by m.property_code
  on conflict on constraint properties_property_number_unique
  do update set customer_id=excluded.customer_id where p.customer_id is distinct from excluded.customer_id
  returning p.property_number
 )
 select m.line_number,m.customer_code,m.property_code,
  case when m.skip_reason is not null then 'skipped'
   when ch.property_number is null then 'unchanged'
   when m.existing_id is null then 'created'
   else 'updated' end,
  m.skip_reason
 from matched m left join changed ch on ch.property_number=m.property_code
 order by m.ordinality;
end;
$$;

revoke all on function palette_private.import_property_csv(jsonb) from public,anon,authenticated;
grant execute on function palette_private.import_property_csv(jsonb) to authenticated;

create function public.import_property_csv(p_rows jsonb)
returns table (row_number integer, customer_number text, property_number text, status text, reason text)
language sql security invoker set search_path='' as $$
 select * from palette_private.import_property_csv(p_rows);
$$;
revoke all on function public.import_property_csv(jsonb) from public,anon,authenticated;
grant execute on function public.import_property_csv(jsonb) to authenticated;
notify pgrst,'reload schema';

commit;

