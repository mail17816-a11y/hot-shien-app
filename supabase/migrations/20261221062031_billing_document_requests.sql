begin;

alter table public.profiles
 add column mail_invoice boolean not null default false,
 add column mail_receipt boolean not null default false;

create table public.billing_document_tasks (
 customer_id uuid not null references public.profiles(id),
 period date not null check(extract(day from period)=1),
 invoice_requested boolean not null default false,
 receipt_requested boolean not null default false,
 paid_at timestamptz,
 invoice_sent_at timestamptz,
 receipt_sent_at timestamptz,
 primary key(customer_id,period),
 check(invoice_requested or receipt_requested),
 check(invoice_sent_at is null or invoice_requested),
 check(receipt_sent_at is null or (receipt_requested and paid_at is not null))
);
create index billing_document_tasks_period_idx on public.billing_document_tasks(period,customer_id);
alter table public.billing_document_tasks enable row level security;
revoke all on public.billing_document_tasks from public,anon,authenticated;
grant select on public.billing_document_tasks to authenticated;
create policy billing_document_tasks_read on public.billing_document_tasks for select to authenticated using(
 (select public.current_role())='admin' or (
  (select public.current_role())='customer' and customer_id=(select auth.uid())
  and exists(select 1 from public.billing_invoices i where i.customer_id=billing_document_tasks.customer_id
   and i.period=billing_document_tasks.period and i.status='published')
 )
);

-- Merge requests for the same month, preserving payment and shipping records.
create function palette_private.add_billing_document_tasks(
 p_customer uuid,p_period date,p_invoice boolean,p_receipt boolean
) returns void language sql security invoker set search_path='' as $$
 insert into public.billing_document_tasks as t(customer_id,period,invoice_requested,receipt_requested)
 select p_customer,p_period,p_invoice,p_receipt where p_invoice or p_receipt
 on conflict(customer_id,period) do update set
  invoice_requested=t.invoice_requested or excluded.invoice_requested,
  receipt_requested=t.receipt_requested or excluded.receipt_requested
 where (excluded.invoice_requested and not t.invoice_requested) or (excluded.receipt_requested and not t.receipt_requested);
$$;

