// v62 adds reason_local and reason_local_language to article_suggestions and
// saved_article_suggestions. The in-memory test adapter never runs migrations.ts, so this replays
// the real SQL WatermelonDB emits against node:sqlite: an older database with stored articles and
// notes, then every later step.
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
import { noteFor } from '@/lib/algorithms/note-text';

const migList: { toVersion: number; steps: any[] }[] = (migrations as any).sortedMigrations;
const TABLES = ['article_suggestions', 'saved_article_suggestions'] as const;
const COLUMNS = [
  { name: 'reason_local', type: 'string', isOptional: true },
  { name: 'reason_local_language', type: 'string', isOptional: true },
];
const NOTE = 'The harbour report matters to you.';

/** The database as version `from` had it: today's schema less every column a later step added. */
function databaseAt(from: number): DatabaseSync {
  const later = migList.filter((m) => m.toVersion > from).flatMap((m) => m.steps);
  const added = new Set(later.flatMap((s) => (s.type === 'add_columns' ? s.columns.map((c: any) => `${s.table}.${c.name}`) : [])));
  const created = new Set(later.flatMap((s) => (s.type === 'create_table' ? [s.schema.name] : [])));
  const tables = Object.values(schema.tables)
    .filter((t) => !created.has(t.name))
    .map((t) => tableSchema({ name: t.name, columns: t.columnArray.filter((c) => !added.has(`${t.name}.${c.name}`)) }));
  const db = new DatabaseSync(':memory:');
  db.exec(encodeSchema(appSchema({ version: from, tables })));
  return db;
}

describe('v62: the note in the reader language', () => {
  it('is additive optional string columns on both tables, and nothing else', () => {
    expect(schema.version).toBeGreaterThanOrEqual(62);
    expect(migList.find((m) => m.toVersion === 62)?.steps).toEqual(
      TABLES.map((table) => ({ type: 'add_columns', table, columns: COLUMNS })),
    );
  });

  // 61 is what released builds run; 55 is the last version before which a step ever emptied a table.
  it.each([61, 60, 59, 58, 57, 56, 55])('upgrades a version %i database, keeping every article and note', (from) => {
    const db = databaseAt(from);
    for (const table of TABLES) {
      db.prepare(
        `insert into ${table} (id, _status, _changed, article_id, title_en, relevance, reason) values ('r1', 'created', '', 'a1', 'Harbour', 0.8, ?)`,
      ).run(NOTE);
    }

    for (const m of migList.filter((x) => x.toVersion > from)) db.exec(encodeMigrationSteps(m.steps as any));

    for (const table of TABLES) {
      const rows = db.prepare(`select id, article_id, title_en, relevance, reason, reason_local, reason_local_language from ${table}`).all();
      expect(rows).toEqual([
        { id: 'r1', article_id: 'a1', title_en: 'Harbour', relevance: 0.8, reason: NOTE, reason_local: null, reason_local_language: null },
      ]);
      const row = rows[0] as { reason: string; reason_local: null; reason_local_language: null };
      expect(noteFor({ reason: row.reason, reasonLocal: row.reason_local, reasonLocalLanguage: row.reason_local_language }, 'pl'))
        .toEqual({ text: NOTE, language: undefined });
    }
  });
});
