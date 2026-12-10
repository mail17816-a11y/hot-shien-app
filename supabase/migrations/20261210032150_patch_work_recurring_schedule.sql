begin;

-- Keep the previous customer's contracts and invoice references when a property changes hands.
alter table public.customer_contracts drop constraint customer_contracts_property_id_service_code_key;
alter table public.customer_contracts add unique (property_id, customer_id, service_code);

create table public.property_work_plan_versions (
 property_id uuid not null references public.properties(id),
 customer_id uuid not null references public.profiles(id),
 effective_from date not null check (extract(day from effective_from)=1),
 revision bigint not null check (revision>0),
 patrol text not null check (patrol ~ '^[01]{12}$'),
 mail_photo text not null check (mail_photo ~ '^[01]{12}$'),
 mail_forward text not null check (mail_forward ~ '^[01]{12}$'),
 light_work_units integer[] not null check (
  cardinality(light_work_units)=12 and array_position(light_work_units,null) is null
  and 0<=all(light_work_units)
 ),
 primary key (property_id,customer_id,effective_from)
);
alter table public.property_work_plan_versions enable row level security;
revoke all on public.property_work_plan_versions from public,anon,authenticated;
grant select on public.property_work_plan_versions to authenticated;
create policy property_work_plan_versions_admin_read on public.property_work_plan_versions
 for select to authenticated using ((select public.current_role())='admin');

create function palette_private.import_work_plan_csv(p_rows jsonb)
returns table (row_number integer, customer_number text, property_number text, effective_from text, status text, reason text)
language plpgsql security definer set search_path='' as $$
declare
 entry jsonb;
 customer uuid;
 property uuid;
 start_month date;
 source_revision bigint;
 units integer[];
 previous public.property_work_plan_versions%rowtype;
begin
 if (select auth.uid()) is null or (select public.current_role()) is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then
  raise exception '作業予定CSVの形式が不正です' using errcode='22023';
 end if;
 if jsonb_array_length(p_rows) not between 1 and 1000 or pg_column_size(p_rows)>524288 then
  raise exception '作業予定CSVは1回に1000行まで取り込めます' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(783101821);
 perform pg_advisory_xact_lock(783101822);
 if (select public.current_role()) is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 lock table public.properties in share mode;

 for entry in select value from jsonb_array_elements(p_rows) loop
  row_number:=case when entry->>'row_number' ~ '^[1-9][0-9]{0,7}$' then (entry->>'row_number')::integer end;
  customer_number:=upper(btrim(entry->>'customer_number'));
  property_number:=upper(btrim(entry->>'property_number'));
  effective_from:=entry->>'effective_from';
  status:='skipped';
  reason:=null;
  if customer_number is null or customer_number !~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'
   or property_number is null or property_number !~ '^[A-Z0-9][A-Z0-9_-]{0,63}$' then
   reason:='顧客番号または物件番号の形式が不正です';
  elsif effective_from is null or effective_from !~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'
   or coalesce(entry->>'revision','') !~ '^[1-9][0-9]{0,14}$' then
   reason:='適用開始月または更新番号の形式が不正です';
  elsif coalesce(entry->>'patrol','') !~ '^[01]{12}$'
   or coalesce(entry->>'mail_photo','') !~ '^[01]{12}$'
   or coalesce(entry->>'mail_forward','') !~ '^[01]{12}$'
   or coalesce(entry->>'light_work_units','') !~ '^[0-9]{1,10}(\|[0-9]{1,10}){11}$' then
   reason:='1月から12月までの予定の形式が不正です';
  elsif exists(select 1 from unnest(string_to_array(entry->>'light_work_units','|')) as u(value)
               where u.value::bigint>2147483647) then
   reason:='軽作業の単位数が上限を超えています';
  elsif (select count(*) from jsonb_array_elements(p_rows) as x(value)
         where upper(btrim(x.value->>'property_number'))=property_number
          and x.value->>'effective_from'=effective_from)>1 then
   reason:='CSVに同じ物件・適用開始月の予定が複数あります';
  end if;
  if reason is not null then return next; continue; end if;

  select u.id into customer from public.profiles u
   where u.customer_number=import_work_plan_csv.customer_number and u.role='customer' and u.active and u.deleted_at is null;
  select p.id into property from public.properties p
   where p.property_number=import_work_plan_csv.property_number and p.customer_id=customer;
  if customer is null or property is null then
   reason:=case when customer is null then '利用中の顧客アカウントが見つかりません'
    else '物件が未登録、またはWebの紐づけ先が一致しません。物件CSVを先に取り込んでください' end;
   return next;
   continue;
  end if;

  start_month:=(effective_from||'-01')::date;
  source_revision:=(entry->>'revision')::bigint;
  units:=string_to_array(entry->>'light_work_units','|')::integer[];
  select v.* into previous from public.property_work_plan_versions v
   where v.property_id=property and v.customer_id=customer and v.effective_from=start_month;
  if found and previous.revision>=source_revision then
   if previous.revision=source_revision and previous.patrol=entry->>'patrol'
    and previous.mail_photo=entry->>'mail_photo' and previous.mail_forward=entry->>'mail_forward'
    and previous.light_work_units=units then
    status:='unchanged';
   else
    reason:='Webに同じ適用開始月の新しい予定があります';
   end if;
   return next;
   continue;
  end if;

  insert into public.customer_contracts (property_id,customer_id,service_code,item)
  select property,customer,work.code,work.label
  from (values
   ('patrol','定期巡回',(entry->>'patrol') like '%1%'),
   ('mail_photo','郵便物画像報告',(entry->>'mail_photo') like '%1%'),
   ('mail_forward','郵便物転送',(entry->>'mail_forward') like '%1%'),
   ('light_work','除草・清掃等',0<any(units))
  ) as work(code,label,planned)
  where work.planned
  on conflict (property_id,customer_id,service_code) do nothing;

  insert into public.property_work_plan_versions as v
   (property_id,customer_id,effective_from,revision,patrol,mail_photo,mail_forward,light_work_units)
  values(property,customer,start_month,source_revision,entry->>'patrol',entry->>'mail_photo',entry->>'mail_forward',units)
  on conflict on constraint property_work_plan_versions_pkey do update
  set revision=excluded.revision,patrol=excluded.patrol,mail_photo=excluded.mail_photo,
   mail_forward=excluded.mail_forward,light_work_units=excluded.light_work_units;
  status:='updated';
  return next;
 end loop;