create function palette_private.create_billing_draft_with_documents(p_data jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare
 draft uuid;
 preference record;
begin
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 -- The billing function takes the shared billing lock for the whole transaction.
 draft:=palette_private.billing_action('invoice',p_data);
 select i.customer_id,i.period,p.mail_invoice,p.mail_receipt into strict preference
 from public.billing_invoices i join public.profiles p on p.id=i.customer_id where i.id=draft;
 perform palette_private.add_billing_document_tasks(preference.customer_id,preference.period,preference.mail_invoice,preference.mail_receipt);
 return draft;
end; $$;

-- Individual draft creation, recreation and bulk creation all enter here.
create or replace function public.billing_action(p_action text,p_data jsonb) returns uuid
language sql security invoker set search_path='' as $$
 select case when p_action='invoice' then palette_private.create_billing_draft_with_documents(p_data)
 else palette_private.billing_action(p_action,p_data) end;
$$;

create function palette_private.import_billing_document_preferences(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 result jsonb;
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=auth.uid() for share;
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 1000 then
  raise exception 'CSVは1〜1000行で指定してください';
 end if;
 if exists(select 1 from jsonb_array_elements(p_rows) x
  where jsonb_typeof(x->'mail_invoice') is distinct from 'boolean'
     or jsonb_typeof(x->'mail_receipt') is distinct from 'boolean') then
  raise exception '発送設定には0または1を指定してください';
 end if;

 with input as (
  select x.row_number,upper(btrim(x.customer_number)) as customer_number,x.mail_invoice,x.mail_receipt
  from jsonb_to_recordset(p_rows) x(row_number integer,customer_number text,mail_invoice boolean,mail_receipt boolean)
 ), checked as (
  select x.*,p.id,p.mail_invoice is distinct from x.mail_invoice or p.mail_receipt is distinct from x.mail_receipt as changed,
   case
    when coalesce(x.customer_number,'') !~ '^[A-Z0-9][A-Z0-9_-]{0,31}$' then '顧客番号の形式が不正です'
    when count(*) over(partition by x.customer_number)>1 then 'CSV内で同じ顧客番号が複数指定されています'
    when p.id is null then 'Webに顧客番号が見つかりません'
   end as reason
  from input x left join public.profiles p on p.customer_number=x.customer_number and p.role='customer' and p.deleted_at is null
 ), saved as (
  update public.profiles p set mail_invoice=c.mail_invoice,mail_receipt=c.mail_receipt
   from checked c where p.id=c.id and c.reason is null and c.changed and p.role='customer' and p.deleted_at is null
   returning p.id
 )
 select jsonb_agg(jsonb_build_object('row_number',c.row_number,'customer_number',c.customer_number,
  'status',case when c.reason is not null then 'skipped' when s.id is not null then 'updated' else 'unchanged' end,
  'reason',c.reason) order by c.row_number) into result from checked c left join saved s on s.id=c.id;
 return result;
end; $$;

create function palette_private.request_billing_document(p_invoice uuid,p_kind text) returns void
language plpgsql security definer set search_path='' as $$
declare
 requester uuid:=auth.uid();
 month date;
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=requester for share;
 if requester is null or public.current_role() is distinct from 'customer' then
  raise exception '顧客アカウントで操作してください' using errcode='42501';
 end if;
 if p_kind is null or p_kind not in ('invoice','receipt') then raise exception '書類の種類が不正です'; end if;
 select period into month from public.billing_invoices
  where id=p_invoice and customer_id=requester and status='published';
 if not found then raise exception '公開済みの料金案内が見つかりません'; end if;
 perform palette_private.add_billing_document_tasks(requester,month,p_kind='invoice',p_kind='receipt');
end; $$;

create function palette_private.manage_billing_document_task(p_customer uuid,p_period date,p_action text) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=auth.uid() for share;
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if not exists(select 1 from public.billing_invoices i where i.customer_id=p_customer and i.period=p_period and i.status<>'cancelled') then
  raise exception '有効な請求データを確認してください';
 end if;
 if p_action='paid' then
  update public.billing_document_tasks set paid_at=coalesce(paid_at,clock_timestamp())
   where customer_id=p_customer and period=p_period;
 elsif p_action='send_invoice' then
  update public.billing_document_tasks set invoice_sent_at=coalesce(invoice_sent_at,clock_timestamp())
   where customer_id=p_customer and period=p_period and invoice_requested;
 elsif p_action='send_receipt' then
  update public.billing_document_tasks set receipt_sent_at=coalesce(receipt_sent_at,clock_timestamp())
   where customer_id=p_customer and period=p_period and receipt_requested and paid_at is not null;
 else
  raise exception '操作が不正です';
 end if;
 if not found then raise exception '対象の発送タスクまたは入金確認が見つかりません'; end if;
end; $$;

create function public.import_billing_document_preferences(p_rows jsonb) returns jsonb
language sql security invoker set search_path='' as $$ select palette_private.import_billing_document_preferences(p_rows) $$;
create function public.request_billing_document(p_invoice uuid,p_kind text) returns void
language sql security invoker set search_path='' as $$ select palette_private.request_billing_document(p_invoice,p_kind) $$;
create function public.manage_billing_document_task(p_customer uuid,p_period date,p_action text) returns void
language sql security invoker set search_path='' as $$ select palette_private.manage_billing_document_task(p_customer,p_period,p_action) $$;

revoke all on function palette_private.add_billing_document_tasks(uuid,date,boolean,boolean) from public,anon,authenticated;
revoke all on function palette_private.create_billing_draft_with_documents(jsonb),
 palette_private.import_billing_document_preferences(jsonb),public.import_billing_document_preferences(jsonb),
 palette_private.request_billing_document(uuid,text),public.request_billing_document(uuid,text),
 palette_private.manage_billing_document_task(uuid,date,text),public.manage_billing_document_task(uuid,date,text)
 from public,anon,authenticated;
grant execute on function palette_private.create_billing_draft_with_documents(jsonb),
 palette_private.import_billing_document_preferences(jsonb),public.import_billing_document_preferences(jsonb),
 palette_private.request_billing_document(uuid,text),public.request_billing_document(uuid,text),
 palette_private.manage_billing_document_task(uuid,date,text),public.manage_billing_document_task(uuid,date,text)
 to authenticated;

notify pgrst,'reload schema';
commit;
