begin;

lock table public.properties in share row exclusive mode;

alter table public.reports
 add column work_customer_id uuid references public.profiles(id),
 add column work_property_number text;

-- Keep the assignment instant so a date-only report can detect a same-day transfer.
create table palette_private.property_customer_history (
 property_id uuid not null references public.properties(id) on delete cascade,
 effective_from timestamptz not null,
 customer_id uuid not null references public.profiles(id),
 primary key (property_id,effective_from)
);
revoke all on palette_private.property_customer_history from public,anon,authenticated;

insert into palette_private.property_customer_history(property_id,effective_from,customer_id)
 select id,statement_timestamp(),customer_id
 from public.properties;

create function palette_private.record_property_customer() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and new.customer_id=old.customer_id then return new; end if;
 insert into palette_private.property_customer_history(property_id,effective_from,customer_id)
 values(new.id,clock_timestamp(),new.customer_id);
 return new;
end; $$;
revoke all on function palette_private.record_property_customer() from public,anon,authenticated;
create trigger record_property_customer after insert or update of customer_id on public.properties
 for each row execute function palette_private.record_property_customer();

update public.reports r set work_property_number=p.property_number
 from public.properties p where p.id=r.property_id;

-- Only an approved request proves the legacy customer. Old expenses were
-- billed using the property assignment at billing time.
update public.reports r set work_customer_id=w.customer_id
 from public.work_requests w
 join public.work_request_quotes q on q.request_id=w.id and q.approved_at is not null
 where w.id=r.work_request_id and w.property_id=r.property_id
  and not exists (
   select 1 from public.report_expenses e join public.billing_lines l on l.expense_id=e.id
   join public.billing_invoices i on i.id=l.invoice_id
   where e.report_id=r.id and i.customer_id<>w.customer_id
  );

create index reports_work_customer_idx on public.reports(work_customer_id,performed_on)
 where work_customer_id is not null;

create function palette_private.capture_report_customer() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 date_customer uuid;
 request_customer uuid;
 property_number text;
 work_start timestamptz:=coalesce(new.started_at,new.performed_on::timestamp at time zone 'Asia/Tokyo');
 work_end timestamptz:=coalesce(new.started_at+interval '1 minute',(new.performed_on+1)::timestamp at time zone 'Asia/Tokyo');
begin
 if tg_op='UPDATE' and new.performed_on=old.performed_on
    and new.work_request_id is not distinct from old.work_request_id
    and new.started_at is not distinct from old.started_at then
  return new;
 end if;

 -- Serialize assignment changes and snapshots for this property.
 select p.property_number into strict property_number from public.properties p
  where p.id=new.property_id for share;
 -- The start time is entered to the minute. For a date-only report, use the
 -- full local day. If multiple customers fit, require independent evidence.
 with candidates as (
  (select h.customer_id from palette_private.property_customer_history h
   where h.property_id=new.property_id and h.effective_from<=work_start
   order by h.effective_from desc limit 1)
  union
  select h.customer_id from palette_private.property_customer_history h
  where h.property_id=new.property_id and h.effective_from>work_start and h.effective_from<work_end
 )
 select (array_agg(customer_id))[1] into date_customer from candidates having count(*)=1;
 if new.work_request_id is not null then
  select w.customer_id into request_customer from public.work_requests w
   join public.work_request_quotes q on q.request_id=w.id and q.approved_at is not null
   where w.id=new.work_request_id and w.property_id=new.property_id;
 end if;

 if tg_op='INSERT' then
  if date_customer is not null and request_customer is not null and date_customer<>request_customer then
   raise exception '実施日時点の契約者と依頼者が一致しません';
  end if;
  new.work_customer_id:=coalesce(date_customer,request_customer);
  new.work_property_number:=property_number;
 else
  if (new.performed_on<>old.performed_on or new.started_at is distinct from old.started_at)
     and date_customer is not null
     and date_customer is distinct from old.work_customer_id then
   raise exception '契約者が異なる日付には変更できません。契約者未確認の報告は先に確認してください';
  end if;
  if new.work_request_id is distinct from old.work_request_id and new.work_request_id is not null
     and request_customer is distinct from old.work_customer_id then
   raise exception '依頼者と報告の契約者が一致しません';
  end if;
 end if;
 return new;
end; $$;
revoke all on function palette_private.capture_report_customer() from public,anon,authenticated;
create trigger capture_report_customer before insert or update of performed_on,started_at,work_request_id on public.reports
 for each row execute function palette_private.capture_report_customer();

