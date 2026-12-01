begin;

-- Match the transaction lock used by report saves and billing actions.
select pg_advisory_xact_lock(783101822);

-- Keep old report kinds and mail service codes so existing records retain their meaning.
alter table public.reports
 drop constraint reports_kind_check,
 add constraint reports_kind_check check
 (kind in ('定期巡回','除草・清掃','除草・清掃等','郵便物対応','郵便物写真報告','郵便物転送'));

alter table public.customer_contracts
 drop constraint customer_contracts_service_code_check,
 add constraint customer_contracts_service_code_check check
 (service_code in ('system','patrol','light_work','mail','mail_photo','mail_forward'));

alter table public.service_rates
 drop constraint service_rates_service_code_check,
 add constraint service_rates_service_code_check check
 (service_code in ('system','patrol','light_work','mail','mail_photo','mail_forward'));

-- Saved invoice lines are snapshots. Only relabel the contract for later calculations.
update public.customer_contracts set item='除草・清掃等' where service_code='light_work';

create or replace function palette_private.save_patrol_report(p_data jsonb,p_expenses jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare
 old_report public.reports; rid uuid:=(p_data->>'id')::uuid; prop uuid:=(p_data->>'property_id')::uuid;
 creating boolean; old_state jsonb; new_state jsonb; before_diff jsonb; after_diff jsonb;
 targets text[]; supplied text[]; paths text[]; entry jsonb; result_kind text;
 new_status text:=p_data->>'publication_status'; new_work text:=p_data->>'work_status'; reason text:=btrim(p_data->>'reason');
 started timestamptz:=nullif(p_data->>'started_at','')::timestamptz;
 finished timestamptz:=nullif(p_data->>'finished_at','')::timestamptz;
 inspection integer;
begin
 -- Serialize with billing/expense corrections first, then property configuration and report edits.
 perform pg_advisory_xact_lock(783101822);
 perform pg_advisory_xact_lock(783101829);
 perform 1 from public.profiles where id=auth.uid() for share;
 if public.current_role() is null or public.current_role() not in ('admin','worker') then raise exception '報告の編集権限がありません' using errcode='42501'; end if;
 select * into old_report from public.reports where id=rid for update;
 creating:=not found;
 if creating then
  if not exists(select 1 from public.properties where id=prop) then raise exception '物件を指定してください'; end if;
  if p_data->>'kind'='定期巡回' then
   select template_version into inspection from public.property_inspection_profiles where property_id=prop;
   if inspection is null or exists(select 1 from public.property_inspection_targets where property_id=prop and availability='unknown') then raise exception '物件の設備・点検対象を先に設定してください'; end if;
   select array_agg(i.id order by i.id) into targets from public.inspection_items i join public.inspection_subjects s on s.id=i.subject_id
   where s.template_version=inspection and (not s.configurable or exists(select 1 from public.property_inspection_targets t where t.property_id=prop and t.subject_id=s.id and t.inspect));
  else targets:='{}'; end if;
 else
  if old_report.property_id is distinct from prop or (public.current_role()<>'admin' and old_report.author_id<>auth.uid()) then raise exception 'この報告は編集できません' using errcode='42501'; end if;
  if old_report.revision is distinct from (p_data->>'revision')::integer then raise exception '報告は更新されています。開き直して訂正してください' using errcode='40001'; end if;
  inspection:=old_report.inspection_version;
  select coalesce(array_agg(item_id order by item_id),'{}') into targets from public.report_inspection_results where report_id=rid;
  if reason is null or length(reason) not between 1 and 2000 then raise exception '編集理由を入力してください'; end if;
  if old_report.publication_status='published' and new_status is distinct from 'published' then raise exception '公開済み報告を下書きには戻せません'; end if;
  old_state:=palette_private.report_state(rid);
 end if;
 if new_status is null or new_status not in ('draft','published') or new_work is null or new_work not in ('completed','not_performed') then raise exception '報告の状態が不正です'; end if;
 if p_data->>'kind' is null or p_data->>'kind' not in ('定期巡回','除草・清掃','除草・清掃等','郵便物対応','郵便物写真報告','郵便物転送') then raise exception '作業種別が不正です'; end if;
 if inspection is not null and p_data->>'kind'<>'定期巡回' then raise exception '点検報告の種別は変更できません'; end if;
 if nullif(btrim(p_data->>'body'),'') is null or length(p_data->>'body')>5000 then raise exception '報告内容を1〜5000文字で入力してください'; end if;
 if (started is null)<>(finished is null) or (started is not null and (finished<started or (started at time zone 'Asia/Tokyo')::date is distinct from (p_data->>'performed_on')::date)) then raise exception '点検開始・終了日時を確認してください'; end if;
 if inspection is not null and new_status='published' and new_work<>'not_performed' and (started is null or finished is null) then raise exception '点検開始・終了日時を入力してください'; end if;
 if new_work='not_performed' and nullif(btrim(p_data->>'not_performed_reason'),'') is null then raise exception '作業未実施の理由を入力してください'; end if;
 if length(coalesce(p_data->>'not_performed_reason',''))>2000 then raise exception '作業未実施の理由は2000文字までです'; end if;
 if jsonb_typeof(p_data->'results') is distinct from 'array' then raise exception '点検結果の形式が不正です'; end if;
 select coalesce(array_agg(x->>'item_id' order by x->>'item_id'),'{}') into supplied from jsonb_array_elements(p_data->'results') x;
 targets:=coalesce(targets,'{}');
 if supplied is distinct from targets then raise exception '点検対象が物件設定または報告作成時の対象と一致しません'; end if;
 for entry in select value from jsonb_array_elements(p_data->'results') loop
  select i.result_kind into result_kind from public.inspection_items i where i.id=entry->>'item_id';
  if entry->>'status' is null or entry->>'status' not in ('unconfirmed','checked','not_performed') then raise exception '点検の実施状態が不正です'; end if;
  if entry->>'status'='checked' then
   if entry->>'result' is null or not ((result_kind='yesno' and entry->>'result' in ('absent','present')) or
    (result_kind='severity' and entry->>'result' in ('none','little','many','very_many')) or
    (result_kind='mail' and entry->>'result' in ('none','report','collected'))) then raise exception '点検結果を選択してください'; end if;
  elsif nullif(entry->>'result','') is not null then raise exception '未確認・未実施の項目に点検結果は指定できません'; end if;
  if entry->>'status'='not_performed' and new_work<>'not_performed' and nullif(btrim(entry->>'reason'),'') is null then raise exception '項目の未実施理由を入力してください'; end if;
  if new_work='not_performed' and entry->>'status'<>'not_performed' then raise exception '作業全体が未実施の場合は各項目も未実施にしてください'; end if;
  if new_status='published' and entry->>'status'='unconfirmed' then raise exception '未確認の項目が残っています'; end if;
 end loop;
 if jsonb_typeof(p_data->'photo_paths') is distinct from 'array' then raise exception '写真の形式が不正です'; end if;
 select coalesce(array_agg(value),'{}') into paths from jsonb_array_elements_text(p_data->'photo_paths');
 if cardinality(paths)>10 or (select count(distinct x) from unnest(paths) x)<>cardinality(paths) or exists(
  select 1 from unnest(paths) x where x is null or x !~ ('^'||rid::text||'/[A-Za-z0-9_-]+$') or not exists(select 1 from storage.objects o where o.bucket_id='report-photos' and o.name=x)
 ) then raise exception '写真はこの報告へアップロード済みの10枚までを指定してください'; end if;
 if creating then
  insert into public.reports(id,property_id,author_id,kind,body,performed_on,photo_paths,publication_status,published_at,inspection_version,work_status,not_performed_reason,started_at,finished_at)
  values(rid,prop,auth.uid(),p_data->>'kind',p_data->>'body',(p_data->>'performed_on')::date,paths,new_status,case when new_status='published' then clock_timestamp() end,inspection,new_work,coalesce(p_data->>'not_performed_reason',''),started,finished);
  if jsonb_typeof(p_expenses) is distinct from 'array' or jsonb_array_length(p_expenses)>50 then raise exception '実費は50件までです'; end if;
  insert into public.report_expenses(report_id,item,amount_yen) select rid,btrim(x->>'item'),(x->>'amount_yen')::integer from jsonb_array_elements(p_expenses) x;
 else
  if p_expenses is distinct from '[]'::jsonb then raise exception '実費の訂正は実費管理から行ってください'; end if;
  update public.reports set kind=p_data->>'kind',body=p_data->>'body',performed_on=(p_data->>'performed_on')::date,
   photo_paths=paths,publication_status=new_status,published_at=coalesce(published_at,case when new_status='published' then clock_timestamp() end),
   work_status=new_work,not_performed_reason=coalesce(p_data->>'not_performed_reason',''),started_at=started,finished_at=finished
   where id=rid;
 end if;
 delete from public.report_inspection_results where report_id=rid;
 insert into public.report_inspection_results(report_id,item_id,status,result,reason,memo)
 select rid,x->>'item_id',x->>'status',nullif(x->>'result',''),coalesce(x->>'reason',''),coalesce(x->>'memo','') from jsonb_array_elements(p_data->'results') x;
 if not creating then
  new_state:=palette_private.report_state(rid);
  select coalesce(jsonb_object_agg(k,old_state->k),'{}'),coalesce(jsonb_object_agg(k,new_state->k),'{}') into before_diff,after_diff
  from jsonb_object_keys(old_state||new_state) k where old_state->k is distinct from new_state->k;
  if before_diff<>'{}'::jsonb then
   update public.reports set revision=revision+1 where id=rid;
   insert into public.report_revisions(report_id,revision,actor_id,actor_role,reason,before_values,after_values,customer_visible)
   select rid,revision,auth.uid(),public.current_role(),reason,before_diff,after_diff,old_report.publication_status='published' from public.reports where id=rid;
  end if;
 end if;
 return (select to_jsonb(r) from public.reports r where r.id=rid);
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
   insert into public.customer_contracts(customer_id, property_id, service_code, item, normal_months)
   values (customer, prop, service, case service
    when 'system' then 'システム利用料'
    when 'patrol' then '巡回点検'
    when 'light_work' then '除草・清掃等'
    when 'mail' then '郵便物対応'
    when 'mail_photo' then '郵便物写真報告'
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
   from public.service_schedule_months schedule
   join public.customer_contracts c on c.id=schedule.contract_id
   join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
   left join lateral (
    select amount_yen from public.service_rates
    where service_code=c.service_code and effective_from<=month
    order by effective_from desc limit 1
   ) rate on true
   where schedule.period=month and schedule.planned and c.customer_id=customer
    and (c.service_code='system' or exists (
     select 1 from public.reports r
     where r.property_id=c.property_id
      and case c.service_code
       when 'patrol' then r.kind='定期巡回'
       when 'light_work' then r.kind in ('除草・清掃','除草・清掃等')
       when 'mail' then r.kind='郵便物対応'
       when 'mail_photo' then r.kind='郵便物写真報告'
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
