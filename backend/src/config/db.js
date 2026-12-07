const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config();

let activePool = null;
let dbStatus = {
  connected: false,
  mode: 'DISCONNECTED', // 'POSTGRESQL' or 'PG_MEM_FALLBACK'
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT, 10) || 5432,
  database: process.env.DB_NAME || 'scrum_db',
  user: process.env.DB_USER || 'postgres',
  error: null,
};

// Cấu hình pool kết nối PostgreSQL thực tế (Hỗ trợ DATABASE_URL trên Render/Railway/Supabase/Neon)
const connectionString = process.env.DATABASE_URL;
if (connectionString) {
  try {
    const parsed = new URL(connectionString);
    dbStatus.host = parsed.hostname;
    dbStatus.port = parseInt(parsed.port, 10) || 5432;
    dbStatus.user = parsed.username;
    dbStatus.database = parsed.pathname.replace(/^\//, '') || dbStatus.database;
  } catch (_) {}
}

const realPool = connectionString
  ? new Pool({
      connectionString,
      ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
      connectionTimeoutMillis: 5000,
    })
  : new Pool({
      host: dbStatus.host,
      port: dbStatus.port,
      user: dbStatus.user,
      password: process.env.DB_PASSWORD || 'postgres',
      database: dbStatus.database,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });

// Hàm khởi tạo bảng từ schema.sql
const executeSchema = async (targetPool) => {
  const schemaPath = path.join(__dirname, '../database/schema.sql');
  if (fs.existsSync(schemaPath)) {
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await targetPool.query(sql);
  }
  // Auto-heal any 7-seater MPV vehicles that were inadvertently reduced to 4 seats
  try {
    await targetPool.query(`
      UPDATE vehicles 
      SET capacity = 7 
      WHERE (make_model ILIKE '%MPV%' OR make_model ILIKE '%Caravelle%' OR make_model ILIKE '%V-Class%')
        AND capacity < 7;
    `);
  } catch (_) {}

  // Automatically ensure default fleet has 150 vehicles and 150 drivers
  try {
    const { ensureDefaultFleet150 } = require('../database/seed150');
    await ensureDefaultFleet150(targetPool, { silent: false });
  } catch (seedErr) {
    console.warn('⚠️ [Database] Không thể tự động seed 150 xe & tài xế:', seedErr.message);
  }
};

// Khởi tạo kết nối (chống chạy đồng thời gây deadlock)
let initPromise = null;
const initConnection = async () => {
  if (activePool) return true;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const client = await realPool.connect();
      const result = await client.query('SELECT NOW() as server_time, current_database() as db_name');
      client.release();

      dbStatus.connected = true;
      dbStatus.mode = 'POSTGRESQL';
      dbStatus.database = result.rows[0].db_name;
      dbStatus.error = null;

      console.log('---------------------------------------------------------');
      console.log(`✅ [Database] Đã kết nối PostgreSQL thành công!`);
      console.log(`📡 [Database] Host: ${dbStatus.host}:${dbStatus.port} | DB: ${dbStatus.database}`);
      console.log('---------------------------------------------------------');

      // Tự động tạo bảng nếu chưa có
      await executeSchema(realPool);
      activePool = realPool;
      console.log('✅ [Database] Đã đồng bộ bảng "accounts" và "mock_cards" vào PostgreSQL!');

      return true;
    } catch (error) {
      dbStatus.error = error.message;
      console.warn('---------------------------------------------------------');
      console.warn(`⚠️ [Database] Không thể kết nối tới PostgreSQL (${dbStatus.host}:${dbStatus.port})`);
      console.warn(`   Nguyên nhân: ${error.message}`);
      console.warn(`🔄 [Database] Tự động kích hoạt cơ chế pg-mem (PostgreSQL in-memory) để ứng dụng có thể chạy ngay trên máy nhóm mà không bị dừng.`);
      console.warn(`💡 [Database Tip] Để kết nối PostgreSQL thật: cài PostgreSQL hoặc chạy "docker compose up -d"`);
      console.warn('---------------------------------------------------------');

      try {
        const { newDb } = require('pg-mem');
        const memDb = newDb();
        const { Pool: MemPool } = memDb.adapters.createPg();
        const memPool = new MemPool();

        await executeSchema(memPool);
        activePool = memPool;

        dbStatus.connected = true;
        dbStatus.mode = 'PG_MEM_FALLBACK';
        console.log('✅ [Database Fallback] pg-mem đã sẵn sàng với bảng "accounts" và "mock_cards" mẫu!');
        return true;
      } catch (memError) {
        console.error('❌ [Database Fallback] Lỗi pg-mem:', memError.message);
        dbStatus.connected = false;
        initPromise = null;
        return false;
      }
    }
  })();

  return initPromise;
};

// Hàm query mặc định
const defaultQuery = async (text, params) => {
  if (!activePool) {
    await initConnection();
  }
  return activePool.query(text, params);
};

const dbExport = {
  query: defaultQuery,
  // Hàm lấy client kết nối (hỗ trợ transaction, row-level locking và tương thích mock test)
  getClient: async () => {
    // Nếu test suite ghi đè db.query bằng in-memory pool (pg-mem)
    if (dbExport.query !== defaultQuery) {
      return {
        query: (sql, params) => dbExport.query(sql, params),
        release: () => {},
      };
    }
    if (!activePool) {
      await initConnection();
    }
    return activePool.connect();
  },
  initConnection,
  getDbStatus: () => ({ ...dbStatus }),
  getPool: () => activePool,
};

module.exports = dbExport;
