// 数据层：一套接口，两种驱动。
// 生产走 MySQL（云托管挂载的腾讯云数据库），本地与测试走 node:sqlite（零依赖）。
// SQL 里有少量方言差异（upsert 语法），集中在 ensureRecord() 里分支，其余语句保持可移植。

import { randomUUID, createHash } from 'node:crypto';
import { isValidInviteCode, makeInviteCode, normalizeChannel } from './invite.js';

const DRIVER = process.env.DB_DRIVER || 'mysql';

/* ------------------------------------------------------------------ */
/* 建表                                                                */
/* ------------------------------------------------------------------ */

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  openid         TEXT PRIMARY KEY,
  nick           TEXT,
  avatar         TEXT,
  settings       TEXT NOT NULL DEFAULT '{}',
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  invite_code    TEXT,
  invited_by     TEXT,
  invited_at     INTEGER,
  invite_channel TEXT
);
CREATE TABLE IF NOT EXISTS records (
  id           TEXT PRIMARY KEY,
  openid       TEXT NOT NULL,
  client_id    TEXT NOT NULL,
  ts           INTEGER NOT NULL,
  duration_min INTEGER NOT NULL,
  bristol      INTEGER,
  mood         TEXT,
  color        TEXT,
  amount       TEXT,
  smell        TEXT,
  aux          TEXT,
  seq          INTEGER NOT NULL DEFAULT 0,
  deleted      INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL,
  UNIQUE (openid, client_id)
);
CREATE INDEX IF NOT EXISTS idx_records_pull ON records (openid, updated_at);
CREATE INDEX IF NOT EXISTS idx_records_pk ON records (openid, deleted, ts);
CREATE TABLE IF NOT EXISTS seq_counters (
  openid     TEXT PRIMARY KEY,
  val        INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS friends (
  a          TEXT NOT NULL,
  b          TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE TABLE IF NOT EXISTS friend_subs (
  owner      TEXT NOT NULL,
  target     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner, target)
);
CREATE TABLE IF NOT EXISTS pk_members (
  openid     TEXT PRIMARY KEY,
  joined_at  INTEGER NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS pk_signs (
  openid     TEXT PRIMARY KEY,
  content    TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_auth (
  openid TEXT PRIMARY KEY,
  gen    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  token      TEXT PRIMARY KEY,
  from_id    TEXT NOT NULL,
  expire_at  INTEGER NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invite_visits (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_code       TEXT NOT NULL,
  inviter_openid TEXT,
  visitor_openid TEXT,
  channel        TEXT,
  page           TEXT,
  created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_quota (
  openid      TEXT NOT NULL,
  template_id TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (openid, template_id)
);
CREATE TABLE IF NOT EXISTS push_logs (
  openid   TEXT NOT NULL,
  type     TEXT NOT NULL,
  day      TEXT NOT NULL,
  sent_at  INTEGER NOT NULL,
  PRIMARY KEY (openid, type, day)
);
CREATE TABLE IF NOT EXISTS devices (
  openid     TEXT NOT NULL,
  client_id  TEXT NOT NULL,
  last_sync  INTEGER NOT NULL,
  PRIMARY KEY (openid, client_id)
);
CREATE TABLE IF NOT EXISTS pk_squat_sessions (
  id               TEXT PRIMARY KEY,
  openid           TEXT NOT NULL,
  started_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  ended_at         INTEGER,
  end_reason       TEXT,
  visibility       TEXT NOT NULL DEFAULT 'PUBLIC',
  lease_until      INTEGER NOT NULL DEFAULT 0,
  revision         INTEGER NOT NULL DEFAULT 1,
  start_request_id TEXT NOT NULL,
  duration_sec     INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (openid, start_request_id)
);
CREATE INDEX IF NOT EXISTS idx_squat_openid ON pk_squat_sessions (openid, ended_at, expires_at);
CREATE TABLE IF NOT EXISTS pk_cheers (
  id              TEXT PRIMARY KEY,
  sender_openid   TEXT NOT NULL,
  receiver_openid TEXT NOT NULL,
  receiver_seq    INTEGER NOT NULL,
  session_id      TEXT,
  code            TEXT NOT NULL,
  request_id      TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  UNIQUE (sender_openid, request_id)
);
CREATE INDEX IF NOT EXISTS idx_cheer_inbox ON pk_cheers (receiver_openid, receiver_seq);
CREATE INDEX IF NOT EXISTS idx_cheer_receiver_time ON pk_cheers (receiver_openid, created_at);
CREATE INDEX IF NOT EXISTS idx_cheer_session ON pk_cheers (session_id, receiver_seq);
CREATE TABLE IF NOT EXISTS pk_cheer_counters (
  openid TEXT PRIMARY KEY,
  val    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pk_cheer_cursors (
  openid    TEXT PRIMARY KEY,
  acked_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pk_cheer_limits (
  sender_openid TEXT NOT NULL,
  target_openid TEXT NOT NULL,
  day           TEXT NOT NULL DEFAULT '',
  count         INTEGER NOT NULL DEFAULT 0,
  last_sent_at  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sender_openid, target_openid)
);
`;

const MYSQL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    openid         VARCHAR(64) PRIMARY KEY,
    nick           VARCHAR(64) NULL,
    avatar         VARCHAR(512) NULL,
    settings       JSON NOT NULL,
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL,
    invite_code    VARCHAR(32) NULL,
    invited_by     VARCHAR(64) NULL,
    invited_at     BIGINT NULL,
    invite_channel VARCHAR(32) NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS records (
    id           CHAR(36) PRIMARY KEY,
    openid       VARCHAR(64) NOT NULL,
    client_id    VARCHAR(64) NOT NULL,
    ts           BIGINT NOT NULL,
    duration_min INT NOT NULL,
    bristol      TINYINT NULL,
    mood         VARCHAR(16) NULL,
    color        VARCHAR(16) NULL,
    amount       VARCHAR(16) NULL,
    smell        VARCHAR(16) NULL,
    aux          VARCHAR(16) NULL,
    seq          BIGINT NOT NULL DEFAULT 0,
    deleted      TINYINT NOT NULL DEFAULT 0,
    updated_at   BIGINT NOT NULL,
    UNIQUE KEY uk_openid_client (openid, client_id),
    KEY idx_records_pull (openid, updated_at),
    KEY idx_records_seq (openid, seq, client_id),
    KEY idx_records_pk (openid, deleted, ts)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS seq_counters (
    openid VARCHAR(64) PRIMARY KEY,
    val    BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS friends (
    a VARCHAR(64) NOT NULL,
    b VARCHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    created_at BIGINT NOT NULL,
    PRIMARY KEY (a, b),
    KEY idx_friends_b (b)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_members (
    openid VARCHAR(64) PRIMARY KEY,
    joined_at BIGINT NOT NULL,
    active TINYINT NOT NULL DEFAULT 1
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_signs (
    openid     VARCHAR(64) PRIMARY KEY,
    content    TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS user_auth (
    openid VARCHAR(64) PRIMARY KEY,
    gen VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS friend_subs (
    owner VARCHAR(64) NOT NULL,
    target VARCHAR(64) NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (owner, target)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS invites (
    token VARCHAR(64) PRIMARY KEY,
    from_id VARCHAR(64) NOT NULL,
    expire_at BIGINT NOT NULL,
    used TINYINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS invite_visits (
    id             BIGINT AUTO_INCREMENT PRIMARY KEY,
    ref_code       VARCHAR(32) NOT NULL,
    inviter_openid VARCHAR(64) NULL,
    visitor_openid VARCHAR(64) NULL,
    channel        VARCHAR(32) NULL,
    page           VARCHAR(64) NULL,
    created_at     BIGINT NOT NULL,
    INDEX idx_invite_visits_code (ref_code, created_at),
    INDEX idx_invite_visits_inviter (inviter_openid, created_at),
    INDEX idx_invite_visits_visitor (visitor_openid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS push_quota (
    openid VARCHAR(64) NOT NULL,
    template_id VARCHAR(64) NOT NULL,
    count INT NOT NULL DEFAULT 0,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (openid, template_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS push_logs (
    openid VARCHAR(64) NOT NULL,
    type VARCHAR(24) NOT NULL,
    day VARCHAR(10) NOT NULL,
    sent_at BIGINT NOT NULL,
    PRIMARY KEY (openid, type, day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS devices (
    openid    VARCHAR(64) NOT NULL,
    client_id VARCHAR(64) NOT NULL,
    last_sync BIGINT NOT NULL,
    PRIMARY KEY (openid, client_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_squat_sessions (
    id               VARCHAR(64) PRIMARY KEY,
    openid           VARCHAR(64) NOT NULL,
    started_at       BIGINT NOT NULL,
    expires_at       BIGINT NOT NULL,
    ended_at         BIGINT NULL,
    end_reason       VARCHAR(16) NULL,
    visibility       VARCHAR(16) NOT NULL DEFAULT 'PUBLIC',
    lease_until      BIGINT NOT NULL DEFAULT 0,
    revision         INT NOT NULL DEFAULT 1,
    start_request_id VARCHAR(64) NOT NULL,
    duration_sec     INT NULL,
    created_at       BIGINT NOT NULL,
    updated_at       BIGINT NOT NULL,
    UNIQUE KEY uk_squat_start_req (openid, start_request_id),
    KEY idx_squat_openid (openid, ended_at, expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_cheers (
    id              VARCHAR(64) PRIMARY KEY,
    sender_openid   VARCHAR(64) NOT NULL,
    receiver_openid VARCHAR(64) NOT NULL,
    receiver_seq    BIGINT NOT NULL,
    session_id      VARCHAR(64) NULL,
    code            VARCHAR(24) NOT NULL,
    request_id      VARCHAR(64) NOT NULL,
    created_at      BIGINT NOT NULL,
    UNIQUE KEY uk_cheer_req (sender_openid, request_id),
    KEY idx_cheer_inbox (receiver_openid, receiver_seq),
    KEY idx_cheer_receiver_time (receiver_openid, created_at),
    KEY idx_cheer_session (session_id, receiver_seq)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_cheer_counters (
    openid VARCHAR(64) PRIMARY KEY,
    val    BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_cheer_cursors (
    openid    VARCHAR(64) PRIMARY KEY,
    acked_seq BIGINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pk_cheer_limits (
    sender_openid VARCHAR(64) NOT NULL,
    target_openid VARCHAR(64) NOT NULL,
    day           VARCHAR(10) NOT NULL DEFAULT '',
    count         INT NOT NULL DEFAULT 0,
    last_sent_at  BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (sender_openid, target_openid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

/* ------------------------------------------------------------------ */
/* SQLite 驱动（本地/测试）                                             */
/* ------------------------------------------------------------------ */

async function createSqlite() {
  const { DatabaseSync } = await import('node:sqlite');
  const file = process.env.SQLITE_FILE || ':memory:';
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SQLITE_SCHEMA);

  // SQLite 轻量迁移：老文件缺列时补上（CREATE TABLE IF NOT EXISTS 不会动已有表）
  const cols = db.prepare('PRAGMA table_info(records)').all().map((c) => c.name);
  const addCols = [
    ['amount', 'TEXT'], ['smell', 'TEXT'], ['aux', 'TEXT'], ['seq', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [name, type] of addCols) {
    if (!cols.includes(name)) {
      db.exec(`ALTER TABLE records ADD COLUMN ${name} ${type}`);
    }
  }
  // users 邀请来源字段：老库补列（新增列允许 NULL，既有数据不受影响；历史用户不追溯归属）
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const userAddCols = [
    ['invite_code', 'TEXT'], ['invited_by', 'TEXT'], ['invited_at', 'INTEGER'], ['invite_channel', 'TEXT'],
  ];
  for (const [name, type] of userAddCols) {
    if (!userCols.includes(name)) {
      db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_invite_code ON users (invite_code)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users (invited_by)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_invite_visits_code ON invite_visits (ref_code, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_invite_visits_inviter ON invite_visits (inviter_openid, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_invite_visits_visitor ON invite_visits (visitor_openid)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_seq ON records (openid, seq, client_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_pk ON records (openid, deleted, ts)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_cheer_receiver_time ON pk_cheers (receiver_openid, created_at)');
  // 计数器初始化/对齐：老库升级或曾有 seq 数据的库，从已有最大值继续，不让序号从 1 重来
  db.exec(`INSERT INTO seq_counters (openid, val)
    SELECT openid, MAX(seq) FROM records GROUP BY openid
    ON CONFLICT(openid) DO UPDATE SET val = MAX(val, excluded.val)`);

  const norm = (sql) => sql.replace(/\s+/g, ' ').trim();

  // node:sqlite 是单连接同步驱动：所有访问串行入队，避免并发请求在事务中途
  // 借用同一连接导致 BEGIN 嵌套或读到未提交数据（SQLite 仅测试/本地使用）。
  let chain = Promise.resolve();
  function serial(fn) {
    const p = chain.then(fn, fn);
    chain = p.then(() => {}, () => {});
    return p;
  }

  return {
    driver: 'sqlite',
    async all(sql, params = []) {
      return serial(async () => db.prepare(norm(sql)).all(...params));
    },
    async one(sql, params = []) {
      return serial(async () => db.prepare(norm(sql)).get(...params) || null);
    },
    async run(sql, params = []) {
      return serial(async () => db.prepare(norm(sql)).run(...params));
    },
    async tx(fn) {
      return serial(async () => {
        db.exec('BEGIN IMMEDIATE');
        const q = {
          all: async (sql, params = []) => db.prepare(norm(sql)).all(...params),
          one: async (sql, params = []) => db.prepare(norm(sql)).get(...params) || null,
          run: async (sql, params = []) => db.prepare(norm(sql)).run(...params),
        };
        try {
          const out = await fn(q);
          db.exec('COMMIT');
          return out;
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch (e) { /* ignore */ }
          throw err;
        }
      });
    },
    async close() {
      return serial(async () => db.close());
    },
  };
}

/* ------------------------------------------------------------------ */
/* MySQL 驱动（生产）                                                   */
/* ------------------------------------------------------------------ */

async function createMysql() {
  const mysql = await import('mysql2/promise');
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'laleme',
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL || 5),
    charset: 'utf8mb4',
    timezone: 'Z',
  });

  // 实际数据库名（用于命名锁隔离）；取不到时退回配置的库名
  let dbLabel = String(process.env.DB_NAME || 'laleme');
  try {
    const [dbRows] = await pool.query('SELECT DATABASE() AS db');
    if (dbRows && dbRows[0] && dbRows[0].db) {
      dbLabel = String(dbRows[0].db);
    }
  } catch (e) { /* 保留配置库名 */ }

  for (const stmt of MYSQL_SCHEMA) {
    await pool.query(stmt);
  }

  // 轻量迁移：老库缺列时补上（MySQL 5.7 没有 ADD COLUMN IF NOT EXISTS）
  const wantColumns = [
    { name: 'amount', ddl: 'ALTER TABLE records ADD COLUMN amount VARCHAR(16) NULL AFTER color' },
    { name: 'smell', ddl: 'ALTER TABLE records ADD COLUMN smell VARCHAR(16) NULL AFTER amount' },
    { name: 'aux', ddl: 'ALTER TABLE records ADD COLUMN aux VARCHAR(16) NULL AFTER smell' },
    { name: 'seq', ddl: 'ALTER TABLE records ADD COLUMN seq BIGINT NOT NULL DEFAULT 0 AFTER aux' },
  ];
  // 多实例同时升级同一老库时，先查后 ALTER 可能同时判定缺列：后到者收到 ER_DUP_FIELDNAME（1060）
  // 时复核该列已存在后继续启动，其余错误照常抛出
  const ensureColumn = async (table, columnName, ddl) => {
    const exists = async () => {
      const [rows] = await pool.query(
        'SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
        [table, columnName]
      );
      return rows.length > 0;
    };
    if (await exists()) {
      return;
    }
    try {
      await pool.query(ddl);
    } catch (err) {
      const code = err && (err.errno || err.code);
      const dup = code === 1060 || code === 'ER_DUP_FIELDNAME' || /Duplicate column name/i.test(String(err && err.message || ''));
      if (!dup || !(await exists())) {
        throw err;
      }
    }
  };
  for (const col of wantColumns) {
    await ensureColumn('records', col.name, col.ddl);
  }
  // users 邀请来源字段（老库补列）
  const wantUserColumns = [
    { name: 'invite_code', ddl: 'ALTER TABLE users ADD COLUMN invite_code VARCHAR(32) NULL' },
    { name: 'invited_by', ddl: 'ALTER TABLE users ADD COLUMN invited_by VARCHAR(64) NULL' },
    { name: 'invited_at', ddl: 'ALTER TABLE users ADD COLUMN invited_at BIGINT NULL' },
    { name: 'invite_channel', ddl: 'ALTER TABLE users ADD COLUMN invite_channel VARCHAR(32) NULL' },
  ];
  for (const col of wantUserColumns) {
    await ensureColumn('users', col.name, col.ddl);
  }
  // 索引迁移：先查后 ALTER。多实例同时启动可能同时判定缺失并同时建索引，
  // 后到者会收到 ER_DUP_KEYNAME（1061）：复核索引已存在后继续启动，避免实例启动失败。
  const ensureIndex = async (table, indexName, ddl) => {
    const exists = async () => {
      const [rows] = await pool.query(
        'SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?',
        [table, indexName]
      );
      return rows.length > 0;
    };
    if (await exists()) {
      return;
    }
    try {
      await pool.query(ddl);
    } catch (err) {
      const code = err && (err.errno || err.code);
      const dup = code === 1061 || code === 'ER_DUP_KEYNAME' || /Duplicate key name/i.test(String(err && err.message || ''));
      if (!dup || !(await exists())) {
        throw err;
      }
    }
  };
  // 邀请来源索引：邀请码唯一（多个 NULL 不冲突），被邀请人反查索引
  await ensureIndex('users', 'idx_users_invite_code', 'ALTER TABLE users ADD UNIQUE INDEX idx_users_invite_code (invite_code)');
  await ensureIndex('users', 'idx_users_invited_by', 'ALTER TABLE users ADD INDEX idx_users_invited_by (invited_by)');
  // seq 索引：老库补列后补索引
  await ensureIndex('records', 'idx_records_seq', 'ALTER TABLE records ADD INDEX idx_records_seq (openid, seq, client_id)');
  // PK 榜统计范围索引：按 openid + 有效位 + 时间窗取聚合日统计
  await ensureIndex('records', 'idx_records_pk', 'ALTER TABLE records ADD INDEX idx_records_pk (openid, deleted, ts)');
  await ensureIndex('pk_cheers', 'idx_cheer_receiver_time', 'ALTER TABLE pk_cheers ADD INDEX idx_cheer_receiver_time (receiver_openid, created_at)');
  // 计数器初始化/对齐（同 SQLite 迁移）：从已有 seq 最大值继续
  await pool.query(`INSERT INTO seq_counters (openid, val)
    SELECT openid, MAX(seq) FROM records GROUP BY openid
    ON DUPLICATE KEY UPDATE val = GREATEST(val, VALUES(val))`);

  return {
    driver: 'mysql',
    async all(sql, params = []) {
      const [rows] = await pool.execute(sql, params);
      return rows;
    },
    async one(sql, params = []) {
      const [rows] = await pool.execute(sql, params);
      return rows[0] || null;
    },
    async run(sql, params = []) {
      const [res] = await pool.execute(sql, params);
      return res;
    },
    async tx(fn) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const q = {
          all: async (sql, params = []) => { const [rows] = await conn.execute(sql, params); return rows; },
          one: async (sql, params = []) => { const [rows] = await conn.execute(sql, params); return rows[0] || null; },
          run: async (sql, params = []) => { const [res] = await conn.execute(sql, params); return res; },
        };
        const out = await fn(q);
        await conn.commit();
        return out;
      } catch (err) {
        try { await conn.rollback(); } catch (e) { /* ignore */ }
        throw err;
      } finally {
        conn.release();
      }
    },
    // 命名锁事务：GET_LOCK 与 COMMIT/ROLLBACK 在同一连接上按「拿锁 → 开启事务 → 提交/回滚 → 解锁」顺序执行，
    // 解锁永远发生在提交之后。任何让事务/锁状态不确定的异常（拿锁结果未知、提交失败、回滚失败、解锁失败）
    // 都销毁连接（断连自动释放命名锁），绝不把状态未知的连接归还连接池。
    // 锁名按数据库实例内的库名隔离（同一 MySQL 实例的不同库共用锁名会互相阻塞）。
    async mysqlNamedTx(name, fn) {
      const lockName = 'laleme_' + createHash('sha1').update(dbLabel + '|' + String(name)).digest('hex').slice(0, 40);
      const conn = await pool.getConnection();
      let locked = false;
      let broken = false;
      let destroy = false;
      try {
        let lk;
        try {
          [lk] = await conn.query('SELECT GET_LOCK(?, 5) AS ok', [lockName]);
        } catch (err) {
          destroy = true; // 拿锁结果未知：连接状态不可信
          throw err;
        }
        // 只认驱动明确返回的 0/1（数字或数字字符串）：
        // 0=等待超时未拿到锁；1=已持有锁；NULL/缺行/异常值表示结果不确定（可能已持有锁），必须销毁连接
        const raw = lk && lk[0] ? lk[0].ok : undefined;
        if (raw === 0 || raw === '0') {
          return { busy: true };
        }
        if (raw !== 1 && raw !== '1') {
          destroy = true;
          throw Object.assign(new Error('PK 加入锁状态异常'), { status: 503 });
        }
        locked = true;
        try {
          await conn.beginTransaction();
          const q = {
            all: async (sql, params = []) => { const [rows] = await conn.execute(sql, params); return rows; },
            one: async (sql, params = []) => { const [rows] = await conn.execute(sql, params); return rows[0] || null; },
            run: async (sql, params = []) => { const [res] = await conn.execute(sql, params); return res; },
          };
          const out = await fn(q);
          try {
            await conn.commit();
          } catch (commitErr) {
            broken = true; // 提交结果未知：不得回滚/复用该连接
            throw commitErr;
          }
          return out;
        } catch (err) {
          if (!broken) {
            try {
              await conn.rollback();
            } catch (rbErr) {
              broken = true; // 回滚失败：事务状态未知
            }
          }
          throw err;
        }
      } finally {
        if (locked && !broken) {
          try {
            const [rel] = await conn.query('SELECT RELEASE_LOCK(?) AS ok', [lockName]);
            if (!rel || !rel[0] || Number(rel[0].ok) !== 1) {
              broken = true;
            }
          } catch (e) {
            broken = true;
          }
        }
        if (destroy || broken) {
          try { conn.destroy(); } catch (e) { /* ignore */ }
        } else {
          try { conn.release(); } catch (e) { /* ignore */ }
        }
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/* ------------------------------------------------------------------ */
/* 对外：仓储方法                                                       */
/* ------------------------------------------------------------------ */

export async function openDb() {
  const base = DRIVER === 'sqlite' ? await createSqlite() : await createMysql();

  base.upsertUser = async function upsertUser(openid, patch = {}) {
    const now = Date.now();
    // 空字符串视为「没传」：曾有调用把已设置的昵称覆盖成 NULL/空，榜单直接变回「拉友xxxx」
    if (patch.nick === '' || patch.nick === null) {
      delete patch.nick;
    }
    let existing = await base.one('SELECT * FROM users WHERE openid = ?', [openid]);
    if (!existing) {
      try {
        await base.run(
          'INSERT INTO users (openid, nick, avatar, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          [openid, patch.nick || null, patch.avatar || null, JSON.stringify(patch.settings || {}), now, now]
        );
        return { openid, nick: patch.nick || null, avatar: patch.avatar || null, settings: patch.settings || {}, createdAt: now };
      } catch (err) {
        // 并发首次登录：另一请求刚插入同一用户行，转为更新路径合并
        const msg = String(err && err.message || '');
        if (!/UNIQUE constraint failed|Duplicate entry/i.test(msg)) {
          throw err;
        }
        existing = await base.one('SELECT * FROM users WHERE openid = ?', [openid]);
        if (!existing) {
          throw err;
        }
      }
    }
    const nick = patch.nick === undefined ? existing.nick : patch.nick;
    const avatar = patch.avatar === undefined ? existing.avatar : patch.avatar;
    const settings = patch.settings === undefined ? existing.settings : JSON.stringify(patch.settings);
    await base.run('UPDATE users SET nick = ?, avatar = ?, settings = ?, updated_at = ? WHERE openid = ?', [
      nick, avatar, settings, now, openid,
    ]);
    return {
      openid,
      nick,
      avatar,
      settings: typeof settings === 'string' ? JSON.parse(settings) : settings,
      createdAt: existing.created_at,
    };
  };

  // 登录：同一事务内建档/更新资料并取得（或创建）账号世代；MySQL 先锁账号行再写，
  // 首次并发插入遇死锁时有界重试（SQLite 串行事务天然无死锁）
  // 补发邀请码（并发安全）：只有当前为空才写入，写后回读为准；唯一冲突时换一个重试
  const assignInviteCode = async (q, openid) => {
    for (let i = 0; i < 5; i += 1) {
      const row0 = await q.one('SELECT invite_code FROM users WHERE openid = ?', [openid]);
      if (!row0) {
        return '';
      }
      if (row0.invite_code) {
        return String(row0.invite_code);
      }
      const candidate = makeInviteCode();
      try {
        await q.run("UPDATE users SET invite_code = ? WHERE openid = ? AND (invite_code IS NULL OR invite_code = '')", [candidate, openid]);
      } catch (e) {
        // 唯一索引冲突：换码重试；其他错误照常抛出
        const msg = String((e && e.message) || '');
        if (!/UNIQUE constraint failed: users\.invite_code|Duplicate entry/i.test(msg)) {
          throw e;
        }
      }
      const row1 = await q.one('SELECT invite_code FROM users WHERE openid = ?', [openid]);
      if (row1 && row1.invite_code) {
        return String(row1.invite_code);
      }
    }
    return '';
  };

  base.loginAccount = async function loginAccount(openid, patch = {}) {
    const runOnce = () => base.tx(async (q) => {
      const now = Date.now();
      let existing;
      if (base.driver === 'mysql') {
        existing = await q.one('SELECT * FROM users WHERE openid = ? FOR UPDATE', [openid]);
      } else {
        existing = await q.one('SELECT * FROM users WHERE openid = ?', [openid]);
      }
      let inviteCode = '';
      if (!existing) {
        const nick0 = patch.nick || null;
        const avatar0 = patch.avatar || null;
        const settings0 = JSON.stringify(patch.settings || {});
        inviteCode = makeInviteCode();
        // 邀请来源：仅在新账号「首次建档」这一事务内写入，且只认服务端库中存在的邀请码；
        // 无效格式 / 查无此码 / 自己邀请自己 → 全部忽略，不写任何来源字段。
        // 老账号再次登录带来的 ref 一律不生效，保证归属不被随意改写。
        let invitedBy = null;
        let invitedAt = null;
        let inviteChannel = null;
        const ref = typeof patch.inviteRef === 'string' ? patch.inviteRef.trim() : '';
        if (isValidInviteCode(ref)) {
          const inviter = await q.one('SELECT openid FROM users WHERE invite_code = ?', [ref]);
          if (inviter && inviter.openid && inviter.openid !== openid) {
            invitedBy = inviter.openid;
            invitedAt = now;
            inviteChannel = normalizeChannel(patch.inviteChannel);
          }
        }
        await q.run(
          'INSERT INTO users (openid, nick, avatar, settings, created_at, updated_at, invite_code, invited_by, invited_at, invite_channel) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [openid, nick0, avatar0, settings0, now, now, inviteCode, invitedBy, invitedAt, inviteChannel]
        );
        existing = { openid, nick: nick0, avatar: avatar0, settings: settings0, invite_code: inviteCode };
      } else {
        let nick = existing.nick;
        let avatar = existing.avatar;
        let settings = existing.settings;
        let changed = false;
        if (patch.nick !== undefined && patch.nick !== '' && patch.nick !== null && patch.nick !== existing.nick) {
          nick = patch.nick;
          changed = true;
        }
        if (patch.avatar !== undefined && patch.avatar !== existing.avatar) {
          avatar = patch.avatar;
          changed = true;
        }
        if (patch.settings !== undefined) {
          settings = JSON.stringify(patch.settings);
          changed = true;
        }
        if (changed) {
          await q.run('UPDATE users SET nick = ?, avatar = ?, settings = ?, updated_at = ? WHERE openid = ?', [nick, avatar, settings, now, openid]);
          existing = { openid, nick, avatar, settings };
        }
        inviteCode = existing.invite_code ? String(existing.invite_code) : await assignInviteCode(q, openid);
      }
      let authRow = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
      if (!authRow) {
        const gen = randomUUID();
        if (base.driver === 'mysql') {
          await q.run('INSERT IGNORE INTO user_auth (openid, gen) VALUES (?, ?)', [openid, gen]);
        } else {
          await q.run('INSERT OR IGNORE INTO user_auth (openid, gen) VALUES (?, ?)', [openid, gen]);
        }
        authRow = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
      }
      let settingsObj = existing.settings;
      if (typeof settingsObj === 'string') {
        try { settingsObj = JSON.parse(settingsObj || '{}'); } catch (e) { settingsObj = {}; }
      }
      return {
        profile: { openid, nick: existing.nick, avatar: existing.avatar, settings: settingsObj },
        gen: String(authRow.gen),
        inviteCode,
      };
    });
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await runOnce();
      } catch (err) {
        lastErr = err;
        const code = err && (err.code || err.errno);
        const msg = String((err && err.message) || '');
        const deadlock = code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT' || code === 1213 || code === 1205;
        const codeDup = code === 1062 || code === 'ER_DUP_ENTRY' || /UNIQUE constraint failed: users\.invite_code|Duplicate entry .*invite_code/i.test(msg);
        if ((!deadlock && !codeDup) || attempt >= 3) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
      }
    }
    throw lastErr;
  };

  // 查询/补发自己的邀请码（需已登录）
  base.ensureInviteCode = async function ensureInviteCode(openid) {
    if (!openid) {
      return '';
    }
    const row = await base.one('SELECT invite_code FROM users WHERE openid = ?', [openid]);
    if (!row) {
      return '';
    }
    if (row.invite_code) {
      return String(row.invite_code);
    }
    return base.tx(async (q) => assignInviteCode(q, openid));
  };

  // 通过邀请码找邀请人 openid（格式不符 / 查无此码返回空串）
  base.inviteOwner = async function inviteOwner(code) {
    if (!isValidInviteCode(code)) {
      return '';
    }
    const row = await base.one('SELECT openid FROM users WHERE invite_code = ?', [code]);
    return row && row.openid ? String(row.openid) : '';
  };

  // 记录一次邀请链接访问（inviter_openid 允许为空：仅当码有效且可解析时写入）
  base.logInviteVisit = async function logInviteVisit(entry = {}) {
    await base.run(
      'INSERT INTO invite_visits (ref_code, inviter_openid, visitor_openid, channel, page, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [String(entry.ref || ''), entry.inviterOpenid || null, entry.visitorOpenid || null, entry.channel || null, entry.page || null, entry.createdAt || Date.now()]
    );
  };

  // 邀请来源查询：新用户 → 邀请人（openid / 昵称 / 入口 / 时间）；被邀请人为空的行是自然/历史用户
  base.inviteAttributionOf = async function inviteAttributionOf(openid) {
    if (!openid) {
      return null;
    }
    const row = await base.one(
      `SELECT u.openid AS invitee_openid, u.nick AS invitee_nick, u.invited_by, u.invited_at, u.invite_channel,
              inviter.nick AS inviter_nick
       FROM users u LEFT JOIN users inviter ON inviter.openid = u.invited_by
       WHERE u.openid = ?`,
      [openid]
    );
    return row || null;
  };

  // 幂等写入（事务内实现）：同一 (openid, clientId) 只保留一条，updatedAt 严格更大者胜
  // 序号由独立的用户级计数器分配（事务内完成），不随记录物理删除回退，也不受客户端时钟影响
  async function ensureRecordIn(q, openid, rec) {
    if (base.driver === 'mysql') {
      await q.run('INSERT INTO seq_counters (openid, val) VALUES (?, 1) ON DUPLICATE KEY UPDATE val = val + 1', [openid]);
    } else {
      await q.run('INSERT INTO seq_counters (openid, val) VALUES (?, 1) ON CONFLICT (openid) DO UPDATE SET val = val + 1', [openid]);
    }
    const counter = await q.one('SELECT val FROM seq_counters WHERE openid = ?', [openid]);
    const seq = Number(counter ? counter.val : 1);
    const id = randomUUID();
    const params = [
      id, openid, rec.clientId, rec.ts, rec.durationMin, rec.bristol, rec.mood, rec.color,
      rec.amount ?? null, rec.smell ?? null, rec.aux ?? null, seq,
      rec.deleted ? 1 : 0, rec.updatedAt,
    ];
    if (base.driver === 'mysql') {
      await q.run(
        `INSERT INTO records (id, openid, client_id, ts, duration_min, bristol, mood, color, amount, smell, aux, seq, deleted, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           ts = IF(VALUES(updated_at) > updated_at, VALUES(ts), ts),
           duration_min = IF(VALUES(updated_at) > updated_at, VALUES(duration_min), duration_min),
           bristol = IF(VALUES(updated_at) > updated_at, VALUES(bristol), bristol),
           mood = IF(VALUES(updated_at) > updated_at, VALUES(mood), mood),
           color = IF(VALUES(updated_at) > updated_at, VALUES(color), color),
           amount = IF(VALUES(updated_at) > updated_at, VALUES(amount), amount),
           smell = IF(VALUES(updated_at) > updated_at, VALUES(smell), smell),
           aux = IF(VALUES(updated_at) > updated_at, VALUES(aux), aux),
           seq = IF(VALUES(updated_at) > updated_at, VALUES(seq), seq),
           deleted = IF(VALUES(updated_at) > updated_at, VALUES(deleted), deleted),
           updated_at = GREATEST(updated_at, VALUES(updated_at))`,
        params
      );
    } else {
      await q.run(
        `INSERT INTO records (id, openid, client_id, ts, duration_min, bristol, mood, color, amount, smell, aux, seq, deleted, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (openid, client_id) DO UPDATE SET
           ts = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.ts ELSE records.ts END,
           duration_min = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.duration_min ELSE records.duration_min END,
           bristol = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.bristol ELSE records.bristol END,
           mood = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.mood ELSE records.mood END,
           color = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.color ELSE records.color END,
           amount = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.amount ELSE records.amount END,
           smell = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.smell ELSE records.smell END,
           aux = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.aux ELSE records.aux END,
           seq = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.seq ELSE records.seq END,
           deleted = CASE WHEN excluded.updated_at > records.updated_at THEN excluded.deleted ELSE records.deleted END,
           updated_at = MAX(records.updated_at, excluded.updated_at)`,
        params
      );
    }
    return q.one('SELECT * FROM records WHERE openid = ? AND client_id = ?', [openid, rec.clientId]);
  }

  base.ensureRecord = async function ensureRecord(openid, rec) {
    return base.tx((q) => ensureRecordIn(q, openid, rec));
  };

  // 整批同步推送在同一事务内完成：先锁定并校验用户仍存在，与注销事务串行。
  // 注销先提交：旧批次看到无用户行直接拒绝，不再写回；推送先提交：注销随后整批删除。
  base.syncPushBatch = async function syncPushBatch(openid, recs, clientId, tokenGen) {
    return base.tx(async (q) => {
      if (base.driver === 'mysql') {
        await q.one('SELECT openid FROM users WHERE openid = ? FOR UPDATE', [openid]);
      }
      const user = await q.one('SELECT openid, settings FROM users WHERE openid = ?', [openid]);
      if (!user) {
        const err = new Error('账号已注销，请重新登录');
        err.status = 403;
        err.code = 'account_deleted';
        throw err;
      }
      // tokenGen === null/undefined：调试鉴权不校验；''：旧版无世代令牌需重新进入；
      // 与 users.settings.sessionGen 不一致：账号注销重建后的旧会话令牌，不得再写入
      if (tokenGen !== null && tokenGen !== undefined) {
        if (!tokenGen) {
          const err = new Error('登录已升级，请重新进入');
          err.status = 401;
          err.code = 'reauth_required';
          throw err;
        }
        const authRow = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
        if (!authRow || String(authRow.gen) !== String(tokenGen)) {
          const err = new Error('登录会话已失效，请重新进入');
          err.status = 401;
          err.code = 'session_stale';
          throw err;
        }
      }
      for (const rec of recs) {
        await ensureRecordIn(q, openid, rec);
      }
      if (clientId) {
        if (base.driver === 'mysql') {
          await q.run(
            `INSERT INTO devices (openid, client_id, last_sync) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE last_sync = VALUES(last_sync)`,
            [openid, clientId, Date.now()]
          );
        } else {
          await q.run(
            `INSERT INTO devices (openid, client_id, last_sync) VALUES (?, ?, ?)
             ON CONFLICT (openid, client_id) DO UPDATE SET last_sync = excluded.last_sync`,
            [openid, clientId, Date.now()]
          );
        }
      }
      return recs.length;
    });
  };

  base.userExists = async function userExists(openid) {
    const row = await base.one('SELECT openid FROM users WHERE openid = ?', [openid]);
    return !!row;
  };

  // 账号世代独立存表（server 控制），不受用户提醒设置覆盖；
  // 同一事务内创建/复用，两个并发首次登录拿到同一世代
  base.ensureAccountGen = async function ensureAccountGen(openid) {
    return base.tx(async (q) => {
      if (base.driver === 'mysql') {
        await q.one('SELECT openid FROM users WHERE openid = ? FOR UPDATE', [openid]);
      }
      const cur = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
      if (cur && cur.gen) {
        return String(cur.gen);
      }
      const gen = randomUUID();
      if (base.driver === 'mysql') {
        await q.run('INSERT IGNORE INTO user_auth (openid, gen) VALUES (?, ?)', [openid, gen]);
      } else {
        await q.run('INSERT OR IGNORE INTO user_auth (openid, gen) VALUES (?, ?)', [openid, gen]);
      }
      const row = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
      return row ? String(row.gen) : gen;
    });
  };

  base.getAccountGen = async function getAccountGen(openid) {
    const row = await base.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
    return row && row.gen ? String(row.gen) : null;
  };

  // 进程内按账号串行锁：注销与实际发送（含等待 accessToken）互斥，保证注销提交后不会再开始发送或写回日志/额度
  const userLocks = new Map();
  base.withUserLock = function withUserLock(openid, fn) {
    const prev = userLocks.get(openid) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(() => {}, () => {});
    userLocks.set(openid, tail);
    tail.then(() => {
      if (userLocks.get(openid) === tail) {
        userLocks.delete(openid);
      }
    });
    return next;
  };

  // 同时锁多个账号：按账号字典序依次加锁，避免交叉派发时形成锁环
  base.withUserLocks = function withUserLocks(keys, fn) {
    const list = Array.from(new Set((keys || []).filter(Boolean))).sort();
    const run = (i) => {
      if (i >= list.length) {
        return Promise.resolve().then(fn);
      }
      return base.withUserLock(list[i], () => run(i + 1));
    };
    return run(0);
  };

  // 推送日志占位与注销串行：锁 users 行后校验账号世代/存在性再写 push_logs，注销后不会再写回日志
  base.markPushedAccount = async function markPushedAccount(openid, type, day, gen) {
    return base.tx(async (q) => {
      if (base.driver === 'mysql') {
        await q.one('SELECT openid FROM users WHERE openid = ? FOR UPDATE', [openid]);
      }
      const row = await q.one('SELECT settings FROM users WHERE openid = ?', [openid]);
      if (!row) {
        return 'no_user';
      }
      if (gen !== null && gen !== undefined) {
        const authRow = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
        if (!gen || !authRow || String(authRow.gen) !== String(gen)) {
          return 'stale';
        }
      }
      try {
        await q.run('INSERT INTO push_logs (openid, type, day, sent_at) VALUES (?, ?, ?, ?)', [openid, type, day, Date.now()]);
        return 'ok';
      } catch (e) {
        return 'dup';
      }
    });
  };

  // 增量拉取（按服务端变更序号 seq，不依赖客户端时钟）：游标是 (seq, client_id)
  base.pullRecordsSeq = async function pullRecordsSeq(openid, sinceSeq, sinceId, limit) {
    return base.all(
      `SELECT client_id, seq, ts, duration_min, bristol, mood, color, amount, smell, aux, deleted, updated_at
       FROM records WHERE openid = ?
         AND (seq > ? OR (seq = ? AND client_id > ?))
       ORDER BY seq ASC, client_id ASC LIMIT ?`,
      [openid, sinceSeq, sinceSeq, sinceId, limit]
    );
  };

  // 增量拉取（旧接口兼容）：游标是 (updated_at, client_id) 复合键
  // sinceId 为 null 时走旧语义（仅 updated_at > since），兼容老客户端
  base.pullRecords = async function pullRecords(openid, since, sinceId, limit) {
    if (sinceId === null || sinceId === undefined) {
      return base.all(
        `SELECT client_id, ts, duration_min, bristol, mood, color, amount, smell, aux, deleted, updated_at
         FROM records WHERE openid = ? AND updated_at > ?
         ORDER BY updated_at ASC, client_id ASC LIMIT ?`,
        [openid, since, limit]
      );
    }
    return base.all(
      `SELECT client_id, ts, duration_min, bristol, mood, color, amount, smell, aux, deleted, updated_at
       FROM records WHERE openid = ?
         AND (updated_at > ? OR (updated_at = ? AND client_id > ?))
       ORDER BY updated_at ASC, client_id ASC LIMIT ?`,
      [openid, since, since, sinceId, limit]
    );
  };

  base.countRecords = async function countRecords(openid) {
    const row = await base.one('SELECT COUNT(*) AS n FROM records WHERE openid = ? AND deleted = 0', [openid]);
    return Number(row?.n || 0);
  };

  base.touchDevice = async function touchDevice(openid, clientId) {
    const now = Date.now();
    if (base.driver === 'mysql') {
      await base.run(
        `INSERT INTO devices (openid, client_id, last_sync) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_sync = VALUES(last_sync)`,
        [openid, clientId, now]
      );
    } else {
      await base.run(
        `INSERT INTO devices (openid, client_id, last_sync) VALUES (?, ?, ?)
         ON CONFLICT (openid, client_id) DO UPDATE SET last_sync = excluded.last_sync`,
        [openid, clientId, now]
      );
    }
  };

  /* ---------- 好友 ---------- */

  base.addFriend = async function addFriend(x, y) {
    const [a, b] = x < y ? [x, y] : [y, x];
    const now = Date.now();
    if (base.driver === 'mysql') {
      await base.run(
        'INSERT INTO friends (a, b, status, created_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE status = VALUES(status)',
        [a, b, 'active', now]
      );
    } else {
      await base.run(
        'INSERT INTO friends (a, b, status, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (a, b) DO UPDATE SET status = excluded.status',
        [a, b, 'active', now]
      );
    }
  };

  base.removeFriend = async function removeFriend(x, y) {
    const [a, b] = x < y ? [x, y] : [y, x];
    await base.run('DELETE FROM friends WHERE a = ? AND b = ?', [a, b]);
  };

  base.friendIds = async function friendIds(openid) {
    const rows = await base.all(
      'SELECT a, b FROM friends WHERE status = ? AND (a = ? OR b = ?)',
      ['active', openid, openid]
    );
    return rows.map((r) => (r.a === openid ? r.b : r.a));
  };

  base.usersByIds = async function usersByIds(ids) {
    if (!ids.length) {
      return [];
    }
    const marks = ids.map(() => '?').join(',');
    return base.all(
      `SELECT openid, nick, avatar, updated_at FROM users WHERE openid IN (${marks})`,
      ids
    );
  };

  /* ---------- 好友订阅（谁拉了要通知我） ---------- */

  base.setSub = async function setSub(owner, target, on) {
    if (on) {
      const now = Date.now();
      if (base.driver === 'mysql') {
        await base.run(
          'INSERT INTO friend_subs (owner, target, created_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE created_at = VALUES(created_at)',
          [owner, target, now]
        );
      } else {
        await base.run(
          'INSERT INTO friend_subs (owner, target, created_at) VALUES (?, ?, ?) ON CONFLICT (owner, target) DO UPDATE SET created_at = excluded.created_at',
          [owner, target, now]
        );
      }
    } else {
      await base.run('DELETE FROM friend_subs WHERE owner = ? AND target = ?', [owner, target]);
    }
  };

  base.subsOf = async function subsOf(owner) {
    const rows = await base.all('SELECT target FROM friend_subs WHERE owner = ?', [owner]);
    return rows.map((r) => r.target);
  };

  /* ---------- PK 榜成员 ---------- */

  base.pkJoin = async function pkJoin(openid) {
    const now = Date.now();
    if (base.driver === 'mysql') {
      await base.run(
        'INSERT INTO pk_members (openid, joined_at, active) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE active = 1',
        [openid, now]
      );
    } else {
      await base.run(
        'INSERT INTO pk_members (openid, joined_at, active) VALUES (?, ?, 1) ON CONFLICT (openid) DO UPDATE SET active = 1',
        [openid, now]
      );
    }
  };

  base.pkLeave = async function pkLeave(openid) {
    const now = Date.now();
    // 退榜与一起蹲清理放在同一事务：旧客户端只调 /api/pk/leave 也会立即下线并清掉待收祈愿
    return base.tx(async (q) => {
      if (base.driver === 'mysql') {
        // 与发送/开蹲/注销统一先锁成员行，避免资格检查与退榜之间插入写入
        await q.one('SELECT openid FROM pk_members WHERE openid = ? FOR UPDATE', [openid]);
      }
      await q.run('UPDATE pk_members SET active = 0 WHERE openid = ?', [openid]);
      // 早已到期却未惰性收尾的旧场次：按原到期时间结算为 EXPIRED，避免退榜把它变成「刚结束」躲过 7 天清理
      await q.run(
        "UPDATE pk_squat_sessions SET ended_at = expires_at, end_reason = 'EXPIRED', lease_until = 0, revision = revision + 1, updated_at = ? WHERE openid = ? AND ended_at IS NULL AND expires_at < ?",
        [now, openid, now]
      );
      await q.run(
        "UPDATE pk_squat_sessions SET ended_at = ?, end_reason = 'LEFT', lease_until = 0, revision = revision + 1, updated_at = ? WHERE openid = ? AND ended_at IS NULL",
        [now, now, openid]
      );
      // 撤销入榜期间的公开余波：退榜后再入榜不会恢复旧 RECENT
      await q.run(
        'UPDATE pk_squat_sessions SET lease_until = 0, updated_at = ? WHERE openid = ? AND ended_at IS NOT NULL AND lease_until > 0',
        [now, openid]
      );
      await q.run('DELETE FROM pk_cheers WHERE sender_openid = ? OR receiver_openid = ?', [openid, openid]);
      await q.run('DELETE FROM pk_cheer_cursors WHERE openid = ?', [openid]);
    });
  };

  base.pkIsMember = async function pkIsMember(openid) {
    const row = await base.one('SELECT active FROM pk_members WHERE openid = ?', [openid]);
    return !!row && Number(row.active) === 1;
  };

  base.pkMembers = async function pkMembers(limit) {
    return base.all(
      'SELECT openid FROM pk_members WHERE active = 1 ORDER BY joined_at ASC, openid ASC LIMIT ?',
      [limit]
    );
  };

  // 全部有效成员：发送资格与一起蹲视图以实际有效成员行为准，不受榜单前 100 快照限制
  base.pkActiveMembers = async function pkActiveMembers() {
    return base.all(
      'SELECT openid FROM pk_members WHERE active = 1 ORDER BY joined_at ASC, openid ASC'
    );
  };

  base.pkCount = async function pkCount() {
    const row = await base.one('SELECT COUNT(*) AS n FROM pk_members WHERE active = 1');
    return Number(row?.n || 0);
  };

  /* ---------- 邀请 ---------- */

  base.createInvite = async function createInvite(from, token, expireAt) {
    await base.run('INSERT INTO invites (token, from_id, expire_at, used) VALUES (?, ?, ?, 0)', [token, from, expireAt]);
  };

  base.takeInvite = async function takeInvite(token) {
    const row = await base.one('SELECT * FROM invites WHERE token = ?', [token]);
    if (!row || row.used || Number(row.expire_at) < Date.now()) {
      return null;
    }
    await base.run('UPDATE invites SET used = 1 WHERE token = ?', [token]);
    return row;
  };

  /* ---------- 订阅额度与发送记录 ---------- */

  base.addQuota = async function addQuota(openid, templateId, n) {
    const now = Date.now();
    if (base.driver === 'mysql') {
      await base.run(
        'INSERT INTO push_quota (openid, template_id, count, updated_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE count = count + VALUES(count), updated_at = VALUES(updated_at)',
        [openid, templateId, n, now]
      );
    } else {
      await base.run(
        'INSERT INTO push_quota (openid, template_id, count, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (openid, template_id) DO UPDATE SET count = push_quota.count + excluded.count, updated_at = excluded.updated_at',
        [openid, templateId, n, now]
      );
    }
  };

  base.quotaOf = async function quotaOf(openid, templateId) {
    const row = await base.one('SELECT count FROM push_quota WHERE openid = ? AND template_id = ?', [openid, templateId]);
    return Number(row?.count || 0);
  };

  base.consumeQuota = async function consumeQuota(openid, templateId) {
    await base.run(
      'UPDATE push_quota SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END WHERE openid = ? AND template_id = ?',
      [openid, templateId]
    );
  };

  base.markPushed = async function markPushed(openid, type, day) {
    try {
      await base.run('INSERT INTO push_logs (openid, type, day, sent_at) VALUES (?, ?, ?, ?)', [openid, type, day, Date.now()]);
      return true;
    } catch {
      return false; // 主键冲突 = 今天已经发过
    }
  };

  // 发送失败时撤销占位，否则这一天的提醒名额会被白白吃掉
  base.clearPushed = async function clearPushed(openid, type, day) {
    await base.run('DELETE FROM push_logs WHERE openid = ? AND type = ? AND day = ?', [openid, type, day]);
  };

  base.pushedToday = async function pushedToday(openid, type, day) {
    const row = await base.one('SELECT 1 AS x FROM push_logs WHERE openid = ? AND type = ? AND day = ?', [openid, type, day]);
    return !!row;
  };

  /* ---------- 统计用：取一批用户近 N 天的记录 ---------- */

  base.recordsSince = async function recordsSince(ids, sinceTs) {
    if (!ids.length) {
      return [];
    }
    const marks = ids.map(() => '?').join(',');
    return base.all(
      `SELECT openid, ts, duration_min FROM records
       WHERE openid IN (${marks}) AND deleted = 0 AND ts >= ?
       ORDER BY ts DESC`,
      [...ids, sinceTs]
    );
  };

  // 榜单统计专用：按成员 + 东八区自然日聚合，避免把 90 天明细全部拉回 Node。
  // 与 recordsSince + summarize 口径一致：仅未删除、ts >= sinceTs；正时长计入平均时长。
  // 日序号公式：FLOOR((ts + 28800000) / 86400000)，与 stats.dayIndex 等价。
  base.recordsDailyAgg = async function recordsDailyAgg(ids, sinceTs) {
    if (!ids.length) {
      return [];
    }
    const marks = ids.map(() => '?').join(',');
    return base.all(
      `SELECT openid,
              FLOOR((ts + 28800000) / 86400000) AS day_idx,
              COUNT(*) AS n,
              SUM(CASE WHEN duration_min > 0 THEN duration_min ELSE 0 END) AS dur_sum,
              SUM(CASE WHEN duration_min > 0 THEN 1 ELSE 0 END) AS dur_count
       FROM records
       WHERE openid IN (${marks}) AND deleted = 0 AND ts >= ?
       GROUP BY openid, FLOOR((ts + 28800000) / 86400000)`,
      [...ids, sinceTs]
    );
  };

  // 加入 PK 榜：容量判断与写入在同一串行区间内，避免最后一位被并发超卖。
  // MySQL 用命名锁跨连接串行（短临界区，不锁记录表）；SQLite 本身全连接串行事务。
  base.pkJoinWithLimit = async function pkJoinWithLimit(openid, limit) {
    const doJoin = async (q) => {
      const existing = await q.one('SELECT active FROM pk_members WHERE openid = ?', [openid]);
      if (existing && Number(existing.active) === 1) {
        return { joined: true, already: true };
      }
      const cnt = await q.one('SELECT COUNT(*) AS n FROM pk_members WHERE active = 1', []);
      if (Number(cnt?.n || 0) >= limit) {
        return { joined: false, full: true };
      }
      const now = Date.now();
      if (base.driver === 'mysql') {
        await q.run(
          'INSERT INTO pk_members (openid, joined_at, active) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE active = 1, joined_at = VALUES(joined_at)',
          [openid, now]
        );
      } else {
        await q.run(
          'INSERT INTO pk_members (openid, joined_at, active) VALUES (?, ?, 1) ON CONFLICT (openid) DO UPDATE SET active = 1, joined_at = excluded.joined_at',
          [openid, now]
        );
      }
      return { joined: true, already: false };
    };
    if (base.driver === 'mysql') {
      // 命名锁覆盖到事务 COMMIT 之后才释放，避免下一连接读到未提交的 99 人快照而超卖
      return base.mysqlNamedTx('laleme_pk_join', doJoin);
    }
    // SQLite 为单连接串行事务，天然互斥
    return base.tx(doJoin);
  };

  /* ---------- PK 签（个人签文，账号级持久化；退出/重新加入 PK 不删除，仅注销时清除） ---------- */

  base.pkSignOf = async function pkSignOf(openid) {
    const row = await base.one('SELECT content, updated_at FROM pk_signs WHERE openid = ?', [openid]);
    if (!row) {
      return { content: '', updatedAt: 0 };
    }
    return { content: row.content || '', updatedAt: Number(row.updated_at) || 0 };
  };

  // LWW 写入：仅当 incoming updatedAt 严格大于已存版本才覆盖；相同版本内容不同保留原值并返回 conflict。
  // 单条原子 upsert，避免并发 PUT 与 MySQL 锁竞争；写入后回读为准，调用方据此判断是否被接受。
  base.pkSignPut = async function pkSignPut(openid, content, updatedAt) {
    const now = Date.now();
    if (base.driver === 'mysql') {
      await base.run(
        `INSERT INTO pk_signs (openid, content, updated_at, created_at) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           content = IF(VALUES(updated_at) > updated_at, VALUES(content), content),
           updated_at = IF(VALUES(updated_at) > updated_at, VALUES(updated_at), updated_at)`,
        [openid, content, updatedAt, now]
      );
    } else {
      await base.run(
        `INSERT INTO pk_signs (openid, content, updated_at, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(openid) DO UPDATE SET
           content = CASE WHEN excluded.updated_at > pk_signs.updated_at THEN excluded.content ELSE pk_signs.content END,
           updated_at = CASE WHEN excluded.updated_at > pk_signs.updated_at THEN excluded.updated_at ELSE pk_signs.updated_at END`,
        [openid, content, updatedAt, now]
      );
    }
    const row = await base.one('SELECT content, updated_at FROM pk_signs WHERE openid = ?', [openid]);
    const sign = row
      ? { content: row.content || '', updatedAt: Number(row.updated_at) || 0 }
      : { content: '', updatedAt: 0 };
    const accepted = sign.content === content && sign.updatedAt === updatedAt;
    return { sign, conflict: !accepted };
  };

  // 注销：把这个 openid 的所有痕迹删干净（记录、关系、额度、日志、账号、一起蹲）
  base.purgeUser = async function purgeUser(openid, expectedGen) {
    // 与提醒派发等进程内异步任务串行；随后事务再与同步批次/退榜串行
    return base.withUserLock(openid, () => base.tx(async (q) => {
      if (base.driver === 'mysql') {
        // 先锁 users 行：与 syncPushBatch 的整批写入串行，保证注销确认后旧同步批次无法再提交
        await q.one('SELECT openid FROM users WHERE openid = ? FOR UPDATE', [openid]);
        await q.one('SELECT openid FROM pk_members WHERE openid = ? FOR UPDATE', [openid]);
      }
      if (expectedGen) {
        // 持锁后再核一次账号世代：旧令牌不得清理重建后的新账号；账号已不存在则幂等返回
        const authRow = await q.one('SELECT gen FROM user_auth WHERE openid = ?', [openid]);
        if (!authRow) {
          return { alreadyDeleted: true };
        }
        if (String(authRow.gen) !== String(expectedGen)) {
          const err = new Error('登录会话已失效，请重新进入');
          err.status = 401;
          err.code = 'session_stale';
          throw err;
        }
      }
      await q.run('DELETE FROM records WHERE openid = ?', [openid]);
      await q.run('DELETE FROM seq_counters WHERE openid = ?', [openid]);
      await q.run('DELETE FROM friends WHERE a = ? OR b = ?', [openid, openid]);
      await q.run('DELETE FROM invites WHERE from_id = ?', [openid]);
      await q.run('DELETE FROM push_quota WHERE openid = ?', [openid]);
      await q.run('DELETE FROM push_logs WHERE openid = ?', [openid]);
      await q.run('DELETE FROM friend_subs WHERE owner = ? OR target = ?', [openid, openid]);
      await q.run('DELETE FROM pk_members WHERE openid = ?', [openid]);
      await q.run('DELETE FROM devices WHERE openid = ?', [openid]);
      await q.run('DELETE FROM pk_squat_sessions WHERE openid = ?', [openid]);
      await q.run('DELETE FROM pk_cheers WHERE sender_openid = ? OR receiver_openid = ?', [openid, openid]);
      await q.run('DELETE FROM pk_cheer_counters WHERE openid = ?', [openid]);
      await q.run('DELETE FROM pk_cheer_cursors WHERE openid = ?', [openid]);
      await q.run('DELETE FROM pk_cheer_limits WHERE sender_openid = ? OR target_openid = ?', [openid, openid]);
      await q.run('DELETE FROM user_auth WHERE openid = ?', [openid]);
      await q.run('DELETE FROM pk_signs WHERE openid = ?', [openid]);
      // 邀请来源：注销者的访问记录删除；其作为邀请人的归属字段一并清空（不留已注销账号的 openid 引用）
      await q.run('DELETE FROM invite_visits WHERE inviter_openid = ? OR visitor_openid = ?', [openid, openid]);
      await q.run('UPDATE users SET invited_by = NULL, invited_at = NULL, invite_channel = NULL WHERE invited_by = ?', [openid]);
      await q.run('DELETE FROM users WHERE openid = ?', [openid]);
      return { deleted: true };
    }));
  };

  return base;
}
