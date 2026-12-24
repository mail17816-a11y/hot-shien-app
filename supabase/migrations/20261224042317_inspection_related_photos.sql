begin;
alter table public.reports drop constraint reports_photo_paths_check,
 add constraint reports_photo_paths_check check(cardinality(photo_paths)<=15);
alter table public.report_inspection_results
 add column related_photo_paths text[] not null default '{}';

create function palette_private.revision_uses_report_photo(p_values jsonb,p_name text) returns boolean
language sql immutable security invoker set search_path='' as $$
 select coalesce(p_values->'photo_paths','[]') ? p_name
 or exists(select 1 from jsonb_each(p_values) field where field.key like 'check:%' and field.value->'related_photo_paths' ? p_name);
$$;
revoke all on function palette_private.revision_uses_report_photo(jsonb,text) from public,anon;
grant execute on function palette_private.revision_uses_report_photo(jsonb,text) to authenticated;

alter policy photos_read on storage.objects using(bucket_id='report-photos' and exists(
 select 1 from public.reports r where r.id::text=(storage.foldername(name))[1] and
 (public.current_role()='admin' or (public.current_role()='worker' and r.author_id=(select auth.uid()))
  or name=any(r.photo_paths)
  or exists(select 1 from public.report_inspection_results i where i.report_id=r.id and name=any(i.related_photo_paths))
  or exists(select 1 from public.report_revisions h where h.report_id=r.id and
   (palette_private.revision_uses_report_photo(h.before_values,name) or palette_private.revision_uses_report_photo(h.after_values,name))))
));
alter policy photos_cleanup on storage.objects using(bucket_id='report-photos' and exists(
 select 1 from public.reports r where r.id::text=(storage.foldername(name))[1] and
 (public.current_role()='admin' or (public.current_role()='worker' and r.author_id=(select auth.uid())))
 and not name=any(r.photo_paths)
 and not exists(select 1 from public.report_inspection_results i where i.report_id=r.id and name=any(i.related_photo_paths))
 and not exists(select 1 from public.report_revisions h where h.report_id=r.id and
  (palette_private.revision_uses_report_photo(h.before_values,name) or palette_private.revision_uses_report_photo(h.after_values,name)))
));

create or replace function palette_private.save_patrol_report(p_data jsonb,p_expenses jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare
 old_report public.reports; rid uuid:=(p_data->>'id')::uuid; prop uuid:=(p_data->>'property_id')::uuid;
 creating boolean; old_state jsonb; new_state jsonb; before_diff jsonb; after_diff jsonb;
 targets text[]; supplied text[]; paths text[];
 linked_paths text[];
 existing_paths text[];
 normalized_results jsonb:='[]'; entry jsonb; result_kind text;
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
  -- Omitted fields keep links when an older client edits a report.
  if entry ? 'related_photo_paths' then
   if jsonb_typeof(entry->'related_photo_paths') is distinct from 'array' then
    raise exception '関連画像の形式が不正です';
   end if;
   select coalesce(array_agg(value order by ordinality),'{}') into linked_paths
   from jsonb_array_elements_text(entry->'related_photo_paths') with ordinality;
  else
   select related_photo_paths into linked_paths from public.report_inspection_results
   where report_id=rid and item_id=entry->>'item_id';
   linked_paths:=coalesce(linked_paths,'{}');
  end if;
  if cardinality(linked_paths)<>(select count(distinct x) from unnest(linked_paths) x) then
   raise exception '同じ点検項目に関連画像が重複しています';
  end if;
  normalized_results:=normalized_results||jsonb_build_array(entry||jsonb_build_object('related_photo_paths',linked_paths));
 end loop;
 if jsonb_typeof(p_data->'photo_paths') is distinct from 'array' then raise exception '写真の形式が不正です'; end if;
 select coalesce(array_agg(value),'{}') into paths from jsonb_array_elements_text(p_data->'photo_paths');
 if cardinality(paths)>15 or cardinality(paths)<>(select count(distinct x) from unnest(paths) x) then
  raise exception '報告全体の写真は重複なしで15枚までです';
 end if;
 select coalesce(array_agg(path),'{}') into existing_paths from (
  select unnest(old_report.photo_paths) as path
  union
  select unnest(related_photo_paths) from public.report_inspection_results where report_id=rid
 ) saved;
 if exists(
  select 1 from (
   select unnest(paths) as path
   union
   select p.value from jsonb_array_elements(normalized_results) result
   cross join lateral jsonb_array_elements_text(result->'related_photo_paths') p
  ) input
  where input.path !~ ('^'||rid::text||'/[A-Za-z0-9_-]+$')
   or not exists(select 1 from storage.objects o
    where o.bucket_id='report-photos' and o.name=input.path
     and (input.path=any(existing_paths) or (o.metadata->>'size')::bigint between 1 and 500000))
 ) then raise exception '写真はこの報告へのアップロード済み画像を指定してください。新しい画像は1枚500KB以下です'; end if;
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
 insert into public.report_inspection_results(report_id,item_id,status,result,reason,memo,related_photo_paths)
 select rid,x->>'item_id',x->>'status',nullif(x->>'result',''),coalesce(x->>'reason',''),coalesce(x->>'memo',''),
  array(select jsonb_array_elements_text(x->'related_photo_paths'))
 from jsonb_array_elements(normalized_results) x;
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

notify pgrst,'reload schema';
commit;
