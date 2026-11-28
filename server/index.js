// Servidor HTTP de FUTSALA Reuniones 2027. Sin dependencias externas.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { abrirBase, RAIZ, RUTA_DB, uno } from './db.js';
import { atender, errorInterno, LIMITE_CUERPO } from './aplicacion.js';
import { interfazDe } from './lib/tunel.js';
import { ErrorNegocio } from './lib/errores.js';

const PUERTO = Number(process.env.PORT || process.env.FUTSALA_PUERTO || 4310);

// Para entrar hace falta un enlace de acceso de un solo uso, generado para esa persona.
// Aun así el servidor escucha SOLO en esta máquina por omisión: va por HTTP sin cifrar,
// así que en una red ajena el enlace y la cookie de sesión viajan a la vista. Abrirlo a
// la red local se pide a propósito con FUTSALA_RED=1, y conviene solo en una red propia.
// FUTSALA_PUBLICO=1 es para un servidor en internet, detrás de un proxy que pone el
// HTTPS. Exige lo que ahí no puede faltar, y no arranca si falta: un servidor expuesto
// mal configurado es peor que uno que no arranca, porque parece que anda.
const PUBLICO = process.env.FUTSALA_PUBLICO === '1';
const ABIERTO_A_LA_RED = PUBLICO || process.env.FUTSALA_RED === '1';
// Con Cloudflare Tunnel el proxy está en esta misma máquina, y FUTSALA_INTERFAZ=127.0.0.1
// deja el modo público escuchando solo acá (ver server/lib/tunel.js).
const INTERFAZ = interfazDe(process.env);

if (PUBLICO) {
  const faltan = [];
  // El secreto firma las sesiones. En un servidor que se recrea al desplegar, el archivo
  // puede nacer de nuevo en cada arranque y echar a todos; tiene que venir de afuera.
  if (!process.env.FUTSALA_SECRETO) faltan.push('FUTSALA_SECRETO (una cadena larga y secreta, siempre la misma)');
  // Sin esto la aplicación no sabe que el navegador habló por HTTPS, y los enlaces de
  // acceso saldrían apuntando a http.
  if (process.env.FUTSALA_PROXY !== '1') faltan.push('FUTSALA_PROXY=1 (hay un proxy que termina el HTTPS)');
  if (faltan.length > 0) {
    console.error('');
    console.error('  No arranco en modo público: falta configurar');
    for (const f of faltan) console.error(`    · ${f}`);
    console.error('');
    process.exit(1);
  }
}
const DIR_PUBLICO = join(RAIZ, 'public');

const TIPOS = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

abrirBase();


const servidor = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && (await servirEstatico(decodeURIComponent(url.pathname), res))) return;
    escribir(res, await atender({ req, url, leerCuerpo: () => leerCuerpo(req) }));
  } catch (error) {
    console.error('Error no controlado:', error);
    if (!res.headersSent) escribir(res, errorInterno());
    else res.end();
  }
});

/** Pasa la respuesta armada por server/aplicacion.js al formato de node:http. */
function escribir(res, { estado, cabeceras, cuerpo }) {
  const juntas = {};
  for (const [clave, valor] of cabeceras) {
    if (clave === 'set-cookie') (juntas[clave] ||= []).push(valor);
    else juntas[clave] = valor;
  }
  res.writeHead(estado, juntas);
  res.end(cuerpo);
}

async function servirEstatico(ruta, res) {
  if (ruta === '/' || ruta.includes('..')) return false;
  const destino = join(DIR_PUBLICO, normalize(ruta));
  if (!destino.startsWith(DIR_PUBLICO)) return false;
  try {
    const informacion = await stat(destino);
    if (!informacion.isFile()) return false;
    const contenido = await readFile(destino);
    res.writeHead(200, {
      'content-type': TIPOS[extname(destino)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(contenido);
    return true;
  } catch {
    return false;
  }
}

function leerCuerpo(req) {
  return new Promise((resolver, rechazar) => {
    const trozos = [];
    let total = 0;
    req.on('data', (trozo) => {
      total += trozo.length;
      if (total > LIMITE_CUERPO) {
        rechazar(new ErrorNegocio('El contenido enviado es demasiado grande.'));
        req.destroy();
        return;
      }
      trozos.push(trozo);
    });
    req.on('end', () => resolver(Buffer.concat(trozos).toString('utf8')));
    req.on('error', rechazar);
  });
}

/** Avisa si la base vive en una carpeta que sincroniza sola (OneDrive, Drive, Dropbox). */
function carpetaSincronizada(ruta) {
  return /[\\/](OneDrive|Google ?Drive|Dropbox|iCloudDrive)([\\/]|$)/i.test(ruta);
}

servidor.listen(PUERTO, INTERFAZ, () => {
  const hayUsuarios = uno('SELECT count(*) AS n FROM usuario').n;
  console.log('');
  console.log('  FUTSALA Reuniones 2027');
  console.log(`  Servidor:  http://localhost:${PUERTO}`);
  console.log(`  Base:      ${RUTA_DB}`);
  console.log(`  Usuarios:  ${hayUsuarios}${hayUsuarios === 0 ? '  (ejecutá: npm run seed)' : ''}`);
  console.log('  Uso interno. Se entra con enlace de acceso: npm run acceso <correo>');
  console.log('  Sin envíos ni publicación: el enlace lo reparte Dirección.');
  if (PUBLICO) {
    console.log('');
    if (INTERFAZ === '127.0.0.1') {
      console.log('  Modo público con túnel: escucha solo en esta máquina y cloudflared la');
      console.log(`  publica${process.env.FUTSALA_BASE_URL ? ` en ${process.env.FUTSALA_BASE_URL}` : ''}.`);
    } else {
      console.log(`  Modo público: escuchando en ${INTERFAZ === '0.0.0.0' ? 'todas las interfaces' : INTERFAZ}, detrás de un proxy`);
      console.log('  que pone el HTTPS.');
    }
    console.log('  Los enlaces de acceso se arman con el dominio real y la cookie de sesión');
    console.log('  va marcada como Secure.');
  } else if (ABIERTO_A_LA_RED) {
    console.log('');
    console.log('  ATENCIÓN: abierto a la red local (FUTSALA_RED=1), por HTTP sin cifrar.');
    console.log('  En una red propia es razonable; en una ajena, el enlace de acceso y la');
    console.log('  cookie de sesión viajan a la vista de cualquiera que escuche.');
  }
  if (carpetaSincronizada(RUTA_DB)) {
    console.log('');
    console.log('  ATENCIÓN: la base está en una carpeta que se sincroniza sola.');
    console.log('  Puede corromperse si se sincroniza mientras la app escribe. Movela con:');
    console.log('    npm run mover-datos C:\\FUTSALA\\datos');
    console.log('  (agregá --simular para ver qué haría sin tocar nada)');
  }
  console.log('');
});
