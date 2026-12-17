begin;

-- Existing invoices and expense lines retain their original amounts.
alter table public.billing_lines
 add column quantity integer,
 add column quantity_unit text,
 add column unit_price_yen integer,
 add constraint billing_lines_quantity_check check (
  (quantity is null and quantity_unit is null and unit_price_yen is null)
  or (category='subscription' and quantity is not null and quantity>0
   and quantity_unit is not null and quantity_unit in ('visit','work_unit','month')
   and unit_price_yen is not null and unit_price_yen>=0
   and amount_yen=quantity::bigint*unit_price_yen)
 );

create or replace function palette_private.billing_action(p_action text,p_data jsonb) returns uuid
 language plpgsql security definer set search_path='' as $$
declare
 result_id uuid; customer uuid; prop uuid; month date; month_end date;
 old_invoice public.billing_invoices; selected_expenses uuid[]; old_expenses uuid[];
 expense_count integer;
 service text; schedule_year integer; price integer;
 selected_months smallint[]; saved_months smallint[]; expected_months smallint[];
 missing_rate text; missing_units text; oversized_line text;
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
  with actuals as (
   select c.id, c.property_id, p.property_number, c.item, rate.amount_yen as unit_price_yen,
    case c.service_code
     when 'system' then 1
     when 'light_work' then reports.units
     else reports.completed
    end as quantity,
    case c.service_code
     when 'system' then 'month'
     when 'light_work' then 'work_unit'
     else 'visit'
    end as quantity_unit,
    c.service_code='light_work' and reports.completed>reports.measured as missing_work_units
   from palette_private.effective_planned_work(month) schedule
   join public.customer_contracts c on c.id=schedule.contract_id
   join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
   left join lateral (
    select amount_yen from public.service_rates
    where service_code=c.service_code and effective_from<=month
    order by effective_from desc limit 1
   ) rate on true
   cross join lateral (
    select count(*) as completed, count(r.work_units) as measured, sum(r.work_units) as units
    from public.reports r
    where r.property_id=c.property_id
     and r.performed_on between month and month_end
     and r.publication_status='published' and r.work_status='completed'
     and case c.service_code
      when 'patrol' then r.kind='定期巡回'
      when 'light_work' then r.kind in ('除草・清掃','除草・清掃等')
      when 'mail' then r.kind='郵便物対応'
      when 'mail_photo' then r.kind='郵便物画像報告'
      when 'mail_forward' then r.kind='郵便物転送'
      else false
     end
   ) reports
   where c.customer_id=customer and (c.service_code='system' or reports.completed>0)
  ), billable as (
   select *, quantity::numeric * unit_price_yen as line_amount
   from actuals
  ), inserted as (
   insert into public.billing_lines(
    invoice_id,property_id,property_number,category,item,amount_yen,contract_id,
    quantity,quantity_unit,unit_price_yen
   )
   select result_id,property_id,property_number,'subscription',item,line_amount::integer,id,
    quantity::integer,quantity_unit,unit_price_yen
   from billable
   where not missing_work_units and unit_price_yen is not null
    and quantity<=2147483647 and line_amount<=999999999
  )
  select min(property_number || '・' || item) filter (where unit_price_yen is null),
   min(property_number || '・' || item) filter (where missing_work_units),
   min(property_number || '・' || item) filter (where quantity>2147483647 or line_amount>999999999)
  into missing_rate, missing_units, oversized_line
  from billable;
  if missing_units is not null then
   raise exception '対象月の作業報告に実績単位数を入力してください（%）', missing_units;
  end if;
  if missing_rate is not null then
   raise exception '対象月の共通料金が未登録です（%）', missing_rate;
  end if;
  if oversized_line is not null then
   raise exception '請求明細の数量または金額が上限を超えています（%）', oversized_line;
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

create or replace function public.export_monthly_billing(p_month date) returns jsonb
 language plpgsql stable security invoker set search_path='' as $$
declare
 result jsonb;
begin
 if public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_month is null or extract(day from p_month)<>1 then raise exception '請求対象月が不正です'; end if;
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',l.id,'invoice_id',i.id,'property_number',l.property_number,
  'category',l.category,'item',l.item,'amount_yen',l.amount_yen,'expense_id',l.expense_id,
  'quantity',l.quantity,'quantity_unit',l.quantity_unit,'unit_price_yen',l.unit_price_yen,
  'billing_invoices',jsonb_build_object('period',i.period,'status',i.status,
   'customer',jsonb_build_object('customer_number',u.customer_number))
 ) order by u.customer_number,i.id,l.category desc,l.property_number,l.id),'[]'::jsonb) into result
 from public.billing_invoices i
 join public.billing_lines l on l.invoice_id=i.id and l.released_at is null
 join public.profiles u on u.id=i.customer_id
 where i.period=p_month and i.status in ('draft','published');
 return result;
end; $$;

notify pgrst,'reload schema';
commit;