end;
$$;

create function public.import_work_plan_csv(p_rows jsonb)
returns table (row_number integer, customer_number text, property_number text, effective_from text, status text, reason text)
language sql security invoker set search_path='' as $$
 select * from palette_private.import_work_plan_csv(p_rows);
$$;
revoke all on function palette_private.import_work_plan_csv(jsonb),public.import_work_plan_csv(jsonb) from public,anon,authenticated;
grant execute on function palette_private.import_work_plan_csv(jsonb),public.import_work_plan_csv(jsonb) to authenticated;

-- Imported work applies from the latest effective month. Legacy schedules still cover
-- earlier months and the separately contracted system fee.
create function palette_private.effective_planned_work(p_month date)
returns table (contract_id uuid, planned_units integer)
language sql stable security invoker set search_path='' as $$
 select c.id, case when c.service_code='light_work' then v.light_work_units[m.month] end
 from public.customer_contracts c
 join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
 cross join lateral (select extract(month from p_month)::integer as month) m
 left join lateral (
  select versions.* from public.property_work_plan_versions versions
  where versions.property_id=c.property_id and versions.customer_id=c.customer_id
   and versions.effective_from<=p_month and c.service_code<>'system'
  order by versions.effective_from desc limit 1
 ) v on true
 left join public.service_schedule_months legacy
  on legacy.contract_id=c.id and legacy.period=p_month and v.property_id is null
 where case when v.property_id is null then coalesce(legacy.planned,false)
  else case c.service_code
   when 'patrol' then substr(v.patrol,m.month,1)='1'
   when 'mail_photo' then substr(v.mail_photo,m.month,1)='1'
   when 'mail_forward' then substr(v.mail_forward,m.month,1)='1'
   when 'light_work' then v.light_work_units[m.month]>0
   else false end
 end;
$$;
revoke all on function palette_private.effective_planned_work(date) from public,anon,authenticated;
grant execute on function palette_private.effective_planned_work(date) to authenticated;

