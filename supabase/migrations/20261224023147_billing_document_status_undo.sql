begin;

create or replace function palette_private.manage_billing_document_task(p_customer uuid,p_period date,p_action text) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(783101822);
 perform 1 from public.profiles where id=auth.uid() for share;
 if auth.uid() is null or public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_action in ('paid','send_invoice','send_receipt') and not exists(
  select 1 from public.billing_invoices i where i.customer_id=p_customer and i.period=p_period and i.status<>'cancelled'
 ) then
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
 elsif p_action='undo_paid' then
  if exists(select 1 from public.billing_document_tasks
   where customer_id=p_customer and period=p_period and receipt_sent_at is not null) then
   raise exception '領収書の発送状況を元に戻してから、入金確認を取り消してください';
  end if;
  update public.billing_document_tasks set paid_at=null
   where customer_id=p_customer and period=p_period;
 elsif p_action='undo_invoice_sent' then
  update public.billing_document_tasks set invoice_sent_at=null
   where customer_id=p_customer and period=p_period and invoice_requested;
 elsif p_action='undo_receipt_sent' then
  update public.billing_document_tasks set receipt_sent_at=null
   where customer_id=p_customer and period=p_period and receipt_requested;
 else
  raise exception '操作が不正です';
 end if;
 if not found then raise exception '対象の発送タスクまたは入金確認が見つかりません'; end if;
end; $$;

notify pgrst,'reload schema';
commit;
