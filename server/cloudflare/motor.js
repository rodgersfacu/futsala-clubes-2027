// La base del Durable Object con la misma forma que la de node:sqlite, para que
// server/db.js la use sin saber dónde está.
//
// storage.sql.exec responde sin esperas, igual que node:sqlite. Lo único distinto son
// las transacciones: ahí no se aceptan BEGIN ni COMMIT sueltos y se usa
// storage.transactionSync, que db.js pide como `transaccion`.

export function conexionDurable(storage) {
  const sql = storage.sql;
  return {
    exec(texto) {
      sql.exec(texto);
    },
    prepare(texto) {
      return {
        get: (...parametros) => sql.exec(texto, ...parametros).toArray()[0],
        all: (...parametros) => sql.exec(texto, ...parametros).toArray(),
        run: (...parametros) => {
          const cursor = sql.exec(texto, ...parametros);
          cursor.toArray();
          // Alcanza para lo que se usa: saber si la operación tocó alguna fila.
          return { changes: cursor.rowsWritten };
        },
      };
    },
    transaccion: (fn) => storage.transactionSync(fn),
    close() {},
  };
}
