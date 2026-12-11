-- =====================================================================
-- Migracion 3: datos iniciales Premium Pharma, enero a octubre 2026
-- Fuente: ANALISIS HISTORICO PP.xlsx, hoja Indicadores Mensuales
-- =====================================================================

insert into public.grupos_gasto (codigo, nombre, orden) values
  ('ADM', 'Administrativo', 1),
  ('VTA', 'Venta', 2);

insert into public.empresas (razon_social, nombre_corto) values
  ('Premium Pharma S.A.C.', 'Premium Pharma');

insert into public.centros_costo (empresa_id, grupo_id, cuenta, nombre)
select e.id, g.id, v.cuenta, v.nombre
from (values
  ('921010', 'Gerencia',                'ADM'),
  ('921012', 'DIGEMID / asesorías DT',  'ADM'),
  ('921014', 'Logística',               'ADM'),
  ('921015', 'Gestión humana',          'ADM'),
  ('921016', 'Gasto empresa',           'ADM'),
  ('921017', 'Dirección técnica',       'ADM'),
  ('951001', 'Comercial y marketing',   'VTA'),
  ('951002', 'Ventas públicas',         'VTA')
) as v(cuenta, nombre, grupo)
join public.grupos_gasto g on g.codigo = v.grupo
cross join public.empresas e
where e.nombre_corto = 'Premium Pharma';

insert into public.periodos (empresa_id, anio, mes, preliminar, nota)
select e.id, 2026, m.mes, m.mes = 10, m.nota
from (values
  (1, null), (2, 'En el Excel las cuentas de costo repiten las de enero; costo = ingresos - utilidad bruta.'),
  (3, null), (4, 'En el Excel la utilidad antes de impuestos no cuadra con sus componentes (dif. aprox. S/ 600); se respeta la linea del Excel.'),
  (5, null), (6, null), (7, null), (8, null), (9, null), (10, 'Cifras preliminares.')
) as m(mes, nota)
cross join public.empresas e
where e.nombre_corto = 'Premium Pharma';

-- Resultados: otros_ingresos_gastos = utilidad antes de impuestos - utilidad operativa (Excel)
insert into public.resultados_mensuales (periodo_id, ingresos, costo_ventas, otros_ingresos_gastos)
select p.id, v.ingresos, v.costo_ventas, v.utilidad_neta - v.utilidad_operativa
from (values
  (1,  83550.18, 34696.24, 24662.96, 26859.06),
  (2,  69815.98, 35816.76, -2706.17, -1802.65),
  (3,  64800.84, 31534.31, -5927.14, -7098.52),
  (4,  89841.62, 45178.86, 23620.21, 15954.47),
  (5,  94453.37, 45877.48, 22769.68, 16373.68),
  (6,  70723.14, 28035.90,  6563.58,  5310.12),
  (7, 145126.21, 70327.98, 47786.55, 46662.50),
  (8, 186736.94, 89120.90, 68693.28, 68846.99),
  (9, 116850.05, 57380.51,  1721.22, -1546.60),
  (10, 81411.86, 36318.55, 25724.29, 25318.56)
) as v(mes, ingresos, costo_ventas, utilidad_operativa, utilidad_neta)
join public.periodos p on p.anio = 2026 and p.mes = v.mes
join public.empresas e on e.id = p.empresa_id and e.nombre_corto = 'Premium Pharma';

insert into public.gastos_centro (periodo_id, centro_costo_id, importe)
select p.id, c.id, v.importe
from (values
  (1,'921010',0),(1,'921012',0),(1,'921014',285.12),(1,'921015',253.35),(1,'921016',4140.68),(1,'921017',1708),(1,'951001',17690.09),(1,'951002',113.74),
  (2,'921010',236.3),(2,'921012',0),(2,'921014',266.54),(2,'921015',320.19),(2,'921016',5078.97),(2,'921017',1708),(2,'951001',29095.39),(2,'951002',0),
  (3,'921010',535.39),(3,'921012',2118.96),(3,'921014',317.19),(3,'921015',170.4),(3,'921016',4864.11),(3,'921017',1708),(3,'951001',29479.62),(3,'951002',0),
  (4,'921010',0),(4,'921012',1086.96),(4,'921014',698.44),(4,'921015',0),(4,'921016',4334.04),(4,'921017',1708),(4,'951001',13215.11),(4,'951002',0),
  (5,'921010',430.68),(5,'921012',416.7),(5,'921014',397.52),(5,'921015',82.5),(5,'921016',4449.61),(5,'921017',1524.66),(5,'951001',18504.54),(5,'951002',0),
  (6,'921010',0),(6,'921012',0),(6,'921014',179.32),(6,'921015',0),(6,'921016',8076.41),(6,'921017',1708),(6,'951001',26159.93),(6,'951002',0),
  (7,'921010',244.34),(7,'921012',0),(7,'921014',1993.94),(7,'921015',0),(7,'921016',4535.13),(7,'921017',1162),(7,'951001',19076.27),(7,'951002',0),
  (8,'921010',795.76),(8,'921012',0),(8,'921014',1741.57),(8,'921015',0),(8,'921016',4217.16),(8,'921017',1620.87),(8,'951001',20547.4),(8,'951002',0),
  (9,'921010',500),(9,'921012',21217.73),(9,'921014',1503.67),(9,'921015',0),(9,'921016',4344.51),(9,'921017',1650.58),(9,'951001',28268.35),(9,'951002',263.48),
  (10,'921010',937.28),(10,'921012',0),(10,'921014',342.49),(10,'921015',0),(10,'921016',7023.72),(10,'921017',1100),(10,'951001',9965.53),(10,'951002',0)
) as v(mes, cuenta, importe)
join public.empresas e on e.nombre_corto = 'Premium Pharma'
join public.periodos p on p.empresa_id = e.id and p.anio = 2026 and p.mes = v.mes
join public.centros_costo c on c.empresa_id = e.id and c.cuenta = v.cuenta;
