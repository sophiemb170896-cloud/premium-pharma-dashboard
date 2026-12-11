-- Migracion 5: corrige el tipo del rol al crear el perfil de un usuario nuevo
create or replace function private.fn_nuevo_usuario()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('perfiles_primer_admin'));
  insert into public.perfiles (id, email, nombre, rol)
  values (
    new.id,
    new.email,
    nullif(trim(new.raw_user_meta_data ->> 'nombre'), ''),
    (case when exists (select 1 from public.perfiles where rol = 'admin') then 'pendiente' else 'admin' end)::public.rol_usuario
  );
  return new;
end;
$$;
