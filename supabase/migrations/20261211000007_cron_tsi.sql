-- Actualizacion automatica desde TSI: todos los dias a las 6:00 a.m. de Lima (11:00 UTC).
-- TSI refresca el reporte 9004 alrededor de las 03:07 UTC.
create or replace function private.lanzar_importacion_tsi()
returns bigint language sql security definer set search_path = ''
as $$
  select net.http_post(
    url := 'https://gcbdiwproygktnrjlbce.supabase.co/functions/v1/importar-tsi',
    headers := jsonb_build_object('Content-Type', 'application/json',
                 'x-cron-secret', (select valor from private.config where clave = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
$$;
revoke execute on function private.lanzar_importacion_tsi() from public;

select cron.schedule('importar-tsi-diario', '0 11 * * *', 'select private.lanzar_importacion_tsi();');
