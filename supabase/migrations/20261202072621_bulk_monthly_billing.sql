begin;

create function public.preview_monthly_billing(p_month date) returns jsonb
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
  from public.service_schedule_months s
  join public.customer_contracts c on c.id=s.contract_id
  join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
  where s.period=p_month and s.planned
   and (c.service_code='system' or exists (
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

create function public.create_monthly_billing_drafts(p_month date,p_customers jsonb) returns jsonb
 language plpgsql security invoker set search_path='' as $$
declare
 row_data jsonb; customer uuid; existing_status text; invoice uuid;
 selected jsonb; reason text; result jsonb:='[]'::jsonb;
begin
 if public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_month is null or extract(day from p_month)<>1 then raise exception '請求対象月が不正です'; end if;
 if jsonb_typeof(p_customers) is distinct from 'array' then
  raise exception '顧客一覧が不正です';
 end if;
 if jsonb_array_length(p_customers) not between 1 and 25 then
  raise exception '一度に処理できる顧客は1〜25件です';
 end if;
 -- Match individual invoice creation so neither path can overwrite a saved invoice in this batch.
 perform pg_advisory_xact_lock(783101822);
 for row_data in select value from jsonb_array_elements(p_customers) loop
  customer:=(row_data->>'customer_id')::uuid;
  selected:=row_data->'expenses';
  invoice:=null;
  reason:=null;
  select i.status into existing_status from public.billing_invoices i
   where i.customer_id=customer and i.period=p_month and i.status<>'cancelled';
  if existing_status is not null then
   reason:=case existing_status when 'published' then '公開済みの請求があります' else '既存の下書きがあります' end;
  else
   begin
    if jsonb_typeof(selected) is distinct from 'array' then raise exception '実費の選択が不正です'; end if;
    if exists (
     select 1 from jsonb_array_elements(selected) snapshot
     left join public.report_expenses e on e.id=(snapshot->>'id')::uuid
     where e.id is null or e.billed_at is not null or e.item is distinct from snapshot->>'item'
      or e.amount_yen is distinct from (snapshot->>'amount_yen')::integer
    ) then
     raise exception '選択した実費が変更されました。内容を確認し直してください';
    end if;
    invoice:=public.billing_action('invoice',jsonb_build_object(
     'customer_id',customer,'period',p_month,
     'expense_ids',(select coalesce(jsonb_agg(e->'id'),'[]'::jsonb) from jsonb_array_elements(selected) e)
    ));
   exception when raise_exception then
    reason:=sqlerrm;
   end;
  end if;
  result:=result||jsonb_build_array(jsonb_build_object(
   'customer_id',customer,'invoice_id',invoice,
   'status',case when invoice is not null then 'created' when existing_status is not null then 'skipped' else 'failed' end,
   'reason',reason
  ));
 end loop;
 return result;
end; $$;

create function public.export_monthly_billing(p_month date) returns jsonb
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
  'billing_invoices',jsonb_build_object('period',i.period,'status',i.status,
   'customer',jsonb_build_object('customer_number',u.customer_number))
 ) order by u.customer_number,i.id,l.category desc,l.property_number,l.id),'[]'::jsonb) into result
 from public.billing_invoices i
 join public.billing_lines l on l.invoice_id=i.id and l.released_at is null
 join public.profiles u on u.id=i.customer_id
 where i.period=p_month and i.status in ('draft','published');
 return result;
end; $$;

revoke all on function public.preview_monthly_billing(date),public.create_monthly_billing_drafts(date,jsonb),public.export_monthly_billing(date) from public,anon,authenticated;
grant execute on function public.preview_monthly_billing(date),public.create_monthly_billing_drafts(date,jsonb),public.export_monthly_billing(date) to authenticated;

notify pgrst,'reload schema';
commit;
