// Capa de datos: SQLite (módulo nativo de Node). Todas las consultas son parametrizadas.
import { DatabaseSync } from 'node:sqlite';

export function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('student','mentor','admin')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS courses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      area TEXT NOT NULL,
      level TEXT NOT NULL CHECK (level IN ('basico','intermedio','avanzado')),
      mentor_id INTEGER NOT NULL REFERENCES users(id),
      published INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, price_clp INTEGER NOT NULL, period_days INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      plan_id TEXT NOT NULL REFERENCES plans(id),
      amount_clp INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','paid','failed','refunded')),
      gateway_tx TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      plan_id TEXT NOT NULL REFERENCES plans(id),
      status TEXT NOT NULL CHECK (status IN ('active','past_due','suspended','cancelled')),
      renews_at TEXT NOT NULL,
      retries INTEGER NOT NULL DEFAULT 0,
      pay_token TEXT
    );
    CREATE TABLE IF NOT EXISTS webhook_events (event_id TEXT PRIMARY KEY, received_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_courses_filtro ON courses(published, area, level);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, status);
    -- v0.4 · búsqueda de texto con FTS5 (tokenizador trigram): la búsqueda por subcadena deja de recorrer toda la tabla.
    CREATE VIRTUAL TABLE IF NOT EXISTS courses_fts USING fts5(title, content='courses', content_rowid='id', tokenize='trigram');
    CREATE TRIGGER IF NOT EXISTS courses_ai AFTER INSERT ON courses BEGIN INSERT INTO courses_fts(rowid,title) VALUES (new.id,new.title); END;
    CREATE TRIGGER IF NOT EXISTS courses_ad AFTER DELETE ON courses BEGIN INSERT INTO courses_fts(courses_fts,rowid,title) VALUES ('delete',old.id,old.title); END;
    CREATE TRIGGER IF NOT EXISTS courses_au AFTER UPDATE ON courses BEGIN INSERT INTO courses_fts(courses_fts,rowid,title) VALUES ('delete',old.id,old.title); INSERT INTO courses_fts(rowid,title) VALUES (new.id,new.title); END;
    INSERT OR IGNORE INTO plans VALUES ('free','Free',0,36500),('monthly','Premium mensual',9990,30),('annual','Premium anual',95900,365);
  `);
  return db;
}