create or replace function palette_private.staff_work_schedule(p_month date)
returns table (contract_id uuid, property_id uuid, property_number text, service_code text, item text)
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or coalesce(public.current_role(),'') not in ('admin','worker') then
  raise exception '作業予定を閲覧できません' using errcode='42501';
 end if;
 if p_month is null or extract(day from p_month)<>1 then
  raise exception '対象月を指定してください';
 end if;
 return query
 select c.id, p.id, p.property_number, c.service_code, case when s.planned_units is not null then c.item || '（予定 ' || s.planned_units || ' 単位）' else c.item end
 from palette_private.effective_planned_work(p_month) s
 join public.customer_contracts c on c.id=s.contract_id
 join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
 where c.service_code<>'system';
end;
$$;

create or replace function public.preview_monthly_billing(p_month date) returns jsonb
 language plpgsql stable security invoker set search_path='' as $$
declare
 month_end date;
 result jsonb;
begin
 if public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_month is null or extract(day from p_month)<>1 then raise exception '請求対象月が不正です'; end if;
 month_end:=(p_month+interval '1 month - 1 day')::date;

 with planned_work as (
  select distinct c.customer_id
  from palette_private.effective_planned_work(p_month) s
  join public.customer_contracts c on c.id=s.contract_id
  join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
  where (c.service_code='system' or exists (
    select 1 from public.reports r
    where r.property_id=c.property_id
     and r.performed_on between p_month and month_end
     and r.publication_status='published' and r.work_status='completed'
     and case c.service_code
      when 'patrol' then r.kind='定期巡回'
      when 'light_work' then r.kind in ('除草・清掃','除草・清掃等')
      when 'mail' then r.kind='郵便物対応'
      when 'mail_photo' then r.kind='郵便物画像報告'
      when 'mail_forward' then r.kind='郵便物転送'
      else false
     end
   ))
 ), eligible_expenses as (
  select p.customer_id, jsonb_agg(jsonb_build_object(
   'id', e.id, 'item', e.item, 'amount_yen', e.amount_yen,
   'property_number', p.property_number, 'performed_on', r.performed_on
  ) order by r.performed_on,p.property_number,e.id) as expenses
  from public.report_expenses e
  join public.reports r on r.id=e.report_id
  join public.properties p on p.id=r.property_id
  where e.billed_at is null and r.publication_status='published' and r.performed_on<=month_end
  group by p.customer_id
 )
 select coalesce(jsonb_agg(jsonb_build_object(
  'customer_id', u.id, 'customer_number', u.customer_number, 'has_work', w.customer_id is not null,
  'status', case i.status when 'draft' then 'existing_draft' when 'published' then 'existing_published'
   else case when w.customer_id is not null or e.expenses is not null then 'ready' else 'no_items' end end,
  'expenses', case when i.id is null then coalesce(e.expenses,'[]'::jsonb) else '[]'::jsonb end
 ) order by u.customer_number), '[]'::jsonb) into result
 from public.profiles u
 left join planned_work w on w.customer_id=u.id
 left join eligible_expenses e on e.customer_id=u.id
 left join public.billing_invoices i on i.customer_id=u.id and i.period=p_month and i.status<>'cancelled'
 where u.role='customer' and u.active and u.deleted_at is null;

 return result;
end; $$;

create or replace function palette_private.billing_action(p_action text,p_data jsonb) returns uuid
 language plpgsql security definer set search_path='' as $$
