export const storageOf = (db, sync) => ({
  sql: {
    exec(query, ...args) {
      const statement = db.prepare(query);

      if (statement.columns().length) {
        const rows = statement.all(...args);

        return { rowsWritten: 0, toArray: () => rows, one: () => rows[0] };
      }

      const result = statement.run(...args);

      return { rowsWritten: Number(result.changes), toArray: () => [] };
    },
  },
  sync,
  transactionSync(fn) {
    db.exec("BEGIN");

    try {
      const result = fn();
      db.exec("COMMIT");

      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
});
