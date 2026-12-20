export type FrozenDecision = {
  rule: string;
  revision: number;
  operation: string;
  target: string;
  through: number;
  checkpoint: string | null;
  outcome: "draft" | "resume";
};

type Row = {
  rule: string;
  revision: number;
  operation: string;
  target: string;
  through_seq: number;
  checkpoint: string | null;
  outcome: "draft" | "resume";
};

const same = (prior: FrozenDecision, next: FrozenDecision) =>
  prior.rule === next.rule &&
  prior.revision === next.revision &&
  prior.operation === next.operation &&
  prior.target === next.target &&
  prior.through === next.through &&
  prior.checkpoint === next.checkpoint &&
  prior.outcome === next.outcome;

const toDecision = (row: Row) =>
  ({
    rule: row.rule,
    revision: row.revision,
    operation: row.operation,
    target: row.target,
    through: row.through_seq,
    checkpoint: row.checkpoint,
    outcome: row.outcome,
  }) satisfies FrozenDecision;

export const openFollowDecisions = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS follow_decisions (rule TEXT PRIMARY KEY, revision INTEGER NOT NULL, operation TEXT NOT NULL, target TEXT NOT NULL, through_seq INTEGER NOT NULL, checkpoint TEXT, outcome TEXT NOT NULL)",
  );

  const read = (rule: string) =>
    sql
      .exec<Row>(
        "SELECT rule, revision, operation, target, through_seq, checkpoint, outcome FROM follow_decisions WHERE rule = ?",
        rule,
      )
      .toArray()[0];

  return {
    freeze: (input: FrozenDecision) => {
      const prior = read(input.rule);

      if (prior !== undefined) {
        return same(toDecision(prior), input);
      }

      sql.exec(
        "INSERT INTO follow_decisions (rule, revision, operation, target, through_seq, checkpoint, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)",
        input.rule,
        input.revision,
        input.operation,
        input.target,
        input.through,
        input.checkpoint,
        input.outcome,
      );

      return true;
    },
    get: (rule: string) => {
      const row = read(rule);

      return row === undefined ? undefined : toDecision(row);
    },
    clear: (rule: string, operation: string) => {
      sql.exec("DELETE FROM follow_decisions WHERE rule = ? AND operation = ?", rule, operation);
    },
    drop: (rule: string) => {
      sql.exec("DELETE FROM follow_decisions WHERE rule = ?", rule);
    },
  };
};
