-- Un centro de costos puede cerrar el mes en negativo cuando TSI registra un extorno
-- o una nota de credito mayor que el gasto del mes. Antes esto detenia toda la importacion.
alter table public.gastos_centro drop constraint gastos_centro_importe_check;
