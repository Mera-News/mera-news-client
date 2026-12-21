// v62 adds the card metadata columns to article_suggestions and saved_article_suggestions. The
// in-memory test adapter never runs migrations.ts, so this replays the real SQL WatermelonDB emits
// against node:sqlite: v61 tables with a row each, then the v62 steps.
import { DatabaseSync } from 'node:sqlite';
import { appSchema, tableSchema } from '@nozbe/watermelondb';
import type { AppSchema, SchemaMigrations } from '@nozbe/watermelondb';
// Untyped module: the SQL WatermelonDB's SQLite adapter runs for a schema and a migration.
const { encodeMigrationSteps, encodeSchema } = require('@nozbe/watermelondb/adapters/sqlite/encodeSchema') as {
  encodeSchema: (schema: AppSchema) => string;
  encodeMigrationSteps: (steps: SchemaMigrations['sortedMigrations'][number]['steps']) => string;
};
import schema from '@/lib/database/schema';
import migrations from '@/lib/database/migrations';

const migList: { toVersion: number; steps: any[] }[] = (migrations as any).sortedMigrations;
const v62 = migList.find((m) => m.toVersion === 62);
const NEW = ['author', 'topic_path', 'kind', 'image_credit'];
const TABLES = ['article_suggestions', 'saved_article_suggestions'] as const;

describe('v62: card metadata on the feed rows and their saved copies', () => {
  it('adds the same four optional string columns to both tables, and nothing else', () => {
    expect(schema.version).toBeGreaterThanOrEqual(62);
    const columns = NEW.map((name) => ({ name, type: 'string', isOptional: true }));
    const cardSteps = v62?.steps.filter((s) => (TABLES as readonly string[]).includes(s.table));
    expect(cardSteps).toEqual(TABLES.map((table) => ({ type: 'add_columns', table, columns })));
  });

  it('the current schema declares the columns on both tables, unindexed', () => {
    for (const table of TABLES) {
      for (const name of NEW) {
        expect(schema.tables[table].columns[name]).toEqual({ name, type: 'string', isOptional: true });
      }
    }
  });

  it('upgrades an existing database, keeping its rows, with the columns NULL', () => {
    const v61Tables = TABLES.map((name) =>
      tableSchema({ name, columns: schema.tables[name].columnArray.filter((c) => !NEW.includes(c.name)) }),
    );
    const db = new DatabaseSync(':memory:');
    db.exec(encodeSchema(appSchema({ version: 61, tables: v61Tables })));
    for (const table of TABLES) {
      db.prepare(`insert into ${table} (id, _status, _changed, article_id) values ('r1', 'created', '', 'a1')`).run();
    }

    db.exec(encodeMigrationSteps(v62!.steps.filter((s) => (TABLES as readonly string[]).includes(s.table)) as any));

    for (const table of TABLES) {
      expect(db.prepare(`select id, ${NEW.join(', ')} from ${table}`).all()).toEqual([
        { id: 'r1', author: null, topic_path: null, kind: null, image_credit: null },
      ]);
    }
  });
});
