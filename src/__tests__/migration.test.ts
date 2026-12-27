// Runs the real migrations from db.ts on a real SQLite engine (Node's), in place of op-sqlite.
// The React Native type setup has no Node typings, hence the untyped require.
const { DatabaseSync } = require('node:sqlite');

let mockRaw: any;
let mockFailOn: string | null = null;

jest.mock('@op-engineering/op-sqlite', () => ({
  open: () => ({
    executeSync: (sql: string, params: unknown[] = []) => {
      if (mockFailOn && sql.includes(mockFailOn)) {
        throw new Error('interrupted');
      }
      const stmt = mockRaw.prepare(sql);
      return { rows: stmt.all(...params) };
    },
  }),
}));

const version = () => (mockRaw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const columns = () => mockRaw.prepare('PRAGMA table_info(transactions)').all().map((c: { name: string }) => c.name);
const freshInit = () => {
  let init!: () => void;
  jest.isolateModules(() => {
    init = require('../db').initDb;
  });
  return init;
};

beforeEach(() => {
  mockRaw = new DatabaseSync(':memory:');
  mockFailOn = null;
});

it('an upgrade interrupted before the version bump rolls back and succeeds next time', () => {
  mockFailOn = 'user_version = 5';
  const init = freshInit();
  expect(init).toThrow('interrupted');
  expect(version()).toBe(0);

  mockFailOn = null;
  init(); // same process: the failed attempt must not count as initialised
  expect(version()).toBe(5);
  expect(columns()).toContain('owed_friend');
});

it('upgrades a v4 database in place and keeps its rows', () => {
  freshInit()();
  mockRaw.exec('ALTER TABLE transactions DROP COLUMN owed_friend; PRAGMA user_version = 4;');
  mockRaw.exec("INSERT INTO transactions (amount, timestamp, type) VALUES (42, 1, 'expense')");

  freshInit()();

  expect(version()).toBe(5);
  expect(mockRaw.prepare('SELECT amount, owed_friend FROM transactions').get()).toEqual({ amount: 42, owed_friend: null });
});
