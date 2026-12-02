begin;

-- Only fields needed to plan and record work are shared with staff.
create function palette_private.staff_work_schedule(p_month date)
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
 select c.id, p.id, p.property_number, c.service_code, c.item
 from public.service_schedule_months s
 join public.customer_contracts c on c.id=s.contract_id
 join public.properties p on p.id=c.property_id and p.customer_id=c.customer_id
 where s.period=p_month and s.planned and c.service_code<>'system';
end;
$$;
revoke all on function palette_private.staff_work_schedule(date) from public, anon, authenticated;
grant execute on function palette_private.staff_work_schedule(date) to authenticated;

create function public.staff_work_schedule(p_month date)
returns table (contract_id uuid, property_id uuid, property_number text, service_code text, item text)
language sql stable security invoker set search_path='' as $$
 select * from palette_private.staff_work_schedule(p_month);
$$;
revoke all on function public.staff_work_schedule(date) from public, anon, authenticated;
grant execute on function public.staff_work_schedule(date) to authenticated;

notify pgrst,'reload schema';
commit;
