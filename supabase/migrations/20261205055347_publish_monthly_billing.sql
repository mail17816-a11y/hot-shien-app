begin;

create function public.publish_monthly_billing(p_month date,p_invoice_ids uuid[]) returns integer
 language plpgsql security invoker set search_path='' as $$
declare
 invoice_id uuid;
begin
 if public.current_role() is distinct from 'admin' then
  raise exception '管理者権限がありません' using errcode='42501';
 end if;
 if p_month is null or extract(day from p_month)<>1 then
  raise exception '請求対象月が不正です';
 end if;
 if coalesce(cardinality(p_invoice_ids),0)=0 or
  (select count(distinct id) from unnest(p_invoice_ids) as ids(id))<>cardinality(p_invoice_ids) then
  raise exception '公開対象の請求を選び直してください';
 end if;

 -- Serialize with individual creation, publication, withdrawal and expense corrections.
 perform pg_advisory_xact_lock(783101822);
 if (select count(*) from public.billing_invoices i
      where i.id=any(p_invoice_ids) and i.period=p_month and i.status='draft')
     <>cardinality(p_invoice_ids) then
  raise exception '公開対象の状態が変わりました。請求一覧で確認し直してください';
 end if;
 foreach invoice_id in array p_invoice_ids loop
  perform public.billing_action('publish',jsonb_build_object('id',invoice_id));
 end loop;

 return cardinality(p_invoice_ids);
end; $$;

revoke all on function public.publish_monthly_billing(date,uuid[]) from public,anon,authenticated;
grant execute on function public.publish_monthly_billing(date,uuid[]) to authenticated;

notify pgrst,'reload schema';
commit;
