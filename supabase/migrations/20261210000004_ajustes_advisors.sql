-- Migracion 4: ajustes sugeridos por los advisors de Supabase

-- mi_rol no necesita privilegios elevados: private.rol_actual ya los tiene
alter function public.mi_rol() security invoker;

-- Indices para las llaves foraneas de usuario (created_by / updated_by)
create index empresas_created_by_idx             on public.empresas (created_by);
create index empresas_updated_by_idx             on public.empresas (updated_by);
create index periodos_created_by_idx             on public.periodos (created_by);
create index periodos_updated_by_idx             on public.periodos (updated_by);
create index grupos_gasto_created_by_idx         on public.grupos_gasto (created_by);
create index grupos_gasto_updated_by_idx         on public.grupos_gasto (updated_by);
create index centros_costo_created_by_idx        on public.centros_costo (created_by);
create index centros_costo_updated_by_idx        on public.centros_costo (updated_by);
create index gastos_centro_created_by_idx        on public.gastos_centro (created_by);
create index gastos_centro_updated_by_idx        on public.gastos_centro (updated_by);
create index resultados_mensuales_created_by_idx on public.resultados_mensuales (created_by);
create index resultados_mensuales_updated_by_idx on public.resultados_mensuales (updated_by);
create index perfiles_updated_by_idx             on public.perfiles (updated_by);