drop policy reports_read on public.reports;
create policy reports_read on public.reports for select to authenticated using(
 (select public.current_role())='admin'
 or ((select public.current_role())='worker' and (publication_status='published' or author_id=(select auth.uid())))
 or ((select public.current_role())='customer' and publication_status='published' and work_customer_id=(select auth.uid()))
);

drop policy expenses_customer_read on public.report_expenses;
create policy expenses_customer_read on public.report_expenses for select to authenticated using(
 (select public.current_role())='customer'
 and exists(select 1 from public.reports r where r.id=report_expenses.report_id)
);

create function palette_private.resolve_report_customer(p_report uuid,p_customer uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare
 revised integer;
 reason text:=btrim(p_reason);
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=auth.uid() for share;
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if reason is null or length(reason) not between 1 and 2000 then
  raise exception '確認理由を1〜2000文字で入力してください';
 end if;
 if not exists(select 1 from public.profiles where id=p_customer and role='customer') then
  raise exception '顧客番号を選択してください';
 end if;
 if exists(
  select 1 from public.reports r join public.work_requests w on w.id=r.work_request_id
  where r.id=p_report and w.customer_id<>p_customer
 ) then
  raise exception '紐づけ済みの依頼の顧客と一致しません。報告の依頼を確認してください';
 end if;
 update public.reports set work_customer_id=p_customer,revision=revision+1
  where id=p_report and work_customer_id is null returning revision into revised;
 if not found then raise exception '契約者が未確認の報告を選択してください'; end if;
 insert into public.report_revisions(report_id,revision,actor_id,actor_role,reason,before_values,after_values,customer_visible)
  values(p_report,revised,auth.uid(),'admin',reason,'{"work_customer_id":null}',jsonb_build_object('work_customer_id',p_customer),false);
end; $$;

create function public.resolve_report_customer(p_report uuid,p_customer uuid,p_reason text) returns void
language sql security invoker set search_path='' as $$
 select palette_private.resolve_report_customer(p_report,p_customer,p_reason);
$$;
revoke all on function palette_private.resolve_report_customer(uuid,uuid,text),public.resolve_report_customer(uuid,uuid,text) from public,anon,authenticated;
grant execute on function palette_private.resolve_report_customer(uuid,uuid,text),public.resolve_report_customer(uuid,uuid,text) to authenticated;

-- Corrections sync into existing invoice lines. Require manual reconciliation
-- first when a legacy line belongs to an unconfirmed or different customer.
create function palette_private.check_expense_correction_customer() returns trigger
language plpgsql set search_path='' as $$
begin
 if exists (
  select 1 from public.billing_lines l
  join public.billing_invoices i on i.id=l.invoice_id
  join public.reports r on r.id=new.report_id
  where l.expense_id=new.expense_id and l.released_at is null
   and i.status in ('draft','published') and i.customer_id is distinct from r.work_customer_id
 ) then
  raise exception '請求情報の顧客と報告の契約者を確認し、請求を調整してから実費を訂正してください';
 end if;
 return new;
end; $$;
revoke all on function palette_private.check_expense_correction_customer() from public,anon,authenticated;
create trigger check_expense_correction_customer before insert on public.expense_corrections
 for each row execute function palette_private.check_expense_correction_customer();

create or replace function palette_private.billable_extra_work(p_month date)
returns table (request_id uuid,customer_id uuid,property_id uuid,property_number text,item text,amount_yen integer)
language sql stable security invoker set search_path='' as $$
 select q.request_id,r.customer_id,p.id,p.property_number,
  '追加作業（'||case when r.kind='除草・清掃' then '除草・清掃等' else r.kind end||'）',q.amount_yen
 from public.work_request_quotes q
 join public.work_requests r on r.id=q.request_id
 join public.properties p on p.id=r.property_id
 join public.reports report on report.work_request_id=q.request_id and report.property_id=p.id and report.work_customer_id=r.customer_id
 where q.approved_at is not null and report.publication_status='published' and report.work_status='completed'
  and report.performed_on>=p_month and report.performed_on<p_month+interval '1 month'
  and not exists(select 1 from public.billing_lines b where b.work_request_id=q.request_id and b.released_at is null);
$$;

create or replace function palette_private.save_patrol_report(p_data jsonb,p_expenses jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare
 old_report public.reports; rid uuid:=(p_data->>'id')::uuid; prop uuid:=(p_data->>'property_id')::uuid;
 creating boolean; old_state jsonb; new_state jsonb; before_diff jsonb; after_diff jsonb;
 targets text[]; supplied text[]; paths text[]; entry jsonb; result_kind text;
 new_status text:=p_data->>'publication_status'; new_work text:=p_data->>'work_status'; reason text:=btrim(p_data->>'reason');
 started timestamptz:=nullif(p_data->>'started_at','')::timestamptz;
 finished timestamptz:=nullif(p_data->>'finished_at','')::timestamptz;
 inspection integer; units integer; designated boolean;
 linked_request uuid; allowed_units integer;
begin
 -- Accept the old label from a browser still running the previous release.
 if p_data->>'kind'='郵便物写真報告' then
  p_data:=jsonb_set(p_data,'{kind}',to_jsonb('郵便物画像報告'::text));
 end if;
 -- Serialize with billing/expense corrections first, then report edits.
 perform pg_advisory_xact_lock(783101822);
 perform pg_advisory_xact_lock(783101829);
 perform 1 from public.profiles where id=auth.uid() for share;
 if public.current_role() is null or public.current_role() not in ('admin','worker') then raise exception '報告の編集権限がありません' using errcode='42501'; end if;
 select * into old_report from public.reports where id=rid for update;
 creating:=not found;
 if creating then
  if not exists(select 1 from public.properties where id=prop) then raise exception '物件を指定してください'; end if;
  if p_data->>'kind'='定期巡回' then
   select max(template_version) into inspection from public.inspection_subjects;
   select array_agg(i.id order by i.id) into targets from public.inspection_items i join public.inspection_subjects s on s.id=i.subject_id
   where s.template_version=inspection;
   if targets is null then raise exception '定期巡回の点検項目がありません'; end if;
  else targets:='{}'; end if;
 else
  if old_report.property_id is distinct from prop or (public.current_role()<>'admin' and old_report.author_id<>auth.uid()) then raise exception 'この報告は編集できません' using errcode='42501'; end if;
  if old_report.revision is distinct from (p_data->>'revision')::integer then raise exception '報告は更新されています。開き直して訂正してください' using errcode='40001'; end if;
  inspection:=old_report.inspection_version;
  select coalesce(array_agg(item_id order by item_id),'{}') into targets from public.report_inspection_results where report_id=rid;
  if reason is null or length(reason) not between 1 and 2000 then raise exception '編集理由を入力してください'; end if;
  if old_report.publication_status='published' and new_status is distinct from 'published' then raise exception '公開済み報告を下書きには戻せません'; end if;
  old_state:=palette_private.report_state(rid)||jsonb_build_object('customer_designated_day',old_report.customer_designated_day,'work_request_id',old_report.work_request_id);
 end if;
 if p_data ? 'customer_designated_day' and jsonb_typeof(p_data->'customer_designated_day') is distinct from 'boolean' then
  raise exception '顧客の指定日の入力が不正です';
 end if;
 designated:=coalesce((p_data->>'customer_designated_day')::boolean,old_report.customer_designated_day,false);
 if new_status is null or new_status not in ('draft','published') or new_work is null or new_work not in ('completed','not_performed') then raise exception '報告の状態が不正です'; end if;
 if p_data->>'kind' is null or p_data->>'kind' not in ('定期巡回','除草・清掃','除草・清掃等','郵便物対応','郵便物画像報告','郵便物転送') then raise exception '作業種別が不正です'; end if;
 -- Older clients omit the field. Preserve recorded units on compatible edits.
 if p_data->>'kind' in ('除草・清掃','除草・清掃等') and new_work='completed' then
  if p_data ? 'work_units' then
   if jsonb_typeof(p_data->'work_units') is distinct from 'number'
    or (p_data->>'work_units') !~ '^[1-9][0-9]{0,9}$' then
    raise exception '除草・清掃等の実績単位数は1以上の整数で入力してください';
   end if;
   if (p_data->>'work_units')::numeric > 2147483647 then
    raise exception '実績単位数が上限を超えています';
   end if;
   units:=(p_data->>'work_units')::integer;
  else
   units:=old_report.work_units;
  end if;
 elsif p_data->'work_units' is not null and p_data->'work_units' <> 'null'::jsonb then
  raise exception '実績単位数は実施済みの除草・清掃等に入力してください';
 end if;
 if inspection is not null and p_data->>'kind'<>'定期巡回' then raise exception '点検報告の種別は変更できません'; end if;
 if nullif(btrim(p_data->>'body'),'') is null or length(p_data->>'body')>5000 then raise exception '報告内容を1〜5000文字で入力してください'; end if;
 if (started is null)<>(finished is null) or (started is not null and (finished<started or (started at time zone 'Asia/Tokyo')::date is distinct from (p_data->>'performed_on')::date)) then raise exception '点検開始・終了日時を確認してください'; end if;
 if inspection is not null and new_status='published' and new_work<>'not_performed' and (started is null or finished is null) then raise exception '点検開始・終了日時を入力してください'; end if;
 if new_work='not_performed' and nullif(btrim(p_data->>'not_performed_reason'),'') is null then raise exception '作業未実施の理由を入力してください'; end if;
 if length(coalesce(p_data->>'not_performed_reason',''))>2000 then raise exception '作業未実施の理由は2000文字までです'; end if;
 if jsonb_typeof(p_data->'results') is distinct from 'array' then raise exception '点検結果の形式が不正です'; end if;
 select coalesce(array_agg(x->>'item_id' order by x->>'item_id'),'{}') into supplied from jsonb_array_elements(p_data->'results') x;
 targets:=coalesce(targets,'{}');
 if supplied is distinct from targets then raise exception '点検項目が報告のチェックリストと一致しません。画面を開き直してください'; end if;
 for entry in select value from jsonb_array_elements(p_data->'results') loop
  select i.result_kind into result_kind from public.inspection_items i where i.id=entry->>'item_id';
  if entry->>'status' is null or entry->>'status' not in ('unconfirmed','checked','not_performed','not_applicable') then raise exception '点検の実施状態が不正です'; end if;
  if entry->>'status'='checked' then
   if entry->>'result' is null or not ((result_kind='yesno' and entry->>'result' in ('absent','present')) or
    (result_kind='severity' and entry->>'result' in ('none','little','many','very_many')) or
    (result_kind='mail' and entry->>'result' in ('none','report','collected'))) then raise exception '点検結果を選択してください'; end if;
  elsif nullif(entry->>'result','') is not null then raise exception '実施済み以外の項目に点検結果は指定できません'; end if;
  if entry->>'status'='not_performed' and new_work<>'not_performed' and nullif(btrim(entry->>'reason'),'') is null then raise exception '項目の未実施理由を入力してください'; end if;
  if new_work='not_performed' and entry->>'status' not in ('not_performed','not_applicable') then raise exception '作業全体が未実施の場合は、各項目を未実施または点検対象外にしてください'; end if;
  if new_status='published' and entry->>'status'='unconfirmed' then raise exception '未確認の項目が残っています'; end if;
 end loop;
 if jsonb_typeof(p_data->'photo_paths') is distinct from 'array' then raise exception '写真の形式が不正です'; end if;
 select coalesce(array_agg(value),'{}') into paths from jsonb_array_elements_text(p_data->'photo_paths');
 if cardinality(paths)>10 or (select count(distinct x) from unnest(paths) x)<>cardinality(paths) or exists(
  select 1 from unnest(paths) x where x is null or x !~ ('^'||rid::text||'/[A-Za-z0-9_-]+$') or not exists(select 1 from storage.objects o where o.bucket_id='report-photos' and o.name=x)
 ) then raise exception '写真はこの報告へアップロード済みの10枚までを指定してください'; end if;
 if p_data ? 'work_request_id' then
  linked_request:=nullif(p_data->>'work_request_id','')::uuid;
 else
  linked_request:=old_report.work_request_id;
 end if;
 if linked_request is not null and (creating or linked_request is distinct from old_report.work_request_id
   or new_status is distinct from old_report.publication_status
   or new_work is distinct from old_report.work_status or (p_data->>'performed_on')::date is distinct from old_report.performed_on
   or p_data->>'kind' is distinct from old_report.kind or units is distinct from old_report.work_units) then
  select q.max_units into allowed_units from public.work_request_quotes q
   join public.work_requests r on r.id=q.request_id and r.property_id=prop
   join public.properties p on p.id=r.property_id
   where q.request_id=linked_request and q.approved_at is not null and r.redacted_at is null
    and (q.approved_at at time zone 'Asia/Tokyo')::date <= (p_data->>'performed_on')::date
    and ((r.kind='除草・清掃' and p_data->>'kind' in ('除草・清掃','除草・清掃等'))
         or (r.kind='郵便物転送' and p_data->>'kind'='郵便物転送'))
   for share of q,r,p;
  if not found then raise exception '物件・作業種別・承認日に合う承認済みの依頼を選んでください'; end if;
  if coalesce(units,1)>allowed_units then raise exception '実績単位数が承認済みの作業上限を超えています'; end if;
  if exists(select 1 from public.reports r where r.work_request_id=linked_request and r.id<>rid) then
   raise exception 'この依頼には既に作業報告が紐づいています';
  end if;
 end if;
 if old_report.work_request_id is not null and exists(
   select 1 from public.billing_lines l join public.billing_invoices i on i.id=l.invoice_id
   where l.work_request_id=old_report.work_request_id and l.released_at is null and i.status='published'
 ) and (linked_request is distinct from old_report.work_request_id or
   date_trunc('month',(p_data->>'performed_on')::date) is distinct from date_trunc('month',old_report.performed_on) or
   new_work is distinct from old_report.work_status) then
  raise exception '公開済みの請求に含まれる依頼・対象月・実施状況は、請求を撤回してから変更してください';
 end if;
 if creating then
  insert into public.reports(id,property_id,author_id,kind,body,performed_on,photo_paths,publication_status,published_at,inspection_version,work_status,not_performed_reason,started_at,finished_at,work_units,customer_designated_day,work_request_id)
  values(rid,prop,auth.uid(),p_data->>'kind',p_data->>'body',(p_data->>'performed_on')::date,paths,new_status,case when new_status='published' then clock_timestamp() end,inspection,new_work,coalesce(p_data->>'not_performed_reason',''),started,finished,units,designated,linked_request);
  if jsonb_typeof(p_expenses) is distinct from 'array' or jsonb_array_length(p_expenses)>50 then raise exception '実費は50件までです'; end if;
  insert into public.report_expenses(report_id,item,amount_yen) select rid,btrim(x->>'item'),(x->>'amount_yen')::integer from jsonb_array_elements(p_expenses) x;
 else
  if p_expenses is distinct from '[]'::jsonb then raise exception '実費の訂正は実費管理から行ってください'; end if;
  update public.reports set kind=p_data->>'kind',body=p_data->>'body',performed_on=(p_data->>'performed_on')::date,
   photo_paths=paths,publication_status=new_status,published_at=coalesce(published_at,case when new_status='published' then clock_timestamp() end),
   work_status=new_work,not_performed_reason=coalesce(p_data->>'not_performed_reason',''),started_at=started,finished_at=finished,work_units=units,customer_designated_day=designated,work_request_id=linked_request
   where id=rid;
 end if;
 delete from public.report_inspection_results where report_id=rid;
 insert into public.report_inspection_results(report_id,item_id,status,result,reason,memo)
 select rid,x->>'item_id',x->>'status',nullif(x->>'result',''),coalesce(x->>'reason',''),coalesce(x->>'memo','') from jsonb_array_elements(p_data->'results') x;
 if not creating then
  new_state:=palette_private.report_state(rid)||jsonb_build_object('customer_designated_day',designated,'work_request_id',linked_request);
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
 missing_rate text; missing_units text; oversized_line text;
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=auth.uid() for share;
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_action='pricing_rate' then
  service := p_data->>'code';
  month := (p_data->>'effective_from')::date;
  price := (p_data->>'basis_points')::integer;
  if month is null or extract(day from month)<>1 or service is null or price is null then
   raise exception '料金の種類・適用開始月・率を指定してください';
  end if;
  insert into public.pricing_rates(code,effective_from,basis_points)
  values (service,month,price)
  on conflict (code,effective_from) do update set basis_points=excluded.basis_points;
  return auth.uid();
 elsif p_action='rate' then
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
  with factors as (
   select coalesce(palette_private.pricing_rate('designated',month),10000) as designated,
    case when extract(month from month) in (7,8,9)
     then coalesce(palette_private.pricing_rate('summer_'||extract(month from month)::integer,month),10000)
     else 10000 end as seasonal
  ), actuals as (
   select c.id,c.property_id,p.property_number,
    c.item || case when c.service_code='light_work' and factors.seasonal>10000 then '（季節割増）' else '' end
     || case when reports.designated then '（指定日割増）' else '' end as item,
    round(rate.amount_yen::numeric
     * case when c.service_code='light_work' then factors.seasonal else 10000 end
     * case when reports.designated then factors.designated else 10000 end / 100000000) as unit_price_yen,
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
   cross join factors
   join public.customer_contracts c on c.id=schedule.contract_id
   join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
   left join lateral (
    select amount_yen from public.service_rates
    where service_code=c.service_code and effective_from<=month
    order by effective_from desc limit 1
   ) rate on true
   left join lateral (
    select count(*) as completed, count(r.work_units) as measured, sum(r.work_units) as units,
     (r.customer_designated_day and factors.designated>10000) as designated
    from public.reports r
    where r.property_id=c.property_id and r.work_customer_id=c.customer_id
     and r.performed_on between month and month_end
     and r.publication_status='published' and r.work_status='completed' and r.work_request_id is null
     and case c.service_code
      when 'patrol' then r.kind='定期巡回'
      when 'light_work' then r.kind in ('除草・清掃','除草・清掃等')
      when 'mail' then r.kind='郵便物対応'
      when 'mail_photo' then r.kind='郵便物画像報告'
      when 'mail_forward' then r.kind='郵便物転送'
      else false
     end
    group by (r.customer_designated_day and factors.designated>10000)
   ) reports
   on true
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
    and quantity<=2147483647 and unit_price_yen<=2147483647 and line_amount<=999999999
  )
  select min(property_number || '・' || item) filter (where unit_price_yen is null),
   min(property_number || '・' || item) filter (where missing_work_units),
   min(property_number || '・' || item) filter (where quantity>2147483647 or unit_price_yen>2147483647 or line_amount>999999999)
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
  insert into public.billing_lines(invoice_id,property_id,property_number,category,item,amount_yen,work_request_id)
   select result_id,w.property_id,w.property_number,'subscription',w.item,w.amount_yen,w.request_id
   from palette_private.billable_extra_work(month) w where w.customer_id=customer;
  perform 1 from public.report_expenses where id=any(selected_expenses) order by id for update;
  select count(*) into expense_count from public.report_expenses e join public.reports r on r.id=e.report_id join public.properties p on p.id=r.property_id
   where e.id=any(selected_expenses) and e.billed_at is null and r.work_customer_id=customer and r.publication_status='published' and r.performed_on<=month_end;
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
  if exists (
   select 1 from public.billing_lines l
   join public.billing_invoices i on i.id=l.invoice_id
   join public.work_requests r on r.id=l.work_request_id
   left join public.reports report on report.work_request_id=r.id
   where l.invoice_id=result_id and l.released_at is null
    and (report.work_customer_id is distinct from i.customer_id or report.id is null
      or report.publication_status<>'published' or report.work_status<>'completed'
      or report.performed_on<i.period or report.performed_on>=i.period+interval '1 month')
  ) then raise exception '追加作業の報告が変更されています。請求下書きを再作成してください'; end if;
  if exists (
   select 1 from public.billing_lines l
   join public.billing_invoices i on i.id=l.invoice_id
   join public.report_expenses e on e.id=l.expense_id
   join public.reports r on r.id=e.report_id
   where l.invoice_id=result_id and l.released_at is null
    and r.work_customer_id is distinct from i.customer_id
  ) then raise exception '契約者が一致しない、または未確認の実費があります。確認後に請求下書きを再作成してください'; end if;
  update public.billing_invoices set status='published',published_at=clock_timestamp() where id=result_id and status='draft';
  if not found then raise exception '公開可能な下書きがありません'; end if;
 else raise exception '操作が不正です';
 end if;
 return result_id;
end; $$;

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
    where r.property_id=c.property_id and r.work_customer_id=c.customer_id
     and r.performed_on between p_month and month_end
     and r.publication_status='published' and r.work_status='completed' and r.work_request_id is null
     and case c.service_code
      when 'patrol' then r.kind='定期巡回'
      when 'light_work' then r.kind in ('除草・清掃','除草・清掃等')
      when 'mail' then r.kind='郵便物対応'
      when 'mail_photo' then r.kind='郵便物画像報告'
      when 'mail_forward' then r.kind='郵便物転送'
      else false
     end
   ))
  union
  select customer_id from palette_private.billable_extra_work(p_month)
 ), eligible_expenses as (
  select r.work_customer_id as customer_id, jsonb_agg(jsonb_build_object(
   'id', e.id, 'item', e.item, 'amount_yen', e.amount_yen,
   'property_number', p.property_number, 'performed_on', r.performed_on
  ) order by r.performed_on,p.property_number,e.id) as expenses
  from public.report_expenses e
  join public.reports r on r.id=e.report_id
  join public.properties p on p.id=r.property_id
  where e.billed_at is null and r.publication_status='published' and r.performed_on<=month_end
  and r.work_customer_id is not null
  group by r.work_customer_id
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

notify pgrst,'reload schema';
commit;
