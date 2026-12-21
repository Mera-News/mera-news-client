// v62 also adds facts.supporting_fact_ids and topics.source_fact_ids. Replays the SQL
// WatermelonDB emits against node:sqlite, as migration-card-meta does.
import { DatabaseSync } from 'node:sqlite';
import { appSchema, tableSchema } from '@nozbe/watermelondb';
import type { AppSchema, SchemaMigrations } from '@nozbe/watermelondb';
const { encodeMigrationSteps, encodeSchema } = require('@nozbe/watermelondb/adapters/sqlite/encodeSchema') as {
  encodeSchema: (schema: AppSchema) => string;
  encodeMigrationSteps: (steps: SchemaMigrations['sortedMigrations'][number]['steps']) => string;
};
import schema from '@/lib/database/schema';
import migrations from '@/lib/database/migrations';

const migList: { toVersion: number; steps: any[] }[] = (migrations as any).sortedMigrations;
const v62 = migList.find((m) => m.toVersion === 62)!;
const NEW = { facts: 'supporting_fact_ids', topics: 'source_fact_ids' } as const;
const TABLES = Object.keys(NEW) as (keyof typeof NEW)[];

describe('v62: fact links', () => {
  it('adds one optional string column to facts and to topics', () => {
    for (const table of TABLES) {
      const column = { name: NEW[table], type: 'string', isOptional: true };
      expect(v62.steps.filter((s) => s.table === table)).toEqual([
        { type: 'add_columns', table, columns: [column] },
      ]);
      expect(schema.tables[table].columns[NEW[table]]).toEqual(column);
    }
  });

  it('upgrades a v61 database, keeping its rows, with both columns NULL', () => {
    const v61Tables = TABLES.map((name) =>
      tableSchema({ name, columns: schema.tables[name].columnArray.filter((c) => c.name !== NEW[name]) }),
    );
    const db = new DatabaseSync(':memory:');
    db.exec(encodeSchema(appSchema({ version: 61, tables: v61Tables })));
    db.prepare(
      `insert into facts (id, _status, _changed, statement, created_at, updated_at) values ('f1', 'created', '', 'Lives in Amsterdam', 1, 1)`,
    ).run();
    db.prepare(
      `insert into topics (id, _status, _changed, text, normalized_text, weight, status, provenance, high_priority, created_at, updated_at) values ('t1', 'created', '', 'x', 'x', 1, 'active', 'combo', 0, 1, 1)`,
    ).run();

    db.exec(encodeMigrationSteps(v62.steps.filter((s) => TABLES.includes(s.table)) as any));

    expect(db.prepare('select id, supporting_fact_ids from facts').all()).toEqual([
      { id: 'f1', supporting_fact_ids: null },
    ]);
    expect(db.prepare('select id, source_fact_ids from topics').all()).toEqual([
      { id: 't1', source_fact_ids: null },
    ]);
  });
});