declare
 result_id uuid; customer uuid; prop uuid; month date; month_end date;
 old_invoice public.billing_invoices; selected_expenses uuid[]; old_expenses uuid[];
 expense_count integer;
 service text; schedule_year integer; price integer;
 selected_months smallint[]; saved_months smallint[]; expected_months smallint[];
 missing_rate text;
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=auth.uid() for share;
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_action='rate' then
  service := p_data->>'service_code';
  month := (p_data->>'effective_from')::date;
  price := (p_data->>'amount_yen')::integer;
  if service is null or month is null or extract(day from month) <> 1 or price is null then
   raise exception 'サービス・料金適用月・金額を指定してください';
  end if;
  insert into public.service_rates(service_code, effective_from, amount_yen)
  values (service, month, price)
  on conflict (service_code, effective_from) do update set amount_yen=excluded.amount_yen
  returning id into result_id;

 elsif p_action='contract' then
  customer := (p_data->>'customer_id')::uuid;
  prop := (p_data->>'property_id')::uuid;
  schedule_year := (p_data->>'year')::integer;
  if schedule_year is null or schedule_year not between 1900 and 9999 then
   raise exception '対象年を指定してください';
  end if;
  if not exists(select 1 from public.profiles where id=customer and role='customer' and active and deleted_at is null) or
     not exists(select 1 from public.properties where id=prop and customer_id=customer) then
   raise exception '対象顧客の物件を指定してください';
  end if;
  if jsonb_typeof(p_data->'months') is distinct from 'array' then
   raise exception '提供予定月の指定が不正です';
  end if;
  select coalesce(array_agg(distinct value::smallint order by value::smallint), '{}'::smallint[])
  into selected_months from jsonb_array_elements_text(p_data->'months');
  if array_position(selected_months, null) is not null
     or not selected_months <@ array[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[] then
   raise exception '提供予定月は1〜12月から指定してください';
  end if;

  result_id := nullif(p_data->>'id','')::uuid;
  if result_id is null then
   service := p_data->>'service_code';
  else
   select c.service_code into service from public.customer_contracts c
   where c.id=result_id and c.customer_id=customer and c.property_id=prop;
  end if;
  if service<>'system' and exists(
   select 1 from public.property_work_plan_versions v
   where v.property_id=prop and v.customer_id=customer
  ) then
   raise exception '通常の作業予定はPatch-workで更新し、作業予定CSVを取り込んでください';
  end if;
  if result_id is null then
   insert into public.customer_contracts(customer_id, property_id, service_code, item, normal_months)
   values (customer, prop, service, case service
    when 'system' then 'システム利用料'
    when 'patrol' then '巡回点検'
    when 'light_work' then '除草・清掃等'
    when 'mail' then '郵便物対応'
    when 'mail_photo' then '郵便物画像報告'
    when 'mail_forward' then '郵便物転送'
   end, selected_months)
   returning id into result_id;
  else
   if not exists(select 1 from public.customer_contracts where id=result_id and customer_id=customer and property_id=prop) then
    raise exception '契約が見つかりません。顧客・物件は変更できません';
   end if;
   if jsonb_typeof(p_data->'expected_months') = 'array' then
    select coalesce(array_agg(distinct value::smallint order by value::smallint), '{}'::smallint[])
    into expected_months from jsonb_array_elements_text(p_data->'expected_months');
   end if;
   select case when count(*) > 0 then coalesce(
    array_agg(extract(month from period)::smallint order by period) filter (where planned),
    '{}'::smallint[]
   ) end into saved_months
   from public.service_schedule_months
   where contract_id=result_id and period between make_date(schedule_year,1,1) and make_date(schedule_year,12,1);
   if saved_months is distinct from expected_months then
    raise exception '提供予定が変更されています。再読み込みしてください';
   end if;
   if p_data->>'update_normal' = 'true' then
    update public.customer_contracts set normal_months=selected_months where id=result_id;
   end if;
  end if;

  insert into public.service_schedule_months(contract_id, period, planned)
  select result_id, make_date(schedule_year, m, 1), m::smallint=any(selected_months)
  from generate_series(1,12) as m
  on conflict (contract_id, period) do update set planned=excluded.planned
  where service_schedule_months.planned is distinct from excluded.planned;
 elsif p_action='invoice' then
  customer:=(p_data->>'customer_id')::uuid;
  month:=(p_data->>'period')::date;
  if month is null or extract(day from month)<>1 then raise exception '請求対象月が不正です'; end if;
  month_end:=(month+interval '1 month - 1 day')::date;
  if not exists(select 1 from public.profiles where id=customer and role='customer' and active and deleted_at is null) then raise exception '有効な顧客を指定してください'; end if;
  if jsonb_typeof(p_data->'expense_ids') is distinct from 'array' then raise exception '実費の選択が不正です'; end if;
  select coalesce(array_agg(distinct value::uuid),'{}'::uuid[]) into selected_expenses from jsonb_array_elements_text(p_data->'expense_ids');
  select * into old_invoice from public.billing_invoices where customer_id=customer and period=month and status<>'cancelled' for update;
  if found then
   if old_invoice.status='published' then raise exception 'この月の請求情報は公開済みです'; end if;
   result_id:=old_invoice.id;
   select coalesce(array_agg(expense_id) filter(where expense_id is not null),'{}'::uuid[]) into old_expenses from public.billing_lines where invoice_id=result_id;
   perform 1 from public.report_expenses where id=any(old_expenses) for update;
   delete from public.billing_lines where invoice_id=result_id;
   update public.report_expenses set billed_at=null where id=any(old_expenses);
  else
   insert into public.billing_invoices(customer_id,period) values(customer,month) returning id into result_id;
  end if;
  with billable as (
   select c.id, c.property_id, p.property_number, c.item, rate.amount_yen
   from palette_private.effective_planned_work(month) schedule
   join public.customer_contracts c on c.id=schedule.contract_id
   join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
   left join lateral (
    select amount_yen from public.service_rates
    where service_code=c.service_code and effective_from<=month
    order by effective_from desc limit 1
   ) rate on true
   where c.customer_id=customer
    and (c.service_code='system' or exists (
     select 1 from public.reports r
     where r.property_id=c.property_id
      and case c.service_code
       when 'patrol' then r.kind='定期巡回'
       when 'light_work' then r.kind in ('除草・清掃','除草・清掃等')
       when 'mail' then r.kind='郵便物対応'
       when 'mail_photo' then r.kind='郵便物画像報告'
       when 'mail_forward' then r.kind='郵便物転送'
       else false
      end
      and r.performed_on between month and month_end
      and r.publication_status='published' and r.work_status='completed'
    ))
  ), inserted as (
   insert into public.billing_lines(invoice_id,property_id,property_number,category,item,amount_yen,contract_id)
   select result_id,property_id,property_number,'subscription',item,amount_yen,id
   from billable where amount_yen is not null
  )
  select min(item) into missing_rate from billable where amount_yen is null;
  if missing_rate is not null then
   raise exception '対象月の共通料金が未登録です（%）', missing_rate;
  end if;
  perform 1 from public.report_expenses where id=any(selected_expenses) order by id for update;
  select count(*) into expense_count from public.report_expenses e join public.reports r on r.id=e.report_id join public.properties p on p.id=r.property_id
   where e.id=any(selected_expenses) and e.billed_at is null and p.customer_id=customer and r.publication_status='published' and r.performed_on<=month_end;
  if expense_count<>cardinality(selected_expenses) then raise exception '選択した実費は請求済み、対象月より後、または別の顧客の明細です'; end if;
  insert into public.billing_lines(invoice_id,property_id,property_number,category,item,amount_yen,expense_id)
   select result_id,p.id,p.property_number,'expense',e.item,e.amount_yen,e.id
   from public.report_expenses e join public.reports r on r.id=e.report_id join public.properties p on p.id=r.property_id where e.id=any(selected_expenses);
  if not exists(select 1 from public.billing_lines where invoice_id=result_id) then raise exception '請求対象の契約・実費がありません'; end if;
  update public.report_expenses set billed_at=clock_timestamp() where id=any(selected_expenses);
 elsif p_action='cancel' then
  result_id:=(p_data->>'id')::uuid;
  customer:=(p_data->>'customer_id')::uuid;
  select * into old_invoice from public.billing_invoices where id=result_id and customer_id=customer for update;
  if not found or old_invoice.status<>'published' then raise exception '選択した顧客の公開済み請求情報だけを撤回できます'; end if;
  select coalesce(array_agg(expense_id) filter(where expense_id is not null),'{}'::uuid[]) into old_expenses from public.billing_lines where invoice_id=result_id;
  perform 1 from public.report_expenses where id=any(old_expenses) order by id for update;
  update public.billing_invoices set status='cancelled',cancelled_at=clock_timestamp(),cancelled_by=auth.uid() where id=result_id;
  update public.billing_lines set released_at=clock_timestamp() where invoice_id=result_id;
  update public.report_expenses set billed_at=null where id=any(old_expenses) and not exists(select 1 from public.billing_lines l where l.expense_id=public.report_expenses.id and l.released_at is null);
 elsif p_action='publish' then
  result_id:=(p_data->>'id')::uuid;
  update public.billing_invoices set status='published',published_at=clock_timestamp() where id=result_id and status='draft';
  if not found then raise exception '公開可能な下書きがありません'; end if;
 else raise exception '操作が不正です';
 end if;
 return result_id;
end; $$;

notify pgrst,'reload schema';
commit;
