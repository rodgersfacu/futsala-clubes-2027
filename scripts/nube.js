// Mudanza y respaldos de la base publicada en Cloudflare.
//
//   node scripts/nube.js subir <url>       copia la base de esta computadora a la nube
//                                          (solo si allá está vacía: nada se pisa)
//   node scripts/nube.js respaldo <url>    baja una copia completa de la nube a la
//                                          carpeta de datos, en respaldos-nube/
//   node scripts/nube.js enlace <url> <correo>
//                                          enlace de acceso de un solo uso, generado
//                                          en la base de la nube (npm run acceso usa
//                                          la de esta computadora)
//
// Agregá --dev para hablarle a `npx wrangler dev` (usa la clave de .dev.vars).
// La clave FUTSALA_MUDANZA sale de .env (o de .dev.vars) y nunca se muestra.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const argumentos = process.argv.slice(2);
const dev = argumentos.includes('--dev');
const [orden, direccion, correo] = argumentos.filter((a) => !a.startsWith('--'));

const archivoClave = join(raiz, dev ? '.dev.vars' : '.env');
if (existsSync(archivoClave)) process.loadEnvFile(archivoClave);
const clave = process.env.FUTSALA_MUDANZA;

function salir(mensaje) {
  console.error(`\n  ${mensaje}\n`);
  process.exit(1);
}

if (!['subir', 'respaldo', 'enlace'].includes(orden) || !direccion || (orden === 'enlace' && !correo)) {
  salir(
    'Uso: node scripts/nube.js subir|respaldo <https://dominio> [--dev]\n' +
      '        node scripts/nube.js enlace <https://dominio> <correo>',
  );
}
if (!clave) salir(`Falta FUTSALA_MUDANZA en ${dev ? '.dev.vars' : '.env'}.`);
const base = direccion.replace(/\/+$/, '');
const cabeceras = { authorization: `Bearer ${clave}` };

const { DIR_DATOS, todos, abrirBase } = await import('../server/db.js');

if (orden === 'subir') {
  abrirBase();
  const tablas = todos(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).map((t) => t.name);
  const datos = { formato: 'futsala-1', exportado_en: new Date().toISOString(), tablas: {} };
  for (const tabla of tablas) datos.tablas[tabla] = todos(`SELECT * FROM "${tabla}"`);

  const respuesta = await fetch(`${base}/_sistema/importar`, {
    method: 'POST',
    headers: { ...cabeceras, 'content-type': 'application/json' },
    body: JSON.stringify(datos),
  });
  if (!respuesta.ok) salir(`La nube contestó ${respuesta.status}.`);
  const resultado = await respuesta.json();
  if (!resultado.ok) salir(`No se cargó nada: ${resultado.motivo}`);

  console.log('\n  Tabla                      acá   nube');
  let distintas = 0;
  for (const tabla of tablas) {
    const aca = datos.tablas[tabla].length;
    const nube = resultado.cargadas[tabla];
    if (aca !== nube) distintas += 1;
    console.log(`  ${tabla.padEnd(24)} ${String(aca).padStart(6)} ${String(nube).padStart(6)}${aca === nube ? '' : '  ← DISTINTO'}`);
  }
  console.log(distintas === 0 ? '\n  Listo: todas las tablas llegaron completas.\n' : `\n  ATENCIÓN: ${distintas} tablas no coinciden.\n`);
  process.exitCode = distintas === 0 ? 0 : 1;
}

if (orden === 'respaldo') {
  const respuesta = await fetch(`${base}/_sistema/exportar`, { headers: cabeceras });
  if (!respuesta.ok) salir(`La nube contestó ${respuesta.status}.`);
  const texto = await respuesta.text();
  const datos = JSON.parse(texto);
  if (datos.formato !== 'futsala-1') salir('La respuesta no es un respaldo.');
  const carpeta = join(DIR_DATOS, 'respaldos-nube');
  mkdirSync(carpeta, { recursive: true });
  const archivo = join(carpeta, `futsala-nube-${datos.exportado_en.slice(0, 19).replace(/[:T]/g, '-')}.json`);
  writeFileSync(archivo, texto, { mode: 0o600 });
  const filas = Object.values(datos.tablas).reduce((n, t) => n + t.length, 0);
  console.log(`\n  Respaldo guardado: ${archivo}\n  ${Object.keys(datos.tablas).length} tablas, ${filas} filas.\n`);
}

if (orden === 'enlace') {
  const respuesta = await fetch(`${base}/_sistema/enlace`, {
    method: 'POST',
    headers: { ...cabeceras, 'content-type': 'application/json' },
    body: JSON.stringify({ email: correo }),
  });
  if (!respuesta.ok) salir(`La nube contestó ${respuesta.status}.`);
  const r = await respuesta.json();
  if (!r.ok) salir(r.motivo);
  console.log(`
  Enlace de acceso para ${r.nombre} (${r.rol})
  Vence en ${r.expiraEn} minutos y sirve una sola vez.

  ${r.enlace}
`);
}
