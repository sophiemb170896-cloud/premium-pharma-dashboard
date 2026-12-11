// Edge Function: recibe un reclamo del Libro de Reclamaciones web (Contact Form 7
// en WordPress) y lo registra en public.reclamos.
// - Llamada desde el servidor de WordPress, no desde el navegador del cliente.
// - Requiere el encabezado x-reclamos-secret (valor en private.config, clave reclamos_secret).
// - Body JSON: { nombre, correo, telefono, marca, tipo, tipo_documento, nro_documento,
//                domicilio, producto, monto, detalle, pedido }
// - Responde { codigo, fecha_limite, duplicado }.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CAMPOS = ['nombre', 'correo', 'telefono', 'marca', 'tipo', 'tipo_documento', 'nro_documento',
  'domicilio', 'producto', 'monto', 'detalle', 'pedido'];

const resp = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return resp(405, { error: 'Use POST' });
  const secreto = req.headers.get('x-reclamos-secret') ?? '';
  if (!secreto) return resp(401, { error: 'Falta la clave' });
  if (Number(req.headers.get('content-length') ?? 0) > 50_000) return resp(413, { error: 'Mensaje demasiado grande' });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return resp(400, { error: 'JSON inválido' });
  }
  const datos: Record<string, string> = { origen: 'web' };
  for (const c of CAMPOS) {
    const v = body[c];
    if (v !== undefined && v !== null) datos[c] = (Array.isArray(v) ? v.join(', ') : String(v)).slice(0, 5000);
  }

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const { data, error } = await sb.rpc('registrar_reclamo', { p_secreto: secreto, p_datos: datos });
  if (error) {
    if (error.code === '28000') return resp(401, { error: 'Clave incorrecta' });
    if (error.code === '22023') return resp(400, { error: error.message });
    console.error('registrar_reclamo:', error.message);
    return resp(500, { error: 'No se pudo registrar el reclamo' });
  }
  return resp(200, data);
});
