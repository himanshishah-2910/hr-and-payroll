-- HR & Payroll. All tables start with hr_ and nobody can read or write them directly:
-- the website calls the functions below, and each one checks the person's role.
create table public.hr_users(
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check(length(name) between 1 and 80),
  email text not null unique,
  role text not null check(role in('admin','hr','site','checker','approver')),
  site text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check(role<>'site' or coalesce(site,'')<>'')
);
create table public.hr_sheets(
  id text primary key, ym text not null check(ym ~ '^20\d\d-(0[1-9]|1[0-2])$'), site text not null check(length(site) between 1 and 60),
  st int not null default 0 check(st between 0 and 4), people jsonb not null default '{}', frozen jsonb,
  updated_at timestamptz not null default clock_timestamp(), unique(ym,site)
);
create table public.hr_cfg(id int primary key check(id=1), data jsonb not null, updated_at timestamptz not null default clock_timestamp());
insert into public.hr_cfg values(1,'{"company":"","sites":{},"rates":{}}');
create table public.hr_log(id bigint generated always as identity primary key, at timestamptz not null default now(), who text not null, action text not null, sheet text, detail jsonb);
create index hr_log_at on public.hr_log(at desc);
create table public.hr_setup(id int primary key check(id=1), email text not null, code_hash text not null, tries int not null default 0);
alter table public.hr_users enable row level security;
alter table public.hr_sheets enable row level security;
alter table public.hr_cfg enable row level security;
alter table public.hr_log enable row level security;
alter table public.hr_setup enable row level security;
revoke all on public.hr_users,public.hr_sheets,public.hr_cfg,public.hr_log,public.hr_setup from public,anon,authenticated;

-- who is calling
create function public.hr_me() returns public.hr_users language plpgsql stable security definer set search_path='' as $$
declare u public.hr_users;
begin
  select * into u from public.hr_users where id=auth.uid() and active;
  if u.id is null then raise exception 'NO_ACCESS'; end if;
  return u;
end $$;

