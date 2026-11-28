// Dos puertas de mantenimiento, fuera de las pantallas: exportar la base entera (para
// respaldos) e importarla (para la mudanza desde la computadora). Las dos piden la
// clave FUTSALA_MUDANZA, que se carga como secreto de Cloudflare y no está en el
// repositorio. Sin esa clave configurada, las puertas no existen.
import { timingSafeEqual, createHash } from 'node:crypto';
import { uno, todos } from '../db.js';
import * as accesos from '../dominio/accesos.js';

export async function atenderSistema({ request, url, env, storage, esquema }) {
  if (!autorizado(request, env)) return new Response('No encontrado', { status: 404 });

  if (request.method === 'POST' && url.pathname === '/_sistema/enlace') {
    return json(enlace(await request.json(), `${url.protocol}//${url.host}`));
  }
  if (request.method === 'GET' && url.pathname === '/_sistema/exportar') {
    return json(exportar());
  }
  if (request.method === 'POST' && url.pathname === '/_sistema/importar') {
    return json(importar(storage, esquema, await request.json()));
  }
  return new Response('No encontrado', { status: 404 });
}

function autorizado(request, env) {
  const clave = env.FUTSALA_MUDANZA;
  if (!clave || clave.length < 32) return false;
  const recibida = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  const a = createHash('sha256').update(recibida).digest();
  const b = createHash('sha256').update(clave).digest();
  return timingSafeEqual(a, b);
}

function tablas() {
  return todos(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
  ).map((t) => t.name);
}

/** Todas las filas de todas las tablas. Es lo que guarda un respaldo. */
export function exportar() {
  const salida = { formato: 'futsala-1', exportado_en: new Date().toISOString(), tablas: {} };
  for (const tabla of tablas()) salida.tablas[tabla] = todos(`SELECT * FROM "${tabla}"`);
  return salida;
}

/**
 * Carga una base completa en una base vacía. Nada se pisa: si ya hay usuarios, se niega.
 * Los disparadores se sacan mientras se copian las filas (son reglas para los cambios
 * nuevos, no para el historial que ya pasó por ellas) y se vuelven a crear al final.
 */
function importar(storage, esquema, datos) {
  if (datos?.formato !== 'futsala-1' || typeof datos.tablas !== 'object') {
    return { ok: false, motivo: 'El archivo no tiene el formato esperado.' };
  }
  if (uno('SELECT count(*) AS n FROM usuario').n > 0) {
    return { ok: false, motivo: 'La base de Cloudflare ya tiene datos. No se pisa nada.' };
  }
  const existentes = new Set(tablas());
  const faltan = Object.keys(datos.tablas).filter((t) => !existentes.has(t));
  if (faltan.length > 0) return { ok: false, motivo: `Tablas desconocidas: ${faltan.join(', ')}` };

  const sql = storage.sql;
  const cargadas = {};
  storage.transactionSync(() => {
    sql.exec('PRAGMA defer_foreign_keys = ON');
    for (const { name } of sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).toArray()) {
      sql.exec(`DROP TRIGGER "${name}"`);
    }
    for (const [tabla, filas] of Object.entries(datos.tablas)) {
      for (const fila of filas) {
        const columnas = Object.keys(fila);
        sql.exec(
          `INSERT INTO "${tabla}" (${columnas.map((c) => `"${c}"`).join(', ')}) VALUES (${columnas.map(() => '?').join(', ')})`,
          ...columnas.map((c) => fila[c]),
        );
      }
      cargadas[tabla] = sql.exec(`SELECT count(*) AS n FROM "${tabla}"`).one().n;
    }
    sql.exec(esquema);
    const rotas = sql.exec('PRAGMA foreign_key_check').toArray();
    if (rotas.length > 0) throw new Error(`Quedaron ${rotas.length} referencias rotas; no se cargó nada.`);
  });
  return { ok: true, cargadas };
}

/**
 * Enlace de acceso de un solo uso, como `npm run acceso` pero sobre la base de la nube.
 * Es la puerta de entrada cuando nadie del equipo puede generarlo desde Administración.
 */
function enlace({ email } = {}, base) {
  const usuario = uno('SELECT * FROM usuario WHERE email = ?', String(email || '').trim().toLowerCase());
  if (!usuario) return { ok: false, motivo: 'No hay ningún usuario con ese correo.' };
  if (usuario.activo !== 1) return { ok: false, motivo: 'Ese usuario está inactivo.' };
  const { token, expiraEn } = accesos.generar(usuario.id, { motivo: 'Generado desde la consola (nube).' });
  return { ok: true, nombre: usuario.nombre, rol: usuario.rol, expiraEn, enlace: accesos.enlaceDe(token, base) };
}

function json(datos) {
  return new Response(JSON.stringify(datos), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