create function public.hr_check(p_people jsonb,p_allowed text[]) returns void language plpgsql immutable set search_path='' as $$
declare r record; f record;
begin
  if jsonb_typeof(p_people)<>'object' or (select count(*) from jsonb_object_keys(p_people))>1500 then raise exception 'BAD_DATA'; end if;
  for r in select key,value from jsonb_each(p_people) loop
    if r.key !~ '^[A-Za-z0-9]{1,24}$' or jsonb_typeof(r.value)<>'object' then raise exception 'BAD_DATA'; end if;
    for f in select key,value from jsonb_each(r.value) loop
      if not f.key=any(p_allowed) then raise exception 'NOT_ALLOWED'; end if;
      if f.key in('w','conv','o','inc','adv','i') then
        if jsonb_typeof(f.value)<>'number' or (f.value#>>'{}')::numeric not between 0 and 100000000 then raise exception 'BAD_DATA'; end if;
      elsif f.key='pf' then if jsonb_typeof(f.value)<>'boolean' then raise exception 'BAD_DATA'; end if;
      elsif jsonb_typeof(f.value)<>'string' or length(f.value#>>'{}')>200 or (f.key='a' and (f.value#>>'{}') !~ '^[A-Z/,]*$') then raise exception 'BAD_DATA';
      end if;
    end loop;
  end loop;
end $$;

create function public.hr_load() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me(); c jsonb; s jsonb;
begin
  select data into c from public.hr_cfg where id=1;
  if u.role='site' then
    c:=jsonb_build_object('company',c->'company','rates','{}'::jsonb,'sites',jsonb_strip_nulls(jsonb_build_object(u.site,c->'sites'->u.site)));
    -- a site supervisor never receives wages, bank, UAN or ESIC details
    select coalesce(jsonb_object_agg(id,jsonb_build_object('ym',ym,'site',site,'st',st,'rows',
      (select coalesce(jsonb_object_agg(key,jsonb_build_object('i',value->'i','n',value->'n','d',value->'d','g',case when upper(trim(value->>'g'))='STAFF' then 'STAFF' else '' end,'a',value->'a')),'{}') from jsonb_each(people)))),'{}') into s
    from public.hr_sheets where site=u.site;
  else
    select coalesce(jsonb_object_agg(id,jsonb_build_object('ym',ym,'site',site,'st',st,'rows',people,'cf',frozen)),'{}') into s from public.hr_sheets;
  end if;
  return jsonb_build_object('me',jsonb_build_object('id',u.id,'name',u.name,'email',u.email,'role',u.role,'site',u.site),'cfg',c,'sheets',s,'v',public.hr_version());
end $$;

create function public.hr_version() returns text language plpgsql stable security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me();
begin
  return (select count(*)||'|'||coalesce(max(updated_at)::text,'') from public.hr_sheets where u.role<>'site' or site=u.site)||'|'||(select updated_at::text from public.hr_cfg where id=1);
end $$;

-- change fields of people in one site and month
create function public.hr_patch(p_id text,p_people jsonb) returns void language plpgsql security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me(); s public.hr_sheets; r record; utr_only boolean; ppl jsonb; allowed text[];
begin
  select * into s from public.hr_sheets where id=p_id for update;
  if s.id is null or (u.role='site' and s.site<>u.site) then raise exception 'NOT_FOUND'; end if;
  if jsonb_typeof(p_people)<>'object' then raise exception 'BAD_DATA'; end if;
  select bool_and(jsonb_typeof(value)='object' and value - 'utr' = '{}'::jsonb) into utr_only from jsonb_each(p_people);
  if utr_only then
    if u.role not in('admin','hr','approver') then raise exception 'NOT_ALLOWED'; end if;
    allowed:=array['utr'];
  elsif u.role in('admin','hr') then
    if s.st>=2 then raise exception 'LOCKED'; end if;
    allowed:=array['i','n','d','g','gp','uan','esic','bank','ac','ifsc','w','conv','o','inc','adv','pf','utr','a'];
  elsif u.role='site' then
    if s.st>=1 then raise exception 'LOCKED'; end if;
    allowed:=array['a'];
  else raise exception 'NOT_ALLOWED';
  end if;
  perform public.hr_check(p_people,allowed);
  ppl:=s.people;
  for r in select key,value from jsonb_each(p_people) loop
    if not ppl?r.key and (u.role='site' or coalesce(r.value->>'n','')='') then raise exception 'NOT_FOUND'; end if;
    ppl:=jsonb_set(ppl,array[r.key],coalesce(ppl->r.key,'{}')||r.value,true);
  end loop;
  update public.hr_sheets set people=ppl,updated_at=clock_timestamp() where id=p_id;
  insert into public.hr_log(who,action,sheet,detail) values(u.name,'Changed',p_id,p_people);
end $$;

-- import, new month, new site
create function public.hr_replace(p_id text,p_ym text,p_site text,p_people jsonb,p_rule jsonb default null) returns void language plpgsql security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me(); old int;
begin
  if u.role not in('admin','hr') then raise exception 'NOT_ALLOWED'; end if;
  if p_id<>p_ym||'_'||regexp_replace(p_site,'[^A-Za-z0-9-]','-','g') then raise exception 'BAD_DATA'; end if;
  perform public.hr_check(p_people,array['i','n','d','g','gp','uan','esic','bank','ac','ifsc','w','conv','o','inc','adv','pf','utr','a']);
  select st into old from public.hr_sheets where id=p_id for update;
  if old>=2 then raise exception 'LOCKED'; end if;
  insert into public.hr_sheets(id,ym,site,people) values(p_id,p_ym,p_site,p_people)
    on conflict(id) do update set people=excluded.people,st=0,frozen=null,updated_at=clock_timestamp();
  if p_rule is not null and jsonb_typeof(p_rule)='object' and length(p_rule::text)<1000 then
    update public.hr_cfg set data=jsonb_set(data,array['sites',p_site],p_rule,true),updated_at=clock_timestamp() where id=1 and not coalesce(data->'sites','{}')?p_site;
  end if;
  insert into public.hr_log(who,action,sheet,detail) values(u.name,case when old is null then 'Added month data' else 'Replaced month data' end,p_id,jsonb_build_object('people',(select count(*) from jsonb_object_keys(p_people))));
end $$;

create function public.hr_remove(p_id text,p_person text) returns void language plpgsql security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me(); s public.hr_sheets;
begin
  if u.role not in('admin','hr') then raise exception 'NOT_ALLOWED'; end if;
  select * into s from public.hr_sheets where id=p_id for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  if s.st>=2 then raise exception 'LOCKED'; end if;
  update public.hr_sheets set people=people-p_person,updated_at=clock_timestamp() where id=p_id;
  insert into public.hr_log(who,action,sheet,detail) values(u.name,'Removed person',p_id,s.people->p_person);
end $$;

-- 0 attendance open, 1 attendance complete, 2 checked, 3 approved, 4 paid
create function public.hr_status(p_id text,p_st int) returns void language plpgsql security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me(); s public.hr_sheets; ok boolean; c jsonb;
begin
  select * into s from public.hr_sheets where id=p_id for update;
  if s.id is null or (u.role='site' and s.site<>u.site) then raise exception 'NOT_FOUND'; end if;
  ok:=case when s.st=0 and p_st=1 then u.role in('admin','hr','site')
    when s.st=1 and p_st=2 then u.role in('admin','checker')
    when s.st=2 and p_st=3 then u.role in('admin','approver')
    when s.st=3 and p_st=4 then u.role in('admin','approver')
    when s.st=1 and p_st=0 then u.role in('admin','hr','checker','approver')
    when s.st=2 and p_st=0 then u.role in('admin','checker','approver')
    when s.st>=3 and p_st=0 then u.role in('admin','approver') else false end;
  if not ok then raise exception 'NOT_ALLOWED'; end if;
  select data into c from public.hr_cfg where id=1;
  update public.hr_sheets set st=p_st,updated_at=clock_timestamp(),
    frozen=case when p_st=3 then jsonb_build_object('rates',coalesce(c->'rates','{}'),'sites',jsonb_build_object(s.site,coalesce(c->'sites'->s.site,'{}'))) when p_st<3 then null else frozen end where id=p_id;
  insert into public.hr_log(who,action,sheet) values(u.name,(array['Reopened','Attendance complete','Payroll checked','Payroll approved','Marked as paid'])[p_st+1],p_id);
end $$;

create function public.hr_cfg_set(p_data jsonb) returns void language plpgsql security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me();
begin
  if u.role<>'admin' then raise exception 'NOT_ALLOWED'; end if;
  if jsonb_typeof(p_data)<>'object' or length(p_data::text)>60000 then raise exception 'BAD_DATA'; end if;
  update public.hr_cfg set data=p_data,updated_at=clock_timestamp() where id=1;
  insert into public.hr_log(who,action,detail) values(u.name,'Changed settings',p_data);
end $$;

create function public.hr_history() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u public.hr_users:=public.hr_me();
begin
  if u.role<>'admin' then raise exception 'NOT_ALLOWED'; end if;
  return (select coalesce(jsonb_agg(x),'[]') from (select at,who,action,sheet from public.hr_log order by id desc limit 60) x);
end $$;

-- only for the hr-users server function
create function public.hr_setup_check(p_email text,p_hash text) returns boolean language plpgsql security definer set search_path='' as $$
declare s public.hr_setup;
begin
  if exists(select 1 from public.hr_users) then return false; end if;
  update public.hr_setup set tries=tries+1 where id=1 returning * into s;
  return s.id is not null and s.tries<=12 and s.email=lower(p_email) and s.code_hash=p_hash;
end $$;
create function public.hr_setup_open() returns boolean language sql stable security definer set search_path='' as $$
  select not exists(select 1 from public.hr_users) and exists(select 1 from public.hr_setup) $$;
create function public.hr_user_save(p_actor uuid,p_id uuid,p_name text,p_email text,p_role text,p_site text,p_active boolean) returns void language plpgsql security definer set search_path='' as $$
declare a public.hr_users; first boolean;
begin
  lock table public.hr_users in share row exclusive mode;
  first:=not exists(select 1 from public.hr_users);
  if first then
    if p_role<>'admin' or not exists(select 1 from public.hr_setup) then raise exception 'NOT_ALLOWED'; end if;
    delete from public.hr_setup where id=1;
  else
    select * into a from public.hr_users where id=p_actor and active and role='admin';
    if a.id is null then raise exception 'NOT_ALLOWED'; end if;
    if p_actor=p_id and (p_role<>'admin' or not p_active) then raise exception 'OWN_LOGIN'; end if;
  end if;
  insert into public.hr_users(id,name,email,role,site,active) values(p_id,trim(p_name),lower(p_email),p_role,case when p_role='site' then p_site end,p_active)
    on conflict(id) do update set name=excluded.name,role=excluded.role,site=excluded.site,active=excluded.active;
  insert into public.hr_log(who,action,detail) values(coalesce(a.name,p_name),'Saved user',jsonb_build_object('email',lower(p_email),'role',p_role,'site',p_site,'active',p_active));
end $$;
create function public.hr_user_list(p_actor uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select 1 from public.hr_users where id=p_actor and active and role='admin') then raise exception 'NOT_ALLOWED'; end if;
  return (select jsonb_agg(jsonb_build_object('id',id,'name',name,'email',email,'role',role,'site',site,'active',active) order by created_at) from public.hr_users);
end $$;

revoke all on function public.hr_me(),public.hr_check(jsonb,text[]),public.hr_load(),public.hr_version(),public.hr_patch(text,jsonb),public.hr_replace(text,text,text,jsonb,jsonb),public.hr_remove(text,text),public.hr_status(text,int),public.hr_cfg_set(jsonb),public.hr_history(),public.hr_setup_check(text,text),public.hr_setup_open(),public.hr_user_save(uuid,uuid,text,text,text,text,boolean),public.hr_user_list(uuid) from public,anon,authenticated;
grant execute on function public.hr_load(),public.hr_version(),public.hr_patch(text,jsonb),public.hr_replace(text,text,text,jsonb,jsonb),public.hr_remove(text,text),public.hr_status(text,int),public.hr_cfg_set(jsonb),public.hr_history() to authenticated;
grant execute on function public.hr_setup_check(text,text),public.hr_setup_open(),public.hr_user_save(uuid,uuid,text,text,text,text,boolean),public.hr_user_list(uuid) to service_role;
