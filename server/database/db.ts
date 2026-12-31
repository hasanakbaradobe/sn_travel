/**
 * SN Travels Agency — Database Connection & Storage Engine
 * Connects to MySQL/MariaDB via mysql2 connection pool.
 * Provides fallback embedded relational store with disk persistence
 * so the application is immediately operational in any environment.
 */

import mysql from 'mysql2/promise';
import fs from 'fs';
import path from 'path';
import { hashPassword, timingSafeEqualStrings } from '../services/auth.ts';

function sanitizeSafeClientUrl(rawUrl: string | null | undefined, allowDataImage = false): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  // Strip ASCII control characters before scheme check
  // eslint-disable-next-line no-control-regex
  const cleaned = trimmed.replace(/[\x00-\x20\x7f]/g, '');
  if (allowDataImage && /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(cleaned)) {
    return trimmed;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

// Environment variables
const DB_HOST = process.env.DB_HOST;
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER;
const DB_PASSWORD = process.env.DB_PASSWORD;
const DB_NAME = process.env.DB_NAME || 'sn_travels_visa';

const DB_SSL = process.env.DB_SSL === 'true' || process.env.MYSQL_SSL === 'true';

let pool: mysql.Pool | null = null;
let isConnectedToMySQL = false;
let connectionError: string | null = null;
let schemaInitialized = false;
let hasCompletedInitialSync = false;
let hasCompletedSecondarySync = false;
let initialSyncPromise: Promise<void> | null = null;
let secondarySyncPromise: Promise<void> | null = null;
const syncCompletedListeners = new Set<() => void>();
let lastProbeAttemptTime = 0;
let lastPingMs: number | null = null;
let inFlightProbePromise: Promise<boolean> | null = null;
const PROBE_COOLDOWN_MS = 10000;

function isTransientMySQLError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'PROTOCOL_CONNECTION_LOST' ||
    code === 'PROTOCOL_PACKETS_OUT_OF_ORDER' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' ||
    code === 'ER_SERVER_SHUTDOWN' ||
    code === 'ER_TOO_MANY_USER_CONNECTIONS' ||
    code === 'ER_CON_COUNT_ERROR' ||
    code === 'ER_LOCK_DEADLOCK' ||
    code === 'ER_LOCK_WAIT_TIMEOUT' ||
    code === 'ER_NET_READ_INTERRUPTED' ||
    code === 'ER_NET_WRITE_INTERRUPTED' ||
    code === 'ER_QUERY_INTERRUPTED' ||
    msg.includes('connection lost') ||
    msg.includes('closed state') ||
    msg.includes('read econnreset') ||
    msg.includes('socket hang up') ||
    msg.includes('deadlock') ||
    msg.includes('lock wait timeout') ||
    msg.includes('timed out')
  );
}

/**
 * Lightweight connection probe ONLY (no DDL / ALTER TABLE / INFORMATION_SCHEMA blocking).
 * Schema verification and one-time migrations run asynchronously in ensureMySQLSchemaOnce().
 */
async function probeMySQLConnection(force = false): Promise<boolean> {
  if (!pool) return false;
  const now = Date.now();
  if (!force && !isConnectedToMySQL && lastProbeAttemptTime > 0 && now - lastProbeAttemptTime < PROBE_COOLDOWN_MS) {
    return false;
  }
  if (inFlightProbePromise) {
    return inFlightProbePromise;
  }

  lastProbeAttemptTime = now;
  inFlightProbePromise = (async () => {
    const startMs = Date.now();
    try {
      await pool!.query({ sql: '/* probe */ SELECT 1', timeout: 6000 });
      lastPingMs = Date.now() - startMs;
      if (!isConnectedToMySQL) {
        console.log(`[Database] Connected to MySQL database "${DB_NAME}" at ${DB_HOST}:${DB_PORT} (${lastPingMs}ms)`);
      }
      isConnectedToMySQL = true;
      connectionError = null;
      return true;
    } catch (err: any) {
      isConnectedToMySQL = false;
      connectionError = err?.message || String(err);
      console.warn(`[Database] MySQL connection probe failed (${connectionError}). Using fast local store.`);
      return false;
    } finally {
      inFlightProbePromise = null;
    }
  })();

  return inFlightProbePromise;
}

/**
 * One-time background schema, index, and seed verifier.
 * Skips immediately if settings already contain schema_migrations_v2 = '1' so restarts incur zero DDL overhead.
 */
async function ensureMySQLSchemaOnce(): Promise<void> {
  if (!pool || !isConnectedToMySQL || schemaInitialized) return;

  // Fast-path skip if schema_migrations_v7 was already loaded in Phase 1 settings
  const alreadyMigrated = (store?.settings || []).some(
    (s: any) => s.setting_key === 'schema_migrations_v7' && String(s.setting_value) === '1'
  );
  if (alreadyMigrated) {
    schemaInitialized = true;
    return;
  }

  let conn: mysql.PoolConnection | null = null;
  try {
    conn = await pool.getConnection();
    // 1. Ensure newer tables exist
    await Promise.allSettled([
      conn.query(`
            CREATE TABLE IF NOT EXISTS follow_ups (
              id INT AUTO_INCREMENT PRIMARY KEY,
              client_id INT NOT NULL,
              title VARCHAR(255) NOT NULL,
              reason VARCHAR(150) NOT NULL,
              channel ENUM('WhatsApp', 'Phone Call', 'WeChat', 'Email', 'SMS') NOT NULL DEFAULT 'WhatsApp',
              cadence ENUM('1 Month', '2 Months', '3 Months', '6 Months', 'One-time') NOT NULL DEFAULT '1 Month',
              due_date DATE NOT NULL,
              notes TEXT DEFAULT NULL,
              message_template TEXT DEFAULT NULL,
              status ENUM('Pending', 'Completed', 'Cancelled') NOT NULL DEFAULT 'Pending',
              priority ENUM('Low', 'Normal', 'High', 'Urgent') NOT NULL DEFAULT 'Normal',
              task_id INT DEFAULT NULL,
              assigned_user_id INT DEFAULT NULL,
              completed_at DATETIME DEFAULT NULL,
              completed_notes TEXT DEFAULT NULL,
              created_by_user_id INT DEFAULT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              INDEX idx_fu_client (client_id),
              INDEX idx_fu_due (due_date),
              INDEX idx_fu_status (status),
              INDEX idx_fu_due_status (due_date, status),
              INDEX idx_fu_task (task_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
          conn.query(`
            CREATE TABLE IF NOT EXISTS invoice_settings (
              id INT AUTO_INCREMENT PRIMARY KEY,
              company_name VARCHAR(255) NOT NULL DEFAULT 'SN Travels Agency',
              company_tagline VARCHAR(255) DEFAULT 'China Visa & Travel Processing Specialists',
              logo_url TEXT DEFAULT NULL,
              phone VARCHAR(50) DEFAULT '+971 4 399 2200',
              whatsapp VARCHAR(50) DEFAULT '+971 50 123 4567',
              email VARCHAR(191) DEFAULT 'visa@sn-travelsagency.com',
              website VARCHAR(191) DEFAULT 'sn-travelsagency.com',
              address TEXT DEFAULT 'Office 402, Al Hudaiba Awards Building, 2nd December St, Dubai, UAE',
              tax_number VARCHAR(100) DEFAULT NULL,
              bank_details TEXT DEFAULT NULL,
              payment_notes TEXT DEFAULT NULL,
              terms_and_conditions TEXT DEFAULT NULL,
              signature_enabled TINYINT(1) NOT NULL DEFAULT 1,
              signature_name VARCHAR(150) DEFAULT 'Sarah Nadeem',
              signature_designation VARCHAR(150) DEFAULT 'Managing Director',
              signature_image_url LONGTEXT DEFAULT NULL,
              signature_style VARCHAR(20) DEFAULT 'script',
              default_currency VARCHAR(10) NOT NULL DEFAULT 'MYR',
              invoice_prefix VARCHAR(20) NOT NULL DEFAULT 'INV-2026-',
              next_number INT NOT NULL DEFAULT 1001,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
          conn.query(`
            CREATE TABLE IF NOT EXISTS invoice_catalog_items (
              id INT AUTO_INCREMENT PRIMARY KEY,
              name VARCHAR(200) NOT NULL,
              description TEXT DEFAULT NULL,
              default_unit_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
              category VARCHAR(100) DEFAULT 'Visa Services',
              is_active TINYINT(1) NOT NULL DEFAULT 1,
              display_order INT NOT NULL DEFAULT 0,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              INDEX idx_catalog_active (is_active),
              INDEX idx_catalog_order (display_order)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
          conn.query(`
            CREATE TABLE IF NOT EXISTS invoices (
              id INT AUTO_INCREMENT PRIMARY KEY,
              invoice_number VARCHAR(50) NOT NULL UNIQUE,
              client_id INT NOT NULL,
              issue_date DATE NOT NULL,
              due_date DATE DEFAULT NULL,
              status ENUM('Pending', 'Paid', 'Partial', 'Cancelled') NOT NULL DEFAULT 'Pending',
              payment_method ENUM('Cash', 'Bank Transfer', 'Credit Card', 'WeChat Pay', 'Alipay', 'Other') DEFAULT NULL,
              currency VARCHAR(10) NOT NULL DEFAULT 'MYR',
              subtotal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              discount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0.00,
              tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              total_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              balance_due DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              notes TEXT DEFAULT NULL,
              created_by_user_id INT DEFAULT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              INDEX idx_invoices_client (client_id),
              INDEX idx_invoices_number (invoice_number),
              INDEX idx_invoices_status (status),
              INDEX idx_invoices_date (issue_date)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
          conn.query(`
            CREATE TABLE IF NOT EXISTS invoice_items (
              id INT AUTO_INCREMENT PRIMARY KEY,
              invoice_id INT NOT NULL,
              catalog_item_id INT DEFAULT NULL,
              description VARCHAR(255) NOT NULL,
              quantity INT NOT NULL DEFAULT 1,
              unit_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
              INDEX idx_inv_items_invoice (invoice_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
          conn.query(`
            CREATE TABLE IF NOT EXISTS client_email_templates (
              id INT AUTO_INCREMENT PRIMARY KEY,
              name VARCHAR(150) NOT NULL,
              category VARCHAR(60) NOT NULL DEFAULT 'General',
              subject VARCHAR(255) NOT NULL DEFAULT '',
              body LONGTEXT NOT NULL,
              is_active TINYINT(1) NOT NULL DEFAULT 1,
              display_order INT NOT NULL DEFAULT 0,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              INDEX idx_email_templates_active (is_active),
              INDEX idx_email_templates_order (display_order)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
          conn.query(`
            CREATE TABLE IF NOT EXISTS trusted_devices (
              id INT AUTO_INCREMENT PRIMARY KEY,
              user_id INT NOT NULL,
              device_token_hash CHAR(64) NOT NULL UNIQUE,
              device_name VARCHAR(160) NOT NULL,
              ip_address VARCHAR(64) DEFAULT NULL,
              user_agent VARCHAR(255) DEFAULT NULL,
              last_used_at DATETIME NOT NULL,
              expires_at DATETIME NOT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              INDEX idx_trusted_devices_user (user_id),
              INDEX idx_trusted_devices_expires (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          `),
        ]);

        // 2. Check existing indexes in a single query and only create missing ones in parallel
        try {
          const [idxRows]: any = await conn.query(
            `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE()`
          );
          const existingIndexes = new Set(
            Array.isArray(idxRows) ? idxRows.map((r: any) => String(r.INDEX_NAME || r.index_name)) : []
          );

          const desiredIndexes: Array<[string, string]> = [
            ['idx_tasks_app_id', 'CREATE INDEX idx_tasks_app_id ON tasks(application_id)'],
            ['idx_tasks_client_id', 'CREATE INDEX idx_tasks_client_id ON tasks(client_id)'],
            ['idx_tasks_status', 'CREATE INDEX idx_tasks_status ON tasks(status)'],
            ['idx_tasks_due', 'CREATE INDEX idx_tasks_due ON tasks(due_date)'],
            ['idx_tasks_due_status', 'CREATE INDEX idx_tasks_due_status ON tasks(due_date, status)'],
            ['idx_tasks_client_due', 'CREATE INDEX idx_tasks_client_due ON tasks(client_id, due_date)'],
            ['idx_apps_client_id', 'CREATE INDEX idx_apps_client_id ON visa_applications(client_id)'],
            ['idx_apps_status', 'CREATE INDEX idx_apps_status ON visa_applications(status)'],
            ['idx_apps_delivery', 'CREATE INDEX idx_apps_delivery ON visa_applications(delivery_date)'],
            ['idx_apps_status_delivery', 'CREATE INDEX idx_apps_status_delivery ON visa_applications(status, delivery_date)'],
            ['idx_apps_client_status', 'CREATE INDEX idx_apps_client_status ON visa_applications(client_id, status)'],
            ['idx_app_hist_app_id', 'CREATE INDEX idx_app_hist_app_id ON application_status_history(application_id)'],
            ['idx_hb_client_id', 'CREATE INDEX idx_hb_client_id ON hotel_bookings(client_id)'],
            ['idx_hb_status', 'CREATE INDEX idx_hb_status ON hotel_bookings(status)'],
            ['idx_hb_dates', 'CREATE INDEX idx_hb_dates ON hotel_bookings(check_in_date, check_out_date)'],
            ['idx_hb_checkout_status', 'CREATE INDEX idx_hb_checkout_status ON hotel_bookings(check_out_date, status)'],
            ['idx_act_created', 'CREATE INDEX idx_act_created ON activity_logs(created_at)'],
            ['idx_act_entity', 'CREATE INDEX idx_act_entity ON activity_logs(entity_type, entity_id)'],
          ];

          const missingQueries = desiredIndexes
            .filter(([name]) => !existingIndexes.has(name))
            .map(([, sql]) => conn.query(sql).catch(() => {}));

          if (missingQueries.length > 0) {
            await Promise.allSettled(missingQueries);
          }
        } catch {}

        // 3. Seed initial invoice settings & catalog in background if empty
        try {
          const [[invSetRows], [catCountRows], [seededRows], [myrMigRows]]: any = await Promise.all([
            conn.query('SELECT COUNT(*) as cnt FROM invoice_settings'),
            conn.query('SELECT COUNT(*) as cnt FROM invoice_catalog_items'),
            conn.query("SELECT setting_value FROM settings WHERE setting_key = 'invoice_catalog_seeded' LIMIT 1").catch(() => [[]]),
            conn.query("SELECT setting_value FROM settings WHERE setting_key = 'default_currency_myr_set' LIMIT 1").catch(() => [[]]),
          ]);

          // Ensure new signature columns exist on existing MySQL tables and widen text/photo columns to prevent ER_DATA_TOO_LONG rejections
          await Promise.allSettled([
            conn.query("ALTER TABLE invoice_settings ADD COLUMN signature_enabled TINYINT(1) NOT NULL DEFAULT 1").catch(() => {}),
            conn.query("ALTER TABLE invoice_settings ADD COLUMN signature_name VARCHAR(150) DEFAULT 'Sarah Nadeem'").catch(() => {}),
            conn.query("ALTER TABLE invoice_settings ADD COLUMN signature_designation VARCHAR(150) DEFAULT 'Managing Director'").catch(() => {}),
            conn.query("ALTER TABLE invoice_settings ADD COLUMN signature_image_url LONGTEXT DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE invoice_settings ADD COLUMN signature_style VARCHAR(20) DEFAULT 'script'").catch(() => {}),
            conn.query("ALTER TABLE hotel_bookings ADD COLUMN price_details VARCHAR(500) DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE hotel_bookings MODIFY COLUMN price_details VARCHAR(500) DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE hotel_bookings ADD COLUMN stay_segments LONGTEXT DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE hotel_bookings ADD COLUMN additional_client_ids LONGTEXT DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE visa_types ADD COLUMN display_order INT NOT NULL DEFAULT 0").catch(() => {}),
            conn.query("ALTER TABLE clients MODIFY COLUMN photo_url LONGTEXT DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE clients MODIFY COLUMN google_drive_url TEXT DEFAULT NULL").catch(() => {}),
            conn.query("ALTER TABLE application_status_history MODIFY COLUMN notes TEXT DEFAULT NULL").catch(() => {}),
          ]);

          if (invSetRows && invSetRows[0] && Number(invSetRows[0].cnt) === 0) {
            const initSet = getInitialData().invoice_settings;
            await conn.query(
              `INSERT IGNORE INTO invoice_settings (
                id, company_name, company_tagline, logo_url, phone, whatsapp, email, website,
                address, tax_number, bank_details, payment_notes, terms_and_conditions,
                signature_enabled, signature_name, signature_designation, signature_image_url, signature_style,
                default_currency, invoice_prefix, next_number
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                1,
                initSet.company_name,
                initSet.company_tagline,
                initSet.logo_url,
                initSet.phone,
                initSet.whatsapp,
                initSet.email,
                initSet.website,
                initSet.address,
                initSet.tax_number,
                initSet.bank_details,
                initSet.payment_notes,
                initSet.terms_and_conditions,
                initSet.signature_enabled ?? 1,
                initSet.signature_name || 'Sarah Nadeem',
                initSet.signature_designation || 'Managing Director',
                initSet.signature_image_url || null,
                initSet.signature_style || 'script',
                initSet.default_currency,
                initSet.invoice_prefix,
                initSet.next_number,
              ]
            );
          }

          const alreadySeeded = Array.isArray(seededRows) && seededRows.length > 0;
          if (catCountRows && catCountRows[0] && Number(catCountRows[0].cnt) === 0 && !alreadySeeded) {
            const itemsToSeed =
              store && Array.isArray(store.invoice_catalog_items) && store.invoice_catalog_items.length > 0
                ? store.invoice_catalog_items
                : getInitialData().invoice_catalog_items;
            if (itemsToSeed.length > 0) {
              const values = itemsToSeed.map((it) => [
                it.id,
                it.name,
                it.description,
                Number(it.default_unit_price) || 0,
                it.category || 'Visa Services',
                it.is_active ?? 1,
                it.display_order || 0,
              ]);
              await conn.query(
                `INSERT IGNORE INTO invoice_catalog_items (id, name, description, default_unit_price, category, is_active, display_order) VALUES ?`,
                [values]
              );
            }
            await conn
              .query("INSERT INTO settings (setting_key, setting_value) VALUES ('invoice_catalog_seeded', '1') ON DUPLICATE KEY UPDATE setting_value = '1'")
              .catch(() => {});
          }

          if (!Array.isArray(myrMigRows) || myrMigRows.length === 0) {
            await Promise.allSettled([
              conn.query("UPDATE invoice_settings SET default_currency = 'MYR' WHERE default_currency = 'USD'"),
              conn.query("UPDATE invoices SET currency = 'MYR' WHERE currency = 'USD'"),
              conn.query("INSERT INTO settings (setting_key, setting_value) VALUES ('default_currency_myr_set', '1') ON DUPLICATE KEY UPDATE setting_value = '1'"),
            ]);
          }

          // One-time migration: Replace old hotels with the 9 Kuala Lumpur hotels & clear old rooms
          const [klMigRows]: any = await conn
            .query("SELECT setting_value FROM settings WHERE setting_key = 'kl_9_hotels_migrated_v1' LIMIT 1")
            .catch(() => [[]]);
          if (!Array.isArray(klMigRows) || klMigRows.length === 0) {
            const klHotels = getInitialData().hotels;
            await conn.query('SET FOREIGN_KEY_CHECKS = 0').catch(() => {});
            await conn.query('DELETE FROM hotel_rooms').catch(() => {});
            await conn.query('DELETE FROM hotels').catch(() => {});
            const hotelValues = klHotels.map((h) => [
              h.id,
              h.name,
              h.city,
              h.address,
              h.star_rating || 3,
              h.phone || null,
              h.email || null,
              h.notes || null,
              1,
            ]);
            await conn.query(
              `INSERT INTO hotels (id, name, city, address, star_rating, phone, email, notes, is_active) VALUES ?`,
              [hotelValues]
            );
            await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
            await conn
              .query("INSERT INTO settings (setting_key, setting_value) VALUES ('kl_9_hotels_migrated_v1', '1') ON DUPLICATE KEY UPDATE setting_value = '1'")
              .catch(() => {});
            store.hotels = klHotels;
            store.hotel_rooms = [];
            store.nextIds.hotels = 10;
            store.nextIds.hotel_rooms = 1;
            saveStore(store, true);
          }
          // Seed starter client_email_templates once if table is empty
          const [[tplCountRows], [tplSeededRows]]: any = await Promise.all([
            conn.query('SELECT COUNT(*) as cnt FROM client_email_templates').catch(() => [[{ cnt: 0 }]]),
            conn.query("SELECT setting_value FROM settings WHERE setting_key = 'email_templates_seeded_v1' LIMIT 1").catch(() => [[]]),
          ]);
          const tplCnt = Number(tplCountRows?.[0]?.cnt || 0);
          const alreadySeededTpls = Array.isArray(tplSeededRows) && tplSeededRows.length > 0;
          if (tplCnt === 0 && !alreadySeededTpls) {
            const initTemplates = getInitialData().client_email_templates;
            for (const tpl of initTemplates) {
              await conn.query(
                `INSERT IGNORE INTO client_email_templates (id, name, category, subject, body, is_active, display_order, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                [tpl.id, tpl.name, tpl.category, tpl.subject, tpl.body, tpl.is_active, tpl.display_order]
              ).catch(() => {});
            }
            await conn.query(
              "INSERT INTO settings (setting_key, setting_value) VALUES ('email_templates_seeded_v1', '1') ON DUPLICATE KEY UPDATE setting_value = '1'"
            ).catch(() => {});
          }
        } catch (e: any) {
          console.warn('[MySQL] Initial seed check warning:', e.message);
        }

        // Persist one-time migration marker so future restarts skip all DDL/INFORMATION_SCHEMA queries
        await conn
          .query(
            "INSERT INTO settings (setting_key, setting_value) VALUES ('schema_migrations_v7', '1') ON DUPLICATE KEY UPDATE setting_value = '1'"
          )
          .catch(() => {});
        schemaInitialized = true;
  } catch (err: any) {
    console.warn('[Database] Background schema check warning:', err?.message || err);
  } finally {
    if (conn) {
      try {
        conn.release();
      } catch {}
    }
  }
}

// Initialize MySQL pool if host and user are configured
if (DB_HOST && DB_USER) {
  try {
    const configuredLimit = parseInt(process.env.DB_CONNECTION_LIMIT || '8', 10);
    const safeConnectionLimit = Number.isFinite(configuredLimit) && configuredLimit >= 2 ? Math.min(configuredLimit, 20) : 8;

    pool = mysql.createPool({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
      waitForConnections: true,
      connectionLimit: safeConnectionLimit,
      maxIdle: Math.min(6, safeConnectionLimit),
      idleTimeout: 60000,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      dateStrings: true,
      connectTimeout: 8000,
      ssl: DB_SSL ? { rejectUnauthorized: false } : undefined,
    });

    (pool as any).on('connection', (conn: any) => {
      try {
        conn.query("SET time_zone = '+00:00'", () => {});
      } catch {
        // ignore if unsupported
      }
    });

    (pool as any).on('error', (err: any) => {
      console.warn('[MySQL Pool Error]:', err?.message || err);
      if (isTransientMySQLError(err)) {
        isConnectedToMySQL = false;
        connectionError = err.message;
      }
    });

    // Periodic keep-alive heartbeat ping (every 45s)
    setInterval(async () => {
      if (pool && isConnectedToMySQL) {
        const t0 = Date.now();
        try {
          await pool.query({ sql: '/* keep-alive */ SELECT 1', timeout: 8000 });
          lastPingMs = Date.now() - t0;
        } catch (err: any) {
          console.warn('[MySQL KeepAlive] Ping failed, attempting probe:', err?.message || err);
          isConnectedToMySQL = false;
          void probeMySQLConnection(true);
        }
      } else if (pool && !isConnectedToMySQL) {
        void probeMySQLConnection(false);
      }
    }, 45000).unref();

    // Fast Two-Phase Startup:
    // Phase 1 loads only core workspace tables in parallel (~300-600ms) with ZERO DDL/ALTER overhead,
    // immediately unblocking login/bootstrap with live MySQL data.
    // Phase 2 loads secondary tables + one-time schema check in the background.
    initialSyncPromise = (async () => {
      try {
        await syncCoreFromMySQL();
      } catch (err: any) {
        console.warn('[Database] Initial MySQL core sync warning:', err?.message || err);
      } finally {
        hasCompletedInitialSync = true;
      }

      if (isConnectedToMySQL) {
        secondarySyncPromise = (async () => {
          try {
            await syncSecondaryFromMySQL();
            await ensureMySQLSchemaOnce();
          } catch (err: any) {
            console.warn('[Database] Background secondary MySQL sync warning:', err?.message || err);
          } finally {
            hasCompletedSecondarySync = true;
          }
        })();
      } else {
        hasCompletedSecondarySync = true;
      }
    })();
  } catch (err: any) {
    isConnectedToMySQL = false;
    hasCompletedInitialSync = true;
    hasCompletedSecondarySync = true;
    connectionError = err.message;
    console.warn(`[Database] Failed to create MySQL pool (${err.message}). Using local store fallback.`);
  }
} else {
  hasCompletedInitialSync = true;
  hasCompletedSecondarySync = true;
  console.log(`[Database] DB_HOST or DB_USER not provided in env. Active local database ready (MySQL schema available for phpMyAdmin).`);
}

// --------------------------------------------------------------------------
// Local Relational In-Memory / File Persistent Store
// --------------------------------------------------------------------------
interface User {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: 'super_admin' | 'admin' | 'staff';
  is_active: number;
  last_login_at?: string | null;
  created_at: string;
}

interface TrustedDeviceRecord {
  id: number;
  user_id: number;
  device_token_hash: string;
  device_name: string;
  ip_address?: string | null;
  user_agent?: string | null;
  last_used_at: string;
  expires_at: string;
  created_at: string;
}

interface Client {
  id: number;
  client_id: string;
  full_name: string;
  passport_number: string;
  country: string;
  phone?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  date_of_birth?: string | null;
  address?: string | null;
  occupation?: string | null;
  notes?: string | null;
  google_drive_url?: string | null;
  photo_url?: string | null;
  created_at: string;
  updated_at: string;
}

interface Country {
  id: number;
  name: string;
  code?: string | null;
  is_active: number;
  display_order: number;
  created_at: string;
}

interface CustomField {
  id: number;
  field_name: string;
  field_label: string;
  field_type: 'text' | 'long_text' | 'number' | 'date' | 'dropdown' | 'checkbox';
  field_options?: string | null;
  is_required: number;
  is_active: number;
  display_order: number;
  created_at: string;
}

interface CustomFieldValue {
  id: number;
  client_id: number;
  field_id: number;
  field_value: string;
  created_at: string;
}

interface VisaType {
  id: number;
  name: string;
  description?: string | null;
  is_active: number;
  display_order?: number;
  created_at: string;
}

interface VisaRequirementTag {
  id: number;
  tag_label: string;
  description?: string | null;
  countries: string[];
  visa_type_ids: number[];
  visa_keywords?: string[];
  color_theme: 'amber' | 'rose' | 'sky' | 'violet' | 'emerald';
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface VisaApplication {
  id: number;
  application_id: string;
  client_id: number;
  visa_type_id: number;
  status: string;
  delivery_date?: string | null;
  notes?: string | null;
  assigned_user_id?: number | null;
  created_at: string;
  updated_at: string;
}

interface ApplicationStatusHistory {
  id: number;
  application_id: number;
  old_status?: string | null;
  new_status: string;
  delivery_date?: string | null;
  changed_by_user_id?: number | null;
  notes?: string | null;
  created_at: string;
}

interface Task {
  id: number;
  title: string;
  description?: string | null;
  client_id?: number | null;
  application_id?: number | null;
  assigned_user_id?: number | null;
  due_date: string;
  priority: 'Low' | 'Normal' | 'High' | 'Urgent';
  status: 'Pending' | 'Completed';
  is_delivery_task: number;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
}

interface Comment {
  id: number;
  client_id: number;
  application_id?: number | null;
  user_id: number;
  message: string;
  created_at: string;
}

interface ActivityLog {
  id: number;
  user_id?: number | null;
  action: string;
  entity_type: string;
  entity_id?: number | null;
  details?: string | null;
  created_at: string;
}

interface Hotel {
  id: number;
  name: string;
  city?: string | null;
  address?: string | null;
  star_rating?: number;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface HotelRoom {
  id: number;
  hotel_id: number;
  name: string;
  price_per_night?: number | null;
  currency?: string;
  capacity?: number;
  description?: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface HotelStaySegment {
  id: string;
  hotel_id: number;
  hotel_name?: string;
  hotel_city?: string | null;
  room_type_id?: number | null;
  room_type_name?: string | null;
  check_in_date: string;
  check_out_date: string;
  price?: string | null;
  note?: string | null;
}

interface HotelBooking {
  id: number;
  booking_reference: string;
  client_id: number;
  additional_client_ids?: number[] | string | null;
  hotel_id: number;
  room_type_id?: number | null;
  room_type_name?: string | null;
  check_in_date: string;
  check_out_date: string;
  guest_count: number;
  room_count: number;
  status: 'Confirmed' | 'Checked In' | 'Checked Out' | 'Cancelled';
  comment?: string | null;
  special_requests?: string | null;
  total_price?: number | null;
  price_details?: string | null;
  stay_segments?: HotelStaySegment[] | string | null;
  currency?: string;
  checkout_task_id?: number | null;
  created_by_user_id?: number | null;
  created_at: string;
  updated_at: string;
}

interface FollowUp {
  id: number;
  client_id: number;
  title: string;
  reason: string;
  channel: 'WhatsApp' | 'Phone Call' | 'WeChat' | 'Email' | 'SMS';
  cadence: '1 Month' | '2 Months' | '3 Months' | '6 Months' | 'One-time';
  due_date: string;
  notes?: string | null;
  message_template?: string | null;
  status: 'Pending' | 'Completed' | 'Cancelled';
  priority: 'Low' | 'Normal' | 'High' | 'Urgent';
  task_id?: number | null;
  assigned_user_id?: number | null;
  completed_at?: string | null;
  completed_notes?: string | null;
  created_by_user_id?: number | null;
  created_at: string;
  updated_at: string;
}

interface Setting {
  id: number;
  setting_key: string;
  setting_value: string;
  updated_at: string;
}

interface InvoiceCatalogItem {
  id: number;
  name: string;
  description?: string | null;
  default_unit_price: number;
  category?: string | null;
  is_active: number;
  display_order: number;
  created_at: string;
  updated_at: string;
}

interface InvoiceItem {
  id: number;
  invoice_id: number;
  catalog_item_id?: number | null;
  description: string;
  quantity: number;
  unit_price: number;
  total: number;
}

interface Invoice {
  id: number;
  invoice_number: string;
  client_id: number;
  issue_date: string;
  due_date?: string | null;
  status: 'Pending' | 'Paid' | 'Partial' | 'Cancelled';
  payment_method?: 'Cash' | 'Bank Transfer' | 'Credit Card' | 'WeChat Pay' | 'Alipay' | 'Other' | null;
  currency: string;
  subtotal: number;
  discount: number;
  tax_rate: number;
  tax_amount: number;
  total_amount: number;
  paid_amount: number;
  balance_due: number;
  notes?: string | null;
  created_by_user_id?: number | null;
  created_at: string;
  updated_at: string;
}

interface InvoiceSettings {
  id?: number;
  company_name: string;
  company_tagline?: string;
  logo_url?: string;
  phone?: string;
  whatsapp?: string;
  email?: string;
  website?: string;
  address?: string;
  tax_number?: string;
  bank_details?: string;
  payment_notes?: string;
  terms_and_conditions?: string;
  signature_enabled?: number;
  signature_name?: string;
  signature_designation?: string;
  signature_image_url?: string | null;
  signature_style?: 'script' | 'image' | 'line_only';
  default_currency: string;
  invoice_prefix: string;
  next_number: number;
  updated_at?: string;
}

interface ClientEmailTemplate {
  id: number;
  name: string;
  category: string;
  subject: string;
  body: string;
  is_active: number;
  display_order: number;
  created_at: string;
  updated_at: string;
}

interface StoreData {
  users: User[];
  trusted_devices: TrustedDeviceRecord[];
  countries: Country[];
  clients: Client[];
  client_custom_fields: CustomField[];
  client_custom_field_values: CustomFieldValue[];
  client_email_templates: ClientEmailTemplate[];
  visa_types: VisaType[];
  visa_requirement_tags: VisaRequirementTag[];
  visa_applications: VisaApplication[];
  application_status_history: ApplicationStatusHistory[];
  tasks: Task[];
  comments: Comment[];
  activity_logs: ActivityLog[];
  hotels: Hotel[];
  hotel_rooms: HotelRoom[];
  hotel_bookings: HotelBooking[];
  follow_ups: FollowUp[];
  settings: Setting[];
  invoice_settings: InvoiceSettings;
  invoice_catalog_items: InvoiceCatalogItem[];
  invoices: Invoice[];
  invoice_items: InvoiceItem[];
  nextIds: { [table: string]: number };
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'db-store.json');

function getInitialData(): StoreData {
  const now = new Date().toISOString();
  const today = now.split('T')[0];
  const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
  const inTwoDays = new Date(Date.now() + 86400000 * 2).toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];

  return {
    users: [
      {
        id: 1,
        name: 'Sarah Nadeem (Managing Director)',
        email: 'admin@sn-travelsagency.com',
        password_hash: hashPassword('admin123456'),
        role: 'super_admin',
        is_active: 1,
        created_at: now,
      },
      {
        id: 2,
        name: 'Farhan Qureshi (Senior Visa Officer)',
        email: 'staff@sn-travelsagency.com',
        password_hash: hashPassword('staff123456'),
        role: 'staff',
        is_active: 1,
        created_at: now,
      },
      {
        id: 3,
        name: 'Lin Chen (China Desk Specialist)',
        email: 'lin.chen@sn-travelsagency.com',
        password_hash: hashPassword('staff123456'),
        role: 'staff',
        is_active: 1,
        created_at: now,
      },
    ],
    countries: [
      { id: 1, name: 'United Arab Emirates', code: 'AE', is_active: 1, display_order: 1, created_at: now },
      { id: 2, name: 'Pakistan', code: 'PK', is_active: 1, display_order: 2, created_at: now },
      { id: 3, name: 'India', code: 'IN', is_active: 1, display_order: 3, created_at: now },
      { id: 4, name: 'Russia', code: 'RU', is_active: 1, display_order: 4, created_at: now },
      { id: 5, name: 'United Kingdom', code: 'GB', is_active: 1, display_order: 5, created_at: now },
      { id: 6, name: 'Malaysia', code: 'MY', is_active: 1, display_order: 6, created_at: now },
      { id: 7, name: 'Saudi Arabia', code: 'SA', is_active: 1, display_order: 7, created_at: now },
      { id: 8, name: 'China', code: 'CN', is_active: 1, display_order: 8, created_at: now },
      { id: 9, name: 'Oman', code: 'OM', is_active: 1, display_order: 9, created_at: now },
      { id: 10, name: 'Qatar', code: 'QA', is_active: 1, display_order: 10, created_at: now },
      { id: 11, name: 'Turkey', code: 'TR', is_active: 1, display_order: 11, created_at: now },
      { id: 12, name: 'Egypt', code: 'EG', is_active: 1, display_order: 12, created_at: now },
      { id: 13, name: 'Canada', code: 'CA', is_active: 1, display_order: 13, created_at: now },
      { id: 14, name: 'United States', code: 'US', is_active: 1, display_order: 14, created_at: now },
      { id: 15, name: 'Germany', code: 'DE', is_active: 1, display_order: 15, created_at: now },
      { id: 16, name: 'Bangladesh', code: 'BD', is_active: 1, display_order: 16, created_at: now },
      { id: 17, name: 'Australia', code: 'AU', is_active: 1, display_order: 17, created_at: now },
      { id: 18, name: 'Singapore', code: 'SG', is_active: 1, display_order: 18, created_at: now },
      { id: 19, name: 'Iran', code: 'IR', is_active: 1, display_order: 19, created_at: now },
      { id: 20, name: 'Philippines', code: 'PH', is_active: 1, display_order: 20, created_at: now },
      { id: 21, name: 'Yemen', code: 'YE', is_active: 1, display_order: 21, created_at: now },
    ],
    visa_types: [
      { id: 1, name: 'L - Tourist Visa', description: 'For leisure travel, sightseeing, and personal visits to China', is_active: 1, display_order: 1, created_at: now },
      { id: 2, name: 'M - Commercial Trade / Business Visa', description: 'For commercial and trade activities, business meetings, and supplier visits', is_active: 1, display_order: 2, created_at: now },
      { id: 3, name: 'X1/X2 - Student Visa', description: 'Study at accredited Chinese universities (JW202/JW201 form)', is_active: 1, display_order: 3, created_at: now },
      { id: 4, name: 'Z - Work Visa', description: 'Work permit holder employment and commercial engagement in China', is_active: 1, display_order: 4, created_at: now },
      { id: 5, name: 'Q1/Q2 - Family Reunion Visa', description: 'For family members of Chinese citizens or permanent residents', is_active: 1, display_order: 5, created_at: now },
      { id: 6, name: 'S1/S2 - Private & Family Visit Visa', description: 'For relatives of foreigners working or studying in China, or private affairs', is_active: 1, display_order: 6, created_at: now },
      { id: 7, name: 'F - Non-commercial Exchange Visa', description: 'Academic conferences, lectures, and cultural exchanges', is_active: 1, display_order: 7, created_at: now },
      { id: 8, name: 'Other Special Category', description: 'Diplomatic, transit, crew, or specialized permits', is_active: 1, display_order: 8, created_at: now },
    ],
    visa_requirement_tags: [
      {
        id: 1,
        tag_label: 'Flight Ticket Required',
        description: 'Extra file required: Confirmed flight ticket for Yemen nationals applying for S1 or S2 visa.',
        countries: ['Yemen'],
        visa_type_ids: [],
        visa_keywords: ['S1', 'S2'],
        color_theme: 'amber',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
    ],
    client_custom_fields: [
      { id: 1, field_name: 'employer', field_label: 'Employer / Company Name', field_type: 'text', field_options: null, is_required: 0, is_active: 1, display_order: 1, created_at: now },
      { id: 2, field_name: 'visa_history', field_label: 'Previous China Visa History', field_type: 'dropdown', field_options: 'Never Visited, 1-2 Times, Frequent Traveler (3+ Times), Has Expired Visa in Old Passport', is_required: 0, is_active: 1, display_order: 2, created_at: now },
      { id: 3, field_name: 'travel_history', field_label: 'Past 3 Years Travel History', field_type: 'long_text', field_options: null, is_required: 0, is_active: 1, display_order: 3, created_at: now },
      { id: 4, field_name: 'marital_status', field_label: 'Marital Status', field_type: 'dropdown', field_options: 'Single, Married, Divorced, Widowed', is_required: 0, is_active: 1, display_order: 4, created_at: now },
      { id: 5, field_name: 'chinese_contact', field_label: 'Chinese Inviting Entity / Contact', field_type: 'text', field_options: null, is_required: 0, is_active: 1, display_order: 5, created_at: now },
      { id: 6, field_name: 'invitation_source', field_label: 'Invitation Letter Source (PU / Official)', field_type: 'dropdown', field_options: 'Official Government PU Letter, Corporate Partner Invitation, University Admission Notice (JW202), Family Invitation, None Required', is_required: 0, is_active: 1, display_order: 6, created_at: now },
    ],
    clients: [],
    client_custom_field_values: [],
    visa_applications: [],
    application_status_history: [],
    tasks: [],
    comments: [],
    activity_logs: [],
    hotels: [
      {
        id: 1,
        name: 'Axon BukitBintang with pavilion by AQSA',
        city: 'Kuala Lumpur',
        address: 'Axon residence, 5 jalan walter granier, Bukit Bintang, Kuala Lumpur, Malaysia',
        star_rating: 3,
        phone: null,
        email: null,
        notes: 'Opened in 2026 · Rating 8.3 Very good ("Great location", "Clean and tidy"). Starting from RM 101/night. Highlights: Indoor rooftop pool, Free gym, Ideal location, Garden, Free Sauna, Private parking. 280m to Bukit Bintang Metro Station, 800m to Pavilion Kuala Lumpur, 1.8 km to Petronas Twin Towers.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 2,
        name: 'Empire Bukit Bintang',
        city: 'Kuala Lumpur',
        address: 'Bukit Bintang, Kuala Lumpur, Malaysia (190m · Near Petronas Twin Towers)',
        star_rating: 3,
        phone: null,
        email: null,
        notes: 'Rating 9.1 Great (39 reviews) · Starting from RM 94/night (Total RM 203 for 2 nights incl. taxes & fees). 190m straight-line distance · Near Petronas Twin Towers. Free Cancellation & Excellent service.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 3,
        name: 'Star Mews Hotel Changkat Bukit Bintang',
        city: 'Kuala Lumpur',
        address: 'Changkat Bukit Bintang, Kuala Lumpur, Malaysia (240m · Near Petronas Twin Towers)',
        star_rating: 3,
        phone: null,
        email: null,
        notes: 'Rating 8.1 Very good (55 reviews) · Starting from RM 109/night (Total RM 235 for 2 nights incl. taxes & fees). 240m straight-line distance · Near Petronas Twin Towers. Features on-site Bar.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 4,
        name: 'Swing & Pillows @ ICC Pudu Kuala Lumpur',
        city: 'Kuala Lumpur',
        address: 'ICC Pudu, Kuala Lumpur, Malaysia (740m · Near Bukit Bintang Metro Station)',
        star_rating: 2,
        phone: null,
        email: null,
        notes: 'Rating 8.7 Very good (289 reviews) · Starting from RM 68/night (Total RM 148 for 2 nights incl. taxes & fees). 740m straight-line distance · Near Bukit Bintang Metro Station. Excellent service.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 5,
        name: 'Kingston Hotel 4 @ Hulo Bukit Bintang',
        city: 'Kuala Lumpur',
        address: 'Hulo Bukit Bintang, Kuala Lumpur, Malaysia (810m · Near Zepp Kuala Lumpur)',
        star_rating: 3,
        phone: null,
        email: null,
        notes: 'Rating 8.4 Very good (440 reviews) · Starting from RM 70/night (Total RM 151 for 2 nights incl. taxes & fees). 810m straight-line distance · Near Zepp Kuala Lumpur. Ideal location.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 6,
        name: 'Prescott Hotel Bukit Bintang',
        city: 'Kuala Lumpur',
        address: 'Bukit Bintang, Kuala Lumpur, Malaysia (610m · Near Bukit Bintang Metro Station)',
        star_rating: 3,
        phone: null,
        email: null,
        notes: 'Rating 8.3 Very good (1,429 reviews) · Starting from RM 78/night (Total RM 176 for 2 nights incl. taxes & fees). 610m straight-line distance · Near Bukit Bintang Metro Station. Features on-site Cafe.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 7,
        name: 'Dynasty Hotel by ibilik @ Kuala Lumpur',
        city: 'Kuala Lumpur',
        address: 'Titiwangsa, Kuala Lumpur, Malaysia (3.6 km · Near Titiwangsa)',
        star_rating: 4,
        phone: null,
        email: null,
        notes: 'Rating 8.3 Very good (34 reviews) · Starting from RM 137/night (Total RM 296 for 2 nights incl. taxes & fees). 3.6 km straight-line distance · Near Titiwangsa. Ideal location.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 8,
        name: 'SS Grey Hotel',
        city: 'Kuala Lumpur',
        address: 'Bukit Bintang, Kuala Lumpur, Malaysia (<100m · Near Petronas Twin Towers)',
        star_rating: 3,
        phone: null,
        email: null,
        notes: 'Rating 8.5 Very good (278 reviews) · Starting from RM 93/night (Total RM 201 for 2 nights incl. taxes & fees). <100m straight-line distance · Near Petronas Twin Towers. Ideal location.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 9,
        name: 'Swing & Pillows @ Imbi Bukit Bintang',
        city: 'Kuala Lumpur',
        address: 'Imbi, Bukit Bintang, Kuala Lumpur, Malaysia (650m · Near Petronas Twin Towers)',
        star_rating: 2,
        phone: null,
        email: null,
        notes: 'Rating 8.7 Very good (195 reviews) · Starting from RM 69/night (Total RM 149 for 2 nights incl. taxes & fees). 650m straight-line distance · Near Petronas Twin Towers. Excellent service.',
        is_active: 1,
        created_at: now,
        updated_at: now,
      },
    ],
    hotel_rooms: [],
    hotel_bookings: [],
    follow_ups: [],
    settings: [
      { id: 1, setting_key: 'agency_name', setting_value: 'SN Travels Agency', updated_at: now },
      { id: 2, setting_key: 'secret_login_enabled', setting_value: '1', updated_at: now },
      { id: 3, setting_key: 'secret_login_key', setting_value: 'sn-secure-staff-2026', updated_at: now },
      { id: 4, setting_key: 'kl_9_hotels_migrated_v1', setting_value: '1', updated_at: now },
    ],
    invoice_settings: {
      id: 1,
      company_name: 'SN Travels Agency',
      company_tagline: 'China Visa & Travel Processing Specialists',
      logo_url: 'https://lh3.googleusercontent.com/d/1wJCY1RJCq0hASsYGGRnScbXDOW9YdPsM',
      phone: '+971 4 399 2200',
      whatsapp: '+971 50 123 4567',
      email: 'visa@sn-travelsagency.com',
      website: 'sn-travelsagency.com',
      address: 'Office 402, Al Hudaiba Awards Building, 2nd December St, Dubai, UAE',
      tax_number: 'TRN-100482910400003',
      bank_details: 'Bank: Emirates NBD\nAccount Title: SN Travels Agency LLC\nIBAN: AE24 0260 0000 0000 1234 56\nSWIFT: ENBDDBAXXX',
      payment_notes: 'Please reference your Invoice number when transferring funds. Payment due upon presentation.',
      terms_and_conditions: '1. Embassy visa processing and biometric slots are subject to consular verification.\n2. Invoices must be cleared before document submission or passport delivery.\n3. Official receipt issued upon payment confirmation.',
      signature_enabled: 1,
      signature_name: 'Sarah Nadeem',
      signature_designation: 'Managing Director',
      signature_image_url: null,
      signature_style: 'script',
      default_currency: 'MYR',
      invoice_prefix: 'INV-2026-',
      next_number: 1004,
      updated_at: now,
    },
    invoice_catalog_items: [
      { id: 1, name: 'China Commercial Trade Visa (M) - 1 Year Multi-Entry', description: 'Includes documentation audit, PU invitation review, appointment scheduling, and consular VIP submission', default_unit_price: 350, category: 'Visa Services', is_active: 1, display_order: 1, created_at: now, updated_at: now },
      { id: 2, name: 'China Tourist Visa (L) Standard Processing', description: 'Tourist visa filing, itinerary validation, travel hotel verification, and consular courier dispatch', default_unit_price: 180, category: 'Visa Services', is_active: 1, display_order: 2, created_at: now, updated_at: now },
      { id: 3, name: 'Official Embassy Consular Visa Fee', description: 'Official government visa stamping charges (Non-refundable consular fee)', default_unit_price: 140, category: 'Government Fees', is_active: 1, display_order: 3, created_at: now, updated_at: now },
      { id: 4, name: 'Express Consular Priority VIP Handling', description: 'Next-day fast-track processing and priority consular submission lane', default_unit_price: 85, category: 'Express Services', is_active: 1, display_order: 4, created_at: now, updated_at: now },
      { id: 5, name: 'China Student Visa (X1/X2) Package', description: 'Full review of JW202/DQ form, university admission notice verification, and medical record check', default_unit_price: 220, category: 'Visa Services', is_active: 1, display_order: 5, created_at: now, updated_at: now },
      { id: 6, name: 'Hotel Reservation & Voucher Booking', description: 'Official confirmed hotel voucher for embassy submission and travel itinerary proof', default_unit_price: 60, category: 'Travel & Accommodation', is_active: 1, display_order: 6, created_at: now, updated_at: now },
      { id: 7, name: 'Document Legalization & Chinese Translation', description: 'Certified translation into Simplified Chinese by accredited legal translator', default_unit_price: 45, category: 'Document Services', is_active: 1, display_order: 7, created_at: now, updated_at: now },
      { id: 8, name: 'Secure Passport Return Courier Delivery', description: 'Insured premium diplomatic courier return delivery to client doorstep', default_unit_price: 25, category: 'Logistics', is_active: 1, display_order: 8, created_at: now, updated_at: now },
    ],
    client_email_templates: [
      {
        id: 1,
        name: 'Visa Application & Document Confirmation',
        category: 'Documents',
        subject: 'China Visa Application Update — {{client_name}} ({{passport_number}})',
        body: `Dear {{client_name}},\n\nThank you for choosing {{company_name}} for your China visa application.\n\nWe are pleased to confirm your profile details on file:\n• Client ID: {{client_id}}\n• Full Name: {{client_name}}\n• Passport Number: {{passport_number}}\n• Nationality: {{country}}\n• Visa Category: {{visa_type}}\n• Current Status: {{visa_status}}\n\nPlease reply to this email or contact us on WhatsApp if any detail needs correction or if you have additional documents to share.\n\nBest regards,\n{{company_name}}`,
        is_active: 1,
        display_order: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: 2,
        name: 'Passport & Visa Ready for Collection',
        category: 'Collection',
        subject: 'Ready for Collection: {{client_name}} — Passport {{passport_number}}',
        body: `Dear {{client_name}},\n\nGood news! Your China visa application ({{application_id}}) for Passport No. {{passport_number}} is ready for collection.\n\n• Visa Category: {{visa_type}}\n• Collection / Delivery Date: {{delivery_date}}\n\nKindly bring your original receipt when collecting your passport, or let us know your preferred courier delivery address.\n\nWarm regards,\n{{company_name}}`,
        is_active: 1,
        display_order: 2,
        created_at: now,
        updated_at: now,
      },
    ],
    invoices: [],
    invoice_items: [],
    trusted_devices: [],
    nextIds: {
      users: 4,
      trusted_devices: 1,
      countries: 22,
      clients: 1,
      client_custom_fields: 7,
      client_custom_field_values: 1,
      client_email_templates: 3,
      visa_types: 9,
      visa_requirement_tags: 2,
      visa_applications: 1,
      application_status_history: 1,
      tasks: 1,
      comments: 1,
      activity_logs: 1,
      hotels: 10,
      hotel_rooms: 1,
      hotel_bookings: 1,
      follow_ups: 1,
      settings: 5,
      invoice_catalog_items: 9,
      invoices: 1,
      invoice_items: 1,
    },
  };
}

let store: StoreData;

function loadStore(): StoreData {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      let needsSave = false;
      if (!parsed.countries || parsed.countries.length === 0) {
        parsed.countries = getInitialData().countries;
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.countries = 21;
        needsSave = true;
      }
      if (!parsed.hotels || parsed.hotels.length === 0) {
        const init = getInitialData();
        parsed.hotels = init.hotels;
        parsed.hotel_rooms = init.hotel_rooms;
        parsed.hotel_bookings = init.hotel_bookings;
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.hotels = init.nextIds.hotels;
        parsed.nextIds.hotel_rooms = init.nextIds.hotel_rooms;
        parsed.nextIds.hotel_bookings = init.nextIds.hotel_bookings;
        needsSave = true;
      }
      if (!parsed.follow_ups) {
        parsed.follow_ups = [];
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.follow_ups = 1;
        needsSave = true;
      }
      if (!parsed.settings || parsed.settings.length === 0) {
        const init = getInitialData();
        parsed.settings = init.settings;
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.settings = init.nextIds.settings;
        needsSave = true;
      }
      if (!parsed.invoice_settings) {
        parsed.invoice_settings = getInitialData().invoice_settings;
        needsSave = true;
      } else {
        if (
          !parsed.invoice_settings.logo_url ||
          parsed.invoice_settings.logo_url.includes('photo-1569154941061')
        ) {
          parsed.invoice_settings.logo_url = 'https://lh3.googleusercontent.com/d/1wJCY1RJCq0hASsYGGRnScbXDOW9YdPsM';
          needsSave = true;
        }
        if (parsed.invoice_settings.signature_enabled === undefined) {
          parsed.invoice_settings.signature_enabled = 1;
          parsed.invoice_settings.signature_name = parsed.invoice_settings.signature_name || 'Sarah Nadeem';
          parsed.invoice_settings.signature_designation = parsed.invoice_settings.signature_designation || 'Managing Director';
          parsed.invoice_settings.signature_style = parsed.invoice_settings.signature_style || 'script';
          needsSave = true;
        }
      }
      if (!parsed.invoice_catalog_items || parsed.invoice_catalog_items.length === 0) {
        parsed.invoice_catalog_items = getInitialData().invoice_catalog_items;
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.invoice_catalog_items = 9;
        needsSave = true;
      }
      if (!parsed.invoices) {
        parsed.invoices = getInitialData().invoices;
        parsed.invoice_items = getInitialData().invoice_items;
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.invoices = 4;
        parsed.nextIds.invoice_items = 8;
        needsSave = true;
      }
      const hasMyrMigration = (parsed.settings || []).some((s: any) => s.setting_key === 'default_currency_myr_set');
      if (!hasMyrMigration) {
        if (parsed.invoice_settings && parsed.invoice_settings.default_currency === 'USD') {
          parsed.invoice_settings.default_currency = 'MYR';
        }
        if (Array.isArray(parsed.invoices)) {
          parsed.invoices.forEach((inv: any) => {
            if (inv.currency === 'USD') inv.currency = 'MYR';
          });
        }
        parsed.settings = parsed.settings || [];
        parsed.nextIds = parsed.nextIds || {};
        parsed.settings.push({
          id: (parsed.nextIds.settings = (parsed.nextIds.settings || 10) + 1),
          setting_key: 'default_currency_myr_set',
          setting_value: '1',
          updated_at: new Date().toISOString(),
        });
        needsSave = true;
      }
      const hasKlHotelsMigration = (parsed.settings || []).some((s: any) => s.setting_key === 'kl_9_hotels_migrated_v1');
      if (!hasKlHotelsMigration) {
        const init = getInitialData();
        parsed.hotels = init.hotels;
        parsed.hotel_rooms = [];
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.hotels = 10;
        parsed.nextIds.hotel_rooms = 1;
        parsed.settings = parsed.settings || [];
        parsed.settings.push({
          id: (parsed.nextIds.settings = (parsed.nextIds.settings || 10) + 1),
          setting_key: 'kl_9_hotels_migrated_v1',
          setting_value: '1',
          updated_at: new Date().toISOString(),
        });
        needsSave = true;
      }
      if (!Array.isArray(parsed.client_email_templates)) {
        parsed.client_email_templates = getInitialData().client_email_templates;
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.client_email_templates =
          Math.max(...parsed.client_email_templates.map((t: any) => Number(t.id) || 0), 0) + 1;
        needsSave = true;
      }
      if (!Array.isArray(parsed.trusted_devices)) {
        parsed.trusted_devices = [];
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.trusted_devices = 1;
        needsSave = true;
      }
      if (!Array.isArray(parsed.visa_requirement_tags)) {
        const settingRow = (parsed.settings || []).find((s: any) => s.setting_key === 'visa_requirement_tags_json');
        if (settingRow && settingRow.setting_value) {
          try {
            const decoded = JSON.parse(settingRow.setting_value);
            if (Array.isArray(decoded)) {
              parsed.visa_requirement_tags = decoded;
            }
          } catch {}
        }
        if (!Array.isArray(parsed.visa_requirement_tags)) {
          parsed.visa_requirement_tags = getInitialData().visa_requirement_tags;
        }
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.visa_requirement_tags =
          Math.max(...parsed.visa_requirement_tags.map((r: any) => Number(r.id) || 0), 0) + 1;
        needsSave = true;
      }
      // Ensure Yemen is present in countries list and S1/S2 visa category is present if not yet seeded
      if (Array.isArray(parsed.countries) && !parsed.countries.some((c: any) => String(c.name || '').toLowerCase() === 'yemen')) {
        const nextCountryId = Math.max(...parsed.countries.map((c: any) => Number(c.id) || 0), 0) + 1;
        parsed.countries.push({
          id: nextCountryId,
          name: 'Yemen',
          code: 'YE',
          is_active: 1,
          display_order: parsed.countries.length + 1,
          created_at: new Date().toISOString(),
        });
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.countries = nextCountryId + 1;
        needsSave = true;
      }
      if (Array.isArray(parsed.visa_types) && !parsed.visa_types.some((v: any) => /\bS1\b|\bS2\b/i.test(String(v.name || '')))) {
        const nextVtId = Math.max(...parsed.visa_types.map((v: any) => Number(v.id) || 0), 0) + 1;
        parsed.visa_types.push({
          id: nextVtId,
          name: 'S1/S2 - Private & Family Visit Visa',
          description: 'For relatives of foreigners working or studying in China, or private affairs',
          is_active: 1,
          display_order: parsed.visa_types.length + 1,
          created_at: new Date().toISOString(),
        });
        parsed.nextIds = parsed.nextIds || {};
        parsed.nextIds.visa_types = nextVtId + 1;
        needsSave = true;
      }
      if (needsSave) {
        saveStore(parsed, true);
      }
      return parsed;
    }
  } catch (err) {
    console.error('[Database] Failed to read store file:', err);
  }
  const initial = getInitialData();
  saveStore(initial);
  return initial;
}

let saveStoreInFlight = false;
let saveStorePendingData: StoreData | null = null;
let dataVersion = 1;
let shutdownHooksRegistered = false;

function writeStoreFileSyncAtomic(dataToSave: StoreData) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = `${DATA_FILE}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(dataToSave), 'utf-8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
    throw err;
  }
}

async function flushStoreToDisk(dataToSave: StoreData) {
  if (saveStoreInFlight) {
    saveStorePendingData = dataToSave;
    return;
  }
  saveStoreInFlight = true;
  let currentData: StoreData | null = dataToSave;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    while (currentData) {
      const payload = JSON.stringify(currentData);
      currentData = null;
      const tmpFile = `${DATA_FILE}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      try {
        await fs.promises.writeFile(tmpFile, payload, 'utf-8');
        await fs.promises.rename(tmpFile, DATA_FILE);
      } catch (writeErr) {
        await fs.promises.unlink(tmpFile).catch(() => {});
        throw writeErr;
      }
      if (saveStorePendingData) {
        currentData = saveStorePendingData;
        saveStorePendingData = null;
      }
    }
  } catch (err) {
    console.error('[Database] Failed to atomic-write store file:', err);
  } finally {
    saveStoreInFlight = false;
    if (saveStorePendingData) {
      const next = saveStorePendingData;
      saveStorePendingData = null;
      void flushStoreToDisk(next);
    }
  }
}

function saveStore(dataToSave: StoreData, immediate = false) {
  dataVersion += 1;
  if (immediate) {
    saveStorePendingData = null;
    try {
      writeStoreFileSyncAtomic(dataToSave);
    } catch (err) {
      console.error('[Database] Failed to write store file:', err);
    }
    return;
  }

  // Flush immediately via serialized atomic queue (coalescing overlapping writes without a 150ms loss window)
  void flushStoreToDisk(dataToSave);
}

if (!shutdownHooksRegistered) {
  shutdownHooksRegistered = true;
  const flushOnShutdown = () => {
    try {
      if (store && (saveStoreInFlight || saveStorePendingData)) {
        writeStoreFileSyncAtomic(store);
      }
    } catch {}
  };
  process.once('SIGTERM', flushOnShutdown);
  process.once('SIGINT', flushOnShutdown);
}

store = loadStore();

function nextEntityId(tableKey: keyof StoreData['nextIds'], rows?: Array<{ id?: number }>): number {
  const maxExisting = Array.isArray(rows)
    ? rows.reduce((m, r) => Math.max(m, Number(r?.id) || 0), 0)
    : 0;
  const currentNext = Number(store.nextIds[tableKey]) || 1;
  const id = Math.max(currentNext, maxExisting + 1);
  store.nextIds[tableKey] = id + 1;
  return id;
}

async function deleteClientFromMySQL(id: number, clientIdString?: string): Promise<boolean> {
  if (!pool || !isConnectedToMySQL) return false;

  try {
    console.log(`[MySQL] Initiating deletion of client ID ${id} (${clientIdString || ''}) from MySQL...`);

    // 1. Get all visa application IDs for this client
    let appIds: number[] = [];
    try {
      const [appRows]: any = await pool.query('SELECT id FROM visa_applications WHERE client_id = ?', [id]);
      if (Array.isArray(appRows) && appRows.length > 0) {
        appIds = appRows.map((r: any) => r.id);
      }
    } catch (e: any) {
      console.warn('[MySQL] Could not query visa_applications:', e.message);
    }

    // 2. Delete dependent rows in proper cascade order
    if (appIds.length > 0) {
      try {
        await pool.query('DELETE FROM application_status_history WHERE application_id IN (?)', [appIds]);
      } catch (e: any) {
        console.warn('[MySQL] Could not delete application_status_history:', e.message);
      }
      try {
        await pool.query('DELETE FROM tasks WHERE application_id IN (?)', [appIds]);
      } catch (e: any) {
        console.warn('[MySQL] Could not delete tasks by application_id:', e.message);
      }
      try {
        await pool.query('DELETE FROM comments WHERE application_id IN (?)', [appIds]);
      } catch (e: any) {
        console.warn('[MySQL] Could not delete comments by application_id:', e.message);
      }
    }

    // 3. Delete tasks and comments directly linked to client
    try {
      await pool.query('DELETE FROM tasks WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete tasks by client_id:', e.message);
    }
    try {
      await pool.query('DELETE FROM comments WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete comments by client_id:', e.message);
    }

    // 4. Delete hotel bookings, follow-ups, and invoices linked to client
    try {
      await pool.query('DELETE FROM hotel_bookings WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete hotel_bookings:', e.message);
    }
    try {
      await pool.query('DELETE FROM follow_ups WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete follow_ups:', e.message);
    }
    try {
      const [invRows]: any = await pool.query('SELECT id FROM invoices WHERE client_id = ?', [id]);
      if (Array.isArray(invRows) && invRows.length > 0) {
        const invIds = invRows.map((r: any) => r.id);
        await pool.query('DELETE FROM invoice_items WHERE invoice_id IN (?)', [invIds]);
      }
      await pool.query('DELETE FROM invoices WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete client invoices:', e.message);
    }

    // 5. Delete visa applications linked to client
    try {
      await pool.query('DELETE FROM visa_applications WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete visa_applications:', e.message);
    }

    // 6. Delete custom field values linked to client
    try {
      await pool.query('DELETE FROM client_custom_field_values WHERE client_id = ?', [id]);
    } catch (e: any) {
      console.warn('[MySQL] Could not delete client_custom_field_values:', e.message);
    }

    // 7. Finally delete the client row from MySQL
    let [res]: any = await pool.query('DELETE FROM clients WHERE id = ?', [id]);
    if ((!res || res.affectedRows === 0) && clientIdString) {
      const [res2]: any = await pool.query('DELETE FROM clients WHERE client_id = ?', [clientIdString]);
      res = res2;
    }

    console.log(`[MySQL] Successfully deleted client ${id} from MySQL database (affectedRows: ${res?.affectedRows})`);
    return true;
  } catch (err: any) {
    console.warn(`[MySQL] Standard delete encountered error (${err.message}). Retrying on dedicated connection with FOREIGN_KEY_CHECKS = 0...`);
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      await conn.query('DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE client_id = ?)', [id]).catch(() => {});
      await conn.query('DELETE FROM invoices WHERE client_id = ?', [id]).catch(() => {});
      await conn.query('DELETE FROM follow_ups WHERE client_id = ?', [id]).catch(() => {});
      await conn.query('DELETE FROM application_status_history WHERE application_id IN (SELECT id FROM visa_applications WHERE client_id = ?)', [id]).catch(() => {});
      await conn.query('DELETE FROM client_custom_field_values WHERE client_id = ?', [id]);
      await conn.query('DELETE FROM visa_applications WHERE client_id = ?', [id]);
      await conn.query('DELETE FROM tasks WHERE client_id = ?', [id]);
      await conn.query('DELETE FROM comments WHERE client_id = ?', [id]);
      await conn.query('DELETE FROM hotel_bookings WHERE client_id = ?', [id]);
      await conn.query('DELETE FROM clients WHERE id = ?', [id]);
      if (clientIdString) {
        await conn.query('DELETE FROM clients WHERE client_id = ?', [clientIdString]);
      }
      await conn.commit();
      console.log(`[MySQL] Successfully deleted client ${id} with dedicated-connection fallback`);
      return true;
    } catch (fbErr: any) {
      await conn.rollback().catch(() => {});
      console.error(`[MySQL] Failed to delete client ${id} from MySQL:`, fbErr.message);
      throw fbErr;
    } finally {
      await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
      conn.release();
    }
  }
}

let lastSyncTime = 0;
let lastLocalMutationTime = 0;
const SYNC_CACHE_TTL_MS = 60000; // 60 seconds TTL for routine background MySQL syncs
let inFlightSyncPromise: Promise<void> | null = null;
const pendingWritePromises = new Set<Promise<any>>();
let writePipelineChain: Promise<any> = Promise.resolve();
let lastUpcomingCleanupVersion = -1;

function computeStoreFingerprint(s: StoreData): string {
  const latest = (arr?: any[]) => {
    if (!Array.isArray(arr) || arr.length === 0) return '0';
    const first = arr[0];
    const last = arr[arr.length - 1];
    return `${arr.length}:${first?.id ?? ''}:${first?.updated_at ?? ''}:${last?.id ?? ''}:${last?.updated_at ?? ''}`;
  };
  return [
    latest(s.users),
    latest(s.clients),
    latest(s.visa_applications),
    latest(s.tasks),
    latest(s.hotels),
    latest(s.hotel_bookings),
    latest(s.follow_ups),
    latest(s.invoices),
    latest(s.invoice_items),
    latest(s.comments),
    latest(s.settings),
  ].join('|');
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++;
      results[idx] = await tasks[idx]();
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function resolveValidUserId(userId?: number | null): number | null {
  if (!userId) return null;
  const numId = Number(userId);
  if (!Number.isFinite(numId) || numId <= 0) return null;
  return store.users.some((u) => Number(u.id) === numId) ? numId : null;
}

async function widenClientTextColumns(activePool: mysql.Pool): Promise<void> {
  await Promise.allSettled([
    activePool.query('ALTER TABLE clients MODIFY COLUMN photo_url LONGTEXT DEFAULT NULL').catch(() => {}),
    activePool.query('ALTER TABLE clients MODIFY COLUMN google_drive_url TEXT DEFAULT NULL').catch(() => {}),
  ]);
}

async function ensureHotelAndRoomInMySQL(
  activePool: mysql.Pool,
  hotelId?: number | null,
  roomTypeId?: number | null
): Promise<{ validHotelId: number | null; validRoomTypeId: number | null }> {
  const resolvedHotelId = hotelId ? Number(hotelId) : null;
  let resolvedRoomTypeId = roomTypeId ? Number(roomTypeId) : null;

  if (resolvedHotelId) {
    const hotel = (store.hotels || []).find((h) => Number(h.id) === resolvedHotelId);
    if (hotel) {
      await activePool.query(
        `INSERT IGNORE INTO hotels (id, name, city, address, star_rating, phone, email, notes, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          hotel.id,
          hotel.name,
          hotel.city,
          hotel.address,
          hotel.star_rating,
          hotel.phone,
          hotel.email,
          hotel.notes,
          hotel.is_active ?? 1,
        ]
      );
    }
  }

  if (resolvedRoomTypeId) {
    const room = (store.hotel_rooms || []).find((r) => Number(r.id) === resolvedRoomTypeId);
    if (room) {
      await activePool.query(
        `INSERT IGNORE INTO hotel_rooms (id, hotel_id, name, price_per_night, currency, capacity, description, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          room.id,
          room.hotel_id,
          room.name,
          room.price_per_night,
          room.currency || 'USD',
          room.capacity || 2,
          room.description,
          room.is_active ?? 1,
        ]
      );
    } else {
      const [rows]: any = await activePool.query('SELECT id FROM hotel_rooms WHERE id = ? LIMIT 1', [resolvedRoomTypeId]);
      if (!Array.isArray(rows) || rows.length === 0) {
        resolvedRoomTypeId = null;
      }
    }
  }

  return { validHotelId: resolvedHotelId, validRoomTypeId: resolvedRoomTypeId };
}

async function ensureClientAndAppInMySQL(
  activePool: mysql.Pool,
  clientId?: number | null,
  applicationId?: number | null
): Promise<{ validClientId: number | null; validAppId: number | null }> {
  let resolvedClientId = clientId ? Number(clientId) : null;
  const resolvedAppId = applicationId ? Number(applicationId) : null;

  const app = resolvedAppId ? store.visa_applications.find(a => Number(a.id) === resolvedAppId) : null;
  if (app && !resolvedClientId) {
    resolvedClientId = Number(app.client_id);
  }

  if (resolvedClientId) {
    const client = store.clients.find(c => Number(c.id) === resolvedClientId);
    if (client) {
      const insertClient = () =>
        activePool.query(
          `INSERT IGNORE INTO clients (id, client_id, full_name, passport_number, country, phone, whatsapp, email, date_of_birth, address, occupation, notes, google_drive_url, photo_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
          [
            client.id,
            client.client_id,
            client.full_name,
            client.passport_number,
            client.country,
            client.phone,
            client.whatsapp,
            client.email,
            client.date_of_birth,
            client.address,
            client.occupation,
            client.notes,
            client.google_drive_url,
            client.photo_url,
          ]
        );
      try {
        await insertClient();
      } catch (err: any) {
        if (err?.code === 'ER_DATA_TOO_LONG') {
          await widenClientTextColumns(activePool);
          await insertClient();
        } else {
          throw err;
        }
      }
    }
  }

  if (resolvedAppId) {
    if (app) {
      const vt = store.visa_types.find(v => Number(v.id) === Number(app.visa_type_id));
      if (vt) {
        await activePool.query(
          `INSERT IGNORE INTO visa_types (id, name, description, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, NOW(), NOW())`,
          [vt.id, vt.name, vt.description, vt.is_active]
        );
      }
      const validAssignedUserId = resolveValidUserId(app.assigned_user_id);
      await activePool.query(
        `INSERT IGNORE INTO visa_applications (id, application_id, client_id, visa_type_id, status, delivery_date, notes, assigned_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          app.id,
          app.application_id,
          app.client_id,
          app.visa_type_id,
          app.status,
          app.delivery_date,
          app.notes,
          validAssignedUserId,
        ]
      );
      return { validClientId: resolvedClientId, validAppId: app.id };
    } else {
      const [rows] = await activePool.query<mysql.RowDataPacket[]>(
        'SELECT id FROM visa_applications WHERE id = ? LIMIT 1',
        [resolvedAppId]
      );
      if (!Array.isArray(rows) || rows.length === 0) {
        return { validClientId: resolvedClientId, validAppId: null };
      }
    }
  }

  return { validClientId: resolvedClientId, validAppId: resolvedAppId };
}

interface MySQLWriteOptions {
  fireAndForget?: boolean;
  label?: string;
}

/**
 * Executes a MySQL write operation in a serialized durable pipeline.
 * Automatically reconnects and retries up to 3 times with backoff on transient connection/lock errors.
 * Unless fireAndForget is true (activity logs / last login), callers await this promise so HTTP responses
 * only succeed after MySQL confirms the write — preventing silent data loss and background-sync rollbacks.
 */
export function runMySQLWrite(
  task: (activePool: mysql.Pool) => Promise<any>,
  options: MySQLWriteOptions = {}
): Promise<void> {
  lastLocalMutationTime = Date.now();
  if (!pool) return Promise.resolve();
  const activePool = pool;
  const label = options.label || 'mutation';
  const maxAttempts = 3;
  const retryDelaysMs = [250, 750];

  const executionPromise = writePipelineChain.then(async () => {
    let lastErr: any = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        if (!isConnectedToMySQL) {
          const reconnected = await probeMySQLConnection(true);
          if (!reconnected) {
            const connErr: any = new Error('Database connection temporarily unavailable. Please try again.');
            connErr.code = 'DB_UNAVAILABLE';
            connErr.status = 503;
            connErr.expose = true;
            throw connErr;
          }
        }
        await task(activePool);
        isConnectedToMySQL = true;
        connectionError = null;
        lastLocalMutationTime = Date.now();
        return;
      } catch (err: any) {
        lastErr = err;
        const transient = isTransientMySQLError(err) || err?.code === 'DB_UNAVAILABLE';
        if (transient) {
          isConnectedToMySQL = false;
          connectionError = err?.message || String(err);
          if (attempt < maxAttempts) {
            const delayMs = retryDelaysMs[attempt - 1] ?? 750;
            console.warn(
              `[MySQL Write Pipeline] Transient error on ${label} (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms:`,
              err?.code || err?.message || err
            );
            await new Promise((r) => setTimeout(r, delayMs));
            continue;
          }
        }
        break;
      }
    }

    console.error(`[MySQL Write Pipeline Error] (${label}):`, lastErr?.code || '', lastErr?.message || lastErr);

    if (options.fireAndForget) {
      return;
    }

    // Trigger a forced resync so in-memory store stays consistent with MySQL after a rejected write
    if (isConnectedToMySQL) {
      void syncFromMySQL(true).catch(() => {});
    }

    if (lastErr?.expose) {
      throw lastErr;
    }

    const wrappedErr: any = new Error(
      lastErr?.code === 'ER_DUP_ENTRY'
        ? 'A record with this unique value already exists. Please check and try again.'
        : 'Could not save changes to the database. Please try again.'
    );
    wrappedErr.status = lastErr?.code === 'ER_DUP_ENTRY' ? 409 : isTransientMySQLError(lastErr) ? 503 : 500;
    wrappedErr.expose = true;
    throw wrappedErr;
  });

  // Never allow one failed write to poison subsequent queued writes
  writePipelineChain = executionPromise.catch(() => {});
  pendingWritePromises.add(executionPromise);
  executionPromise
    .catch(() => {})
    .finally(() => {
      pendingWritePromises.delete(executionPromise);
    });

  return executionPromise;
}

function recalculateNextIds(): void {
  store.nextIds = {
    users: Math.max(...store.users.map(x => x.id), 0) + 1,
    trusted_devices: Math.max(...(store.trusted_devices || []).map(x => x.id), 0) + 1,
    countries: Math.max(...store.countries.map(x => x.id), 0) + 1,
    clients: Math.max(...store.clients.map(x => x.id), 0) + 1,
    client_custom_fields: Math.max(...store.client_custom_fields.map(x => x.id), 0) + 1,
    client_custom_field_values: Math.max(...store.client_custom_field_values.map(x => x.id || 0), 0) + 1,
    client_email_templates: Math.max(...(store.client_email_templates || []).map(x => x.id), 0) + 1,
    visa_types: Math.max(...store.visa_types.map(x => x.id), 0) + 1,
    visa_requirement_tags: Math.max(...(store.visa_requirement_tags || []).map(x => x.id), 0) + 1,
    visa_applications: Math.max(...store.visa_applications.map(x => x.id), 0) + 1,
    application_status_history: Math.max(...store.application_status_history.map(x => x.id || 0), 0) + 1,
    tasks: Math.max(...store.tasks.map(x => x.id), 0) + 1,
    comments: Math.max(...store.comments.map(x => x.id || 0), 0) + 1,
    activity_logs: Math.max(...store.activity_logs.map(x => x.id || 0), 0) + 1,
    hotels: Math.max(...(store.hotels || []).map(x => x.id), 0) + 1,
    hotel_rooms: Math.max(...(store.hotel_rooms || []).map(x => x.id), 0) + 1,
    hotel_bookings: Math.max(...(store.hotel_bookings || []).map(x => x.id), 0) + 1,
    follow_ups: Math.max(...(store.follow_ups || []).map(x => x.id), 0) + 1,
    settings: Math.max(...(store.settings || []).map(x => x.id), 0) + 1,
    invoice_catalog_items: Math.max(...(store.invoice_catalog_items || []).map(x => x.id), 0) + 1,
    invoices: Math.max(...(store.invoices || []).map(x => x.id), 0) + 1,
    invoice_items: Math.max(...(store.invoice_items || []).map(x => x.id), 0) + 1,
  };
}

function applyCoreRowsToStore(rows: {
  u: any;
  c: any;
  cl: any;
  vt: any;
  va: any;
  t: any;
  h: any;
  hb: any;
  s: any;
  fu: any;
}): void {
  const { u, c, cl, vt, va, t, h, hb, s, fu } = rows;
  if (Array.isArray(u) && u.length > 0) store.users = u;
  if (Array.isArray(c)) store.countries = c;
  if (Array.isArray(cl)) {
    const extractSerial = (item: any): number => {
      const raw = String(item.client_id || '').trim();
      if (/^\d+$/.test(raw)) return parseInt(raw, 10);
      const m = raw.match(/\d+/g);
      if (m && m.length > 0) {
        const n = parseInt(m[m.length - 1], 10);
        if (!isNaN(n)) return n;
      }
      return Number(item.id) || 0;
    };
    store.clients = cl
      .map((item: any) => ({
        ...item,
        date_of_birth: item.date_of_birth ? String(item.date_of_birth).slice(0, 10) : null,
      }))
      .sort((a: any, b: any) => extractSerial(b) - extractSerial(a) || Number(b.id) - Number(a.id));
  }
  if (Array.isArray(vt)) {
    const localOrderMap = new Map<number, number>();
    for (const item of store.visa_types || []) {
      if (item.display_order !== undefined && item.display_order !== null && Number(item.display_order) > 0) {
        localOrderMap.set(Number(item.id), Number(item.display_order));
      }
    }
    store.visa_types = vt.map((item: any, idx: number) => ({
      ...item,
      display_order:
        item.display_order !== undefined && item.display_order !== null && Number(item.display_order) > 0
          ? Number(item.display_order)
          : localOrderMap.get(Number(item.id)) ?? idx + 1,
    }));
  }
  if (Array.isArray(va)) {
    store.visa_applications = va.map((item: any) => ({
      ...item,
      delivery_date: item.delivery_date ? String(item.delivery_date).slice(0, 10) : null,
    }));
  }
  if (Array.isArray(t)) {
    store.tasks = t.map((item: any) => ({
      ...item,
      due_date: item.due_date ? String(item.due_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    }));
  }
  if (Array.isArray(h)) store.hotels = h;
  if (Array.isArray(hb)) {
    store.hotel_bookings = hb.map((item: any) => ({
      ...item,
      check_in_date: item.check_in_date ? String(item.check_in_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
      check_out_date: item.check_out_date ? String(item.check_out_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    }));
  }
  if (Array.isArray(fu)) {
    store.follow_ups = fu.map((item: any) => ({
      ...item,
      due_date: item.due_date ? String(item.due_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    }));
  }
  if (Array.isArray(s)) {
    store.settings = s;
    const tagRow = s.find((row: any) => row.setting_key === 'visa_requirement_tags_json');
    if (tagRow && tagRow.setting_value) {
      try {
        const parsedTags = JSON.parse(String(tagRow.setting_value));
        if (Array.isArray(parsedTags)) {
          store.visa_requirement_tags = parsedTags;
        }
      } catch {}
    } else if (!Array.isArray(store.visa_requirement_tags) || store.visa_requirement_tags.length === 0) {
      store.visa_requirement_tags = getInitialData().visa_requirement_tags;
    }
  }
}

function applySecondaryRowsToStore(rows: {
  cf: any;
  cfv: any;
  ash: any;
  cm: any;
  al: any;
  hr: any;
  invS: any;
  invCat: any;
  inv: any;
  invItems: any;
  emailTpls?: any;
  trustedDevices?: any;
}): void {
  const { cf, cfv, ash, cm, al, hr, invS, invCat, inv, invItems, emailTpls, trustedDevices } = rows;
  if (Array.isArray(cf)) store.client_custom_fields = cf;
  if (Array.isArray(cfv)) store.client_custom_field_values = cfv;
  if (Array.isArray(emailTpls)) {
    store.client_email_templates = emailTpls.map((t: any) => ({
      ...t,
      id: Number(t.id),
      name: String(t.name || ''),
      category: String(t.category || 'General'),
      subject: String(t.subject || ''),
      body: String(t.body || ''),
      is_active: Number(t.is_active ?? 1),
      display_order: Number(t.display_order || 0),
    }));
  }
  if (Array.isArray(trustedDevices)) {
    const parseUtcIso = (utcStr: any, fallbackVal: any): string => {
      if (typeof utcStr === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(utcStr)) {
        return new Date(utcStr).toISOString();
      }
      if (fallbackVal) {
        const d = new Date(fallbackVal);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
      }
      return new Date().toISOString();
    };
    store.trusted_devices = trustedDevices.map((d: any) => ({
      id: Number(d.id),
      user_id: Number(d.user_id),
      device_token_hash: String(d.device_token_hash || ''),
      device_name: String(d.device_name || 'Unknown device'),
      ip_address: d.ip_address ? String(d.ip_address) : null,
      user_agent: d.user_agent ? String(d.user_agent) : null,
      last_used_at: parseUtcIso(d.last_used_at_utc, d.last_used_at),
      expires_at: parseUtcIso(d.expires_at_utc, d.expires_at),
      created_at: parseUtcIso(d.created_at_utc, d.created_at),
    }));
  }
  if (Array.isArray(ash)) store.application_status_history = ash;
  if (Array.isArray(cm)) store.comments = cm;
  if (Array.isArray(al)) store.activity_logs = al;
  if (Array.isArray(hr)) store.hotel_rooms = hr;

  if (Array.isArray(invS) && invS.length > 0) {
    store.invoice_settings = {
      ...store.invoice_settings,
      ...invS[0],
      signature_enabled: invS[0].signature_enabled !== undefined ? Number(invS[0].signature_enabled) : (store.invoice_settings?.signature_enabled ?? 1),
      signature_name: invS[0].signature_name ?? store.invoice_settings?.signature_name ?? 'Sarah Nadeem',
      signature_designation: invS[0].signature_designation ?? store.invoice_settings?.signature_designation ?? 'Managing Director',
      signature_image_url: invS[0].signature_image_url ?? store.invoice_settings?.signature_image_url ?? null,
      signature_style: invS[0].signature_style || store.invoice_settings?.signature_style || 'script',
      next_number: Number(invS[0].next_number) || 1001,
    };
  }
  if (Array.isArray(invCat)) {
    store.invoice_catalog_items = invCat.map((item: any) => ({
      ...item,
      default_unit_price: Number(item.default_unit_price) || 0,
      is_active: Number(item.is_active ?? 1),
      display_order: Number(item.display_order) || 0,
    }));
  }
  if (Array.isArray(inv)) {
    store.invoices = inv.map((item: any) => ({
      ...item,
      issue_date: item.issue_date ? String(item.issue_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
      due_date: item.due_date ? String(item.due_date).slice(0, 10) : null,
      subtotal: Number(item.subtotal) || 0,
      discount: Number(item.discount) || 0,
      tax_rate: Number(item.tax_rate) || 0,
      tax_amount: Number(item.tax_amount) || 0,
      total_amount: Number(item.total_amount) || 0,
      paid_amount: Number(item.paid_amount) || 0,
      balance_due: Number(item.balance_due) || 0,
    }));
  }
  if (Array.isArray(invItems)) {
    store.invoice_items = invItems.map((item: any) => ({
      ...item,
      quantity: Number(item.quantity) || 1,
      unit_price: Number(item.unit_price) || 0,
      total: Number(item.total) || 0,
    }));
  }
}

async function safeSyncQuery(sql: string, timeoutMs = 10000): Promise<{ ok: boolean; rows: any }> {
  if (!pool) return { ok: false, rows: null };
  try {
    const queryPromise = pool.query({ sql, timeout: timeoutMs });
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Query timed out after ${timeoutMs}ms: ${sql.slice(0, 60)}`)), timeoutMs + 500)
    );
    const [rows]: any = await Promise.race([queryPromise, timeoutPromise]);
    return { ok: true, rows };
  } catch (err: any) {
    if (isTransientMySQLError(err)) {
      isConnectedToMySQL = false;
      connectionError = err?.message || String(err);
    }
    if (err?.code !== 'ER_NO_SUCH_TABLE') {
      console.warn(`[MySQL Table Sync Warning] (${sql}):`, err?.message || err);
    }
    return { ok: false, rows: null };
  }
}

/**
 * Phase 1 (Critical Path): Loads only the 10 core tables needed for auth, dashboard, clients,
 * applications, tasks, calendar, hotels, and follow-ups in parallel without any DDL/ALTER queries.
 */
async function syncCoreFromMySQL(): Promise<void> {
  if (!pool) return;
  const startMs = Date.now();
  const coreQueries = [
    'SELECT * FROM users',
    'SELECT * FROM countries ORDER BY display_order ASC, name ASC',
    'SELECT * FROM clients ORDER BY id DESC',
    'SELECT * FROM visa_types',
    'SELECT * FROM visa_applications',
    'SELECT * FROM tasks',
    'SELECT * FROM hotels',
    'SELECT * FROM hotel_bookings',
    'SELECT * FROM settings',
    'SELECT * FROM follow_ups',
  ];

  const results = await runWithConcurrency(
    coreQueries.map((sql) => () => safeSyncQuery(sql, 8000)),
    6
  );

  const succeeded = results.filter((r) => r.ok).length;
  if (succeeded === 0) {
    isConnectedToMySQL = false;
    return;
  }

  lastPingMs = Math.max(1, Math.round((Date.now() - startMs) / 2));
  isConnectedToMySQL = true;
  connectionError = null;

  // Never overwrite in-memory store if a local mutation happened while Phase 1 queries were in flight
  if (lastLocalMutationTime > startMs || pendingWritePromises.size > 0) {
    return;
  }

  const [u, c, cl, vt, va, t, h, hb, s, fu] = results.map((r) => r.rows);
  applyCoreRowsToStore({ u, c, cl, vt, va, t, h, hb, s, fu });
  recalculateNextIds();
  lastSyncTime = Date.now();
  saveStore(store);
  console.log(`[Database] Phase 1 core MySQL sync completed in ${Date.now() - startMs}ms (${store.clients.length} clients, ${store.visa_applications.length} apps)`);
}

/**
 * Phase 2 (Background): Loads secondary tables (history, comments, logs, custom fields, invoices)
 * right after Phase 1 unblocks the initial UI.
 */
async function syncSecondaryFromMySQL(): Promise<void> {
  if (!pool || !isConnectedToMySQL) return;
  const syncStart = Date.now();
  const beforeFingerprint = computeStoreFingerprint(store);
  const secondaryQueries = [
    'SELECT * FROM client_custom_fields ORDER BY display_order ASC',
    'SELECT * FROM client_custom_field_values',
    'SELECT * FROM application_status_history',
    'SELECT * FROM comments',
    'SELECT * FROM activity_logs ORDER BY id DESC LIMIT 300',
    'SELECT * FROM hotel_rooms',
    'SELECT * FROM invoice_settings LIMIT 1',
    'SELECT * FROM invoice_catalog_items ORDER BY display_order ASC, id ASC',
    'SELECT * FROM invoices ORDER BY id DESC',
    'SELECT * FROM invoice_items',
    'SELECT * FROM client_email_templates ORDER BY display_order ASC, id ASC',
    `SELECT id, user_id, device_token_hash, device_name, ip_address, user_agent,
            DATE_FORMAT(last_used_at, '%Y-%m-%dT%H:%i:%sZ') AS last_used_at_utc,
            DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%sZ') AS expires_at_utc,
            DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at_utc
     FROM trusted_devices WHERE expires_at > UTC_TIMESTAMP() ORDER BY last_used_at DESC`,
  ];

  const results = await runWithConcurrency(
    secondaryQueries.map((sql) => () => safeSyncQuery(sql, 10000)),
    5
  );

  if (results.every((r) => !r.ok)) return;
  if (lastLocalMutationTime > syncStart) return;

  const [cf, cfv, ash, cm, al, hr, invS, invCat, inv, invItems, emailTpls, trustedDevices] = results.map((r) => r.rows);
  applySecondaryRowsToStore({ cf, cfv, ash, cm, al, hr, invS, invCat, inv, invItems, emailTpls, trustedDevices });
  recalculateNextIds();

  const afterFingerprint = computeStoreFingerprint(store);
  if (afterFingerprint !== beforeFingerprint) {
    saveStore(store);
    syncCompletedListeners.forEach((listener) => {
      try {
        listener();
      } catch {}
    });
  }
}

async function syncFromMySQL(force = false): Promise<void> {
  if (!pool) return;
  if (!isConnectedToMySQL) {
    const connected = await probeMySQLConnection(force);
    if (!connected) return;
  }

  const now = Date.now();
  if (!force && hasCompletedInitialSync && (now - lastSyncTime < SYNC_CACHE_TTL_MS)) {
    return; // Serve cached in-memory store immediately
  }

  // Drain ALL in-flight write-through queries (including any chained writes) before reading from MySQL
  while (pendingWritePromises.size > 0) {
    await Promise.allSettled(Array.from(pendingWritePromises));
  }

  // Avoid clobbering very recent local mutations with a non-forced background sync
  if (!force && (Date.now() - lastLocalMutationTime < 5000)) {
    return;
  }

  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = (async () => {
    const syncStart = Date.now();
    const beforeFingerprint = computeStoreFingerprint(store);

    try {
      const queries = [
        'SELECT * FROM users',
        'SELECT * FROM countries ORDER BY display_order ASC, name ASC',
        'SELECT * FROM clients ORDER BY id DESC',
        'SELECT * FROM client_custom_fields ORDER BY display_order ASC',
        'SELECT * FROM client_custom_field_values',
        'SELECT * FROM visa_types',
        'SELECT * FROM visa_applications',
        'SELECT * FROM application_status_history',
        'SELECT * FROM tasks',
        'SELECT * FROM comments',
        'SELECT * FROM activity_logs ORDER BY id DESC LIMIT 300',
        'SELECT * FROM hotels',
        'SELECT * FROM hotel_rooms',
        'SELECT * FROM hotel_bookings',
        'SELECT * FROM settings',
        'SELECT * FROM follow_ups',
        'SELECT * FROM invoice_settings LIMIT 1',
        'SELECT * FROM invoice_catalog_items ORDER BY display_order ASC, id ASC',
        'SELECT * FROM invoices ORDER BY id DESC',
        'SELECT * FROM invoice_items',
        'SELECT * FROM client_email_templates ORDER BY display_order ASC, id ASC',
        `SELECT id, user_id, device_token_hash, device_name, ip_address, user_agent,
                DATE_FORMAT(last_used_at, '%Y-%m-%dT%H:%i:%sZ') AS last_used_at_utc,
                DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%sZ') AS expires_at_utc,
                DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at_utc
         FROM trusted_devices WHERE expires_at > UTC_TIMESTAMP() ORDER BY last_used_at DESC`,
      ];

      // Run in controlled batches of 6 concurrent queries to stay within shared MySQL connection limits while staying fast
      const results = await runWithConcurrency(
        queries.map((sql) => () => safeSyncQuery(sql, 12000)),
        6
      );

      // If every core query failed, keep existing in-memory store intact
      if (results.every((r) => !r.ok)) {
        return;
      }

      isConnectedToMySQL = true;
      connectionError = null;

      // If a local write occurred or is still in flight while SELECT queries ran, abort overwriting memory unless forced
      if (!force && (lastLocalMutationTime > syncStart || pendingWritePromises.size > 0)) {
        return;
      }

      const [u, c, cl, cf, cfv, vt, va, ash, t, cm, al, h, hr, hb, s, fu, invS, invCat, inv, invItems, emailTpls, trustedDevices] = results.map(
        (r) => r.rows
      );
      applyCoreRowsToStore({ u, c, cl, vt, va, t, h, hb, s, fu });
      applySecondaryRowsToStore({ cf, cfv, ash, cm, al, hr, invS, invCat, inv, invItems, emailTpls, trustedDevices });
      recalculateNextIds();

      const wasInitial = !hasCompletedInitialSync;
      hasCompletedInitialSync = true;
      hasCompletedSecondarySync = true;
      lastSyncTime = Date.now();
      const afterFingerprint = computeStoreFingerprint(store);

      // Only persist, bump dataVersion, and notify clients when data actually changed (or on first sync / forced sync)
      if (wasInitial || force || afterFingerprint !== beforeFingerprint) {
        saveStore(store);
        syncCompletedListeners.forEach((listener) => {
          try {
            listener();
          } catch {}
        });
      }
    } catch (err: any) {
      console.warn('[Database] Sync from MySQL encountered an issue:', err.message);
    } finally {
      inFlightSyncPromise = null;
    }
  })();
  return inFlightSyncPromise;
}

// --------------------------------------------------------------------------
// Database Interface Service
// --------------------------------------------------------------------------
export const dbService = {
  getDataVersion(): number {
    return dataVersion;
  },

  /**
   * Registers a callback fired whenever a MySQL sync pulls updated data so
   * API caches can be invalidated and connected browsers refreshed via SSE.
   */
  onSyncCompleted(listener: () => void): () => void {
    syncCompletedListeners.add(listener);
    return () => syncCompletedListeners.delete(listener);
  },

  /**
   * Awaits Phase 1 core MySQL sync (bounded timeout) so first API requests
   * return real MySQL data quickly without waiting on DDL or secondary tables.
   */
  async waitForInitialSync(timeoutMs = 4500): Promise<void> {
    if (hasCompletedInitialSync || !initialSyncPromise) return;
    await Promise.race([
      initialSyncPromise,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  },

  /**
   * Awaits Phase 2 secondary MySQL sync (invoices, history, comments, custom fields, logs)
   * ONLY for routes that actually read those secondary tables.
   */
  async waitForSecondarySync(timeoutMs = 5000): Promise<void> {
    if (hasCompletedSecondarySync) return;
    if (!hasCompletedInitialSync && initialSyncPromise) {
      await this.waitForInitialSync(timeoutMs);
    }
    if (hasCompletedSecondarySync || !secondarySyncPromise) return;
    await Promise.race([
      secondarySyncPromise,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  },

  /**
   * Triggers a non-blocking stale-while-revalidate MySQL sync in the background
   * so HTTP API requests return in <1ms from memory without waiting on network I/O.
   */
  triggerBackgroundSync() {
    if (!pool || !hasCompletedInitialSync || !hasCompletedSecondarySync) return;
    const now = Date.now();
    if (now - lastSyncTime >= SYNC_CACHE_TTL_MS && !inFlightSyncPromise) {
      void syncFromMySQL(false).catch(() => {});
    }
  },

  async syncFromMySQL(force = false) {
    if (force) {
      await syncFromMySQL(true);
    } else {
      this.triggerBackgroundSync();
    }
    return this.getStatus();
  },

  getStatus() {
    return {
      connected_to_mysql: isConnectedToMySQL,
      host: DB_HOST || 'Not Configured (Using Active Relational Store)',
      port: DB_PORT,
      database: DB_NAME,
      user: DB_USER || 'Not Configured',
      connection_error: connectionError,
      ping_ms: lastPingMs,
      engine: isConnectedToMySQL ? 'MySQL 8.x / MariaDB (Write-Through Cached)' : 'Embedded Relational (phpMyAdmin Schema Ready)',
      records: {
        clients: store.clients.length,
        applications: store.visa_applications.length,
        tasks: store.tasks.length,
        users: store.users.length,
        hotels: store.hotels ? store.hotels.length : 0,
        hotel_bookings: store.hotel_bookings ? store.hotel_bookings.length : 0,
      },
    };
  },

  // Users
  getUsers() {
    return store.users.map(u => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      is_active: u.is_active,
      last_login_at: u.last_login_at || null,
      created_at: u.created_at,
    }));
  },

  getUserById(id: number) {
    return store.users.find(u => u.id === id);
  },

  getUserByEmail(email: string) {
    return store.users.find(u => u.email.toLowerCase() === email.toLowerCase());
  },

  async createUser(data: { name: string; email: string; password_hash: string; role: 'super_admin' | 'admin' | 'staff'; is_active?: number }, creatorId: number = 1) {
    const id = nextEntityId('users', store.users);
    const user: User = {
      id,
      name: data.name,
      email: data.email,
      password_hash: data.password_hash,
      role: data.role,
      is_active: data.is_active !== undefined ? data.is_active : 1,
      last_login_at: null,
      created_at: new Date().toISOString(),
    };
    store.users.push(user);
    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())
         ON DUPLICATE KEY UPDATE name = VALUES(name), email = VALUES(email), password_hash = VALUES(password_hash), role = VALUES(role), is_active = VALUES(is_active), updated_at = NOW()`,
        [user.id, user.name, user.email, user.password_hash, user.role, user.is_active]
      );
      if (res && res.insertId && res.insertId !== user.id) {
        user.id = res.insertId;
        store.nextIds.users = Math.max(store.nextIds.users, user.id + 1);
      }
    }, { label: 'createUser' });

    saveStore(store);
    this.logActivity(creatorId, 'CREATE_USER', 'USER', user.id, `Created user account: ${user.name} (${user.email}) [Role: ${user.role}]`);
    return user;
  },

  async updateUser(id: number, data: Partial<User>, updaterId: number = 1) {
    const user = store.users.find(u => u.id === id);
    if (!user) return null;
    if (data.name !== undefined) user.name = data.name;
    if (data.email !== undefined) user.email = data.email;
    if (data.role !== undefined) user.role = data.role;
    if (data.is_active !== undefined) user.is_active = data.is_active;
    if (data.password_hash) user.password_hash = data.password_hash;

    await runMySQLWrite(async (activePool) => {
      const sets: string[] = [];
      const vals: any[] = [];
      if (data.name !== undefined) { sets.push('name = ?'); vals.push(data.name); }
      if (data.email !== undefined) { sets.push('email = ?'); vals.push(data.email); }
      if (data.role !== undefined) { sets.push('role = ?'); vals.push(data.role); }
      if (data.is_active !== undefined) { sets.push('is_active = ?'); vals.push(data.is_active); }
      if (data.password_hash) { sets.push('password_hash = ?'); vals.push(data.password_hash); }
      if (sets.length > 0) {
        sets.push('updated_at = NOW()');
        vals.push(id);
        const [res]: any = await activePool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, vals);
        if (!res || res.affectedRows === 0) {
          await activePool.query(
            `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE name = VALUES(name), email = VALUES(email), password_hash = VALUES(password_hash), role = VALUES(role), is_active = VALUES(is_active), updated_at = NOW()`,
            [user.id, user.name, user.email, user.password_hash, user.role, user.is_active]
          );
        }
      }
    }, { label: 'updateUser' });

    saveStore(store);
    this.logActivity(updaterId, 'UPDATE_USER', 'USER', id, `Updated user account: ${user.name}`);
    return user;
  },

  updateUserLastLogin(id: number) {
    const user = store.users.find(u => u.id === id);
    if (user) {
      user.last_login_at = new Date().toISOString();
      saveStore(store);
    }
    void runMySQLWrite(async (activePool) => {
      await activePool.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [id]);
    }, { fireAndForget: true, label: 'updateUserLastLogin' });
  },

  // --------------------------------------------------------------------------
  // 7-Day Trusted Devices Management
  // --------------------------------------------------------------------------
  async createTrustedDevice(data: {
    user_id: number;
    device_token_hash: string;
    device_name: string;
    ip_address?: string | null;
    user_agent?: string | null;
    expires_at: string;
  }): Promise<TrustedDeviceRecord> {
    if (!Array.isArray(store.trusted_devices)) {
      store.trusted_devices = [];
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    // Prune expired records in memory
    store.trusted_devices = store.trusted_devices.filter(
      (d) => new Date(d.expires_at).getTime() > nowMs
    );

    // Keep at most 15 active trusted devices per user (drop oldest first in both memory and MySQL)
    const userDevices = store.trusted_devices
      .filter((d) => d.user_id === data.user_id)
      .sort((a, b) => new Date(a.last_used_at).getTime() - new Date(b.last_used_at).getTime());
    const evictedIds: number[] = [];
    if (userDevices.length >= 15) {
      const toDrop = userDevices.slice(0, userDevices.length - 14);
      toDrop.forEach((d) => evictedIds.push(d.id));
      const dropIds = new Set(evictedIds);
      store.trusted_devices = store.trusted_devices.filter((d) => !dropIds.has(d.id));
    }

    const id = nextEntityId('trusted_devices', store.trusted_devices);
    const expiresAtMs = new Date(data.expires_at).getTime();
    const ttlSeconds = Math.max(60, Math.round((expiresAtMs - nowMs) / 1000));
    const record: TrustedDeviceRecord = {
      id,
      user_id: Number(data.user_id),
      device_token_hash: String(data.device_token_hash),
      device_name: String(data.device_name || 'Unknown device').slice(0, 160),
      ip_address: data.ip_address ? String(data.ip_address).slice(0, 64) : null,
      user_agent: data.user_agent ? String(data.user_agent).slice(0, 255) : null,
      last_used_at: nowIso,
      expires_at: new Date(expiresAtMs).toISOString(),
      created_at: nowIso,
    };

    store.trusted_devices.push(record);
    saveStore(store);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM trusted_devices WHERE expires_at <= UTC_TIMESTAMP()').catch(() => {});
      if (evictedIds.length > 0) {
        const placeholders = evictedIds.map(() => '?').join(', ');
        await activePool
          .query(`DELETE FROM trusted_devices WHERE user_id = ? AND id IN (${placeholders})`, [
            record.user_id,
            ...evictedIds,
          ])
          .catch(() => {});
      }
      const [result]: any = await activePool.query(
        `INSERT INTO trusted_devices (user_id, device_token_hash, device_name, ip_address, user_agent, last_used_at, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND), UTC_TIMESTAMP())`,
        [
          record.user_id,
          record.device_token_hash,
          record.device_name,
          record.ip_address,
          record.user_agent,
          ttlSeconds,
        ]
      );
      if (result && result.insertId && Number(result.insertId) !== record.id) {
        record.id = Number(result.insertId);
        recalculateNextIds();
        saveStore(store);
      }
    }, { label: 'createTrustedDevice' });

    return record;
  },

  async findActiveTrustedDeviceByHash(deviceTokenHash: string): Promise<TrustedDeviceRecord | null> {
    if (!deviceTokenHash || typeof deviceTokenHash !== 'string' || !/^[a-f0-9]{64}$/i.test(deviceTokenHash)) {
      return null;
    }
    if (!Array.isArray(store.trusted_devices)) {
      store.trusted_devices = [];
    }

    const nowMs = Date.now();
    const localMatch = store.trusted_devices.find(
      (d) => typeof d.device_token_hash === 'string' && timingSafeEqualStrings(d.device_token_hash, deviceTokenHash)
    );
    if (localMatch) {
      if (new Date(localMatch.expires_at).getTime() <= nowMs) {
        store.trusted_devices = store.trusted_devices.filter((d) => d.id !== localMatch.id);
        saveStore(store);
        void runMySQLWrite(async (activePool) => {
          await activePool.query('DELETE FROM trusted_devices WHERE device_token_hash = ?', [deviceTokenHash]);
        }, { fireAndForget: true, label: 'deleteExpiredTrustedDevice' });
        return null;
      }
      return localMatch;
    }

    // Fallback direct parameterized lookup in MySQL (handles multi-instance or pre-sync cold start)
    if (pool && isConnectedToMySQL) {
      try {
        const [rows]: any = await pool.query(
          `SELECT id, user_id, device_token_hash, device_name, ip_address, user_agent,
                  DATE_FORMAT(last_used_at, '%Y-%m-%dT%H:%i:%sZ') AS last_used_at_utc,
                  DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%sZ') AS expires_at_utc,
                  DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at_utc
           FROM trusted_devices
           WHERE device_token_hash = ? AND expires_at > UTC_TIMESTAMP()
           LIMIT 1`,
          [deviceTokenHash]
        );
        if (Array.isArray(rows) && rows.length > 0) {
          const d = rows[0];
          const hydrated: TrustedDeviceRecord = {
            id: Number(d.id),
            user_id: Number(d.user_id),
            device_token_hash: String(d.device_token_hash),
            device_name: String(d.device_name || 'Unknown device'),
            ip_address: d.ip_address ? String(d.ip_address) : null,
            user_agent: d.user_agent ? String(d.user_agent) : null,
            last_used_at: d.last_used_at_utc ? new Date(d.last_used_at_utc).toISOString() : new Date().toISOString(),
            expires_at: d.expires_at_utc ? new Date(d.expires_at_utc).toISOString() : new Date().toISOString(),
            created_at: d.created_at_utc ? new Date(d.created_at_utc).toISOString() : new Date().toISOString(),
          };
          store.trusted_devices.push(hydrated);
          return hydrated;
        }
      } catch {
        // Ignore transient lookup error; user can sign in normally
      }
    }

    return null;
  },

  async findActiveTrustedDeviceById(deviceId: number, userId: number): Promise<TrustedDeviceRecord | null> {
    if (!Number.isInteger(deviceId) || deviceId <= 0 || !Number.isInteger(userId) || userId <= 0) {
      return null;
    }
    if (!Array.isArray(store.trusted_devices)) {
      store.trusted_devices = [];
    }

    const nowMs = Date.now();
    const localMatch = store.trusted_devices.find(
      (d) => d.id === deviceId && d.user_id === userId
    );
    if (localMatch) {
      if (new Date(localMatch.expires_at).getTime() <= nowMs) {
        store.trusted_devices = store.trusted_devices.filter((d) => d.id !== localMatch.id);
        saveStore(store);
        void runMySQLWrite(async (activePool) => {
          await activePool.query('DELETE FROM trusted_devices WHERE id = ? AND user_id = ?', [deviceId, userId]);
        }, { fireAndForget: true, label: 'deleteExpiredTrustedDeviceById' });
        return null;
      }
      return localMatch;
    }

    return null;
  },

  touchTrustedDevice(deviceId: number, ipAddress?: string | null): void {
    if (!Array.isArray(store.trusted_devices)) return;
    const rec = store.trusted_devices.find((d) => d.id === deviceId);
    if (!rec) return;

    const nowMs = Date.now();
    const lastMs = new Date(rec.last_used_at).getTime() || 0;
    // Throttle updates to once every 15 minutes to avoid noisy writes
    if (nowMs - lastMs < 15 * 60 * 1000) return;

    rec.last_used_at = new Date(nowMs).toISOString();
    const cleanIp = ipAddress ? String(ipAddress).slice(0, 64) : rec.ip_address || null;
    rec.ip_address = cleanIp;
    saveStore(store);

    void runMySQLWrite(async (activePool) => {
      await activePool.query(
        'UPDATE trusted_devices SET last_used_at = UTC_TIMESTAMP(), ip_address = ? WHERE id = ?',
        [cleanIp, deviceId]
      );
    }, { fireAndForget: true, label: 'touchTrustedDevice' });
  },

  getTrustedDevicesForUser(userId: number): TrustedDeviceRecord[] {
    if (!Array.isArray(store.trusted_devices)) return [];
    const nowMs = Date.now();
    return store.trusted_devices
      .filter((d) => d.user_id === userId && new Date(d.expires_at).getTime() > nowMs)
      .sort((a, b) => new Date(b.last_used_at).getTime() - new Date(a.last_used_at).getTime());
  },

  async revokeTrustedDeviceByHash(deviceTokenHash: string): Promise<boolean> {
    if (!deviceTokenHash || !Array.isArray(store.trusted_devices)) return false;
    const beforeLen = store.trusted_devices.length;
    store.trusted_devices = store.trusted_devices.filter((d) => d.device_token_hash !== deviceTokenHash);
    if (store.trusted_devices.length !== beforeLen) {
      saveStore(store);
    }
    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM trusted_devices WHERE device_token_hash = ?', [deviceTokenHash]);
    }, { label: 'revokeTrustedDeviceByHash' });
    return true;
  },

  async revokeTrustedDeviceById(userId: number, deviceId: number): Promise<boolean> {
    if (!Array.isArray(store.trusted_devices)) return false;
    const idx = store.trusted_devices.findIndex((d) => d.id === deviceId && d.user_id === userId);
    if (idx === -1) return false;
    store.trusted_devices.splice(idx, 1);
    saveStore(store);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM trusted_devices WHERE id = ? AND user_id = ?', [deviceId, userId]);
    }, { label: 'revokeTrustedDeviceById' });
    return true;
  },

  async revokeAllTrustedDevicesForUser(userId: number, exceptHash?: string | null): Promise<number> {
    if (!Array.isArray(store.trusted_devices)) return 0;
    const beforeLen = store.trusted_devices.length;
    store.trusted_devices = store.trusted_devices.filter((d) => {
      if (d.user_id !== userId) return true;
      if (exceptHash && d.device_token_hash === exceptHash) return true;
      return false;
    });
    const removedCount = beforeLen - store.trusted_devices.length;
    saveStore(store);

    await runMySQLWrite(async (activePool) => {
      if (exceptHash) {
        await activePool.query(
          'DELETE FROM trusted_devices WHERE user_id = ? AND device_token_hash <> ?',
          [userId, exceptHash]
        );
      } else {
        await activePool.query('DELETE FROM trusted_devices WHERE user_id = ?', [userId]);
      }
    }, { label: 'revokeAllTrustedDevicesForUser' });
    return removedCount;
  },

  async deleteUser(id: number, operatorId: number = 1) {
    const user = store.users.find(u => u.id === id);
    if (!user) return false;

    // Safety check: ensure at least one active super_admin remains
    if (user.role === 'super_admin') {
      const remainingSuperAdmins = store.users.filter(u => u.id !== id && u.role === 'super_admin' && u.is_active === 1);
      if (remainingSuperAdmins.length === 0) {
        throw new Error('Cannot delete the only remaining Super Admin account.');
      }
    }

    const idx = store.users.findIndex(u => u.id === id);
    if (idx === -1) return false;
    const [deleted] = store.users.splice(idx, 1);
    if (Array.isArray(store.trusted_devices)) {
      store.trusted_devices = store.trusted_devices.filter((d) => d.user_id !== id);
    }

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM trusted_devices WHERE user_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM users WHERE id = ?', [id]);
    }, { label: 'deleteUser' });

    saveStore(store);
    this.logActivity(operatorId, 'DELETE_USER', 'USER', id, `Deleted user account: ${deleted.name} (${deleted.email})`);
    return true;
  },

  // Clients
  getClients(search?: string, country?: string) {
    const extractSerial = (c: Client): number => {
      const raw = String(c.client_id || '').trim();
      if (/^\d+$/.test(raw)) return parseInt(raw, 10);
      const m = raw.match(/\d+/g);
      if (m && m.length > 0) {
        const n = parseInt(m[m.length - 1], 10);
        if (!isNaN(n)) return n;
      }
      return Number(c.id) || 0;
    };
    let list = [...store.clients].sort(
      (a, b) => extractSerial(b) - extractSerial(a) || Number(b.id) - Number(a.id)
    );
    if (search) {
      const q = search.toLowerCase().trim();
      list = list.filter(c =>
        c.full_name.toLowerCase().includes(q) ||
        c.passport_number.toLowerCase().includes(q) ||
        c.client_id.toLowerCase().includes(q) ||
        c.country.toLowerCase().includes(q) ||
        (c.phone && c.phone.includes(q)) ||
        (c.email && c.email.toLowerCase().includes(q))
      );
    }
    if (country) {
      const cLower = country.toLowerCase();
      list = list.filter(c => c.country.toLowerCase() === cLower);
    }

    // Pre-index visa types, applications, and pending tasks by client_id in O(N) time
    const visaTypeMap = new Map<number, string>();
    for (const vt of store.visa_types) {
      visaTypeMap.set(vt.id, vt.name);
    }

    const appCountByClient = new Map<number, number>();
    const latestActiveAppByClient = new Map<number, VisaApplication>();
    for (const app of store.visa_applications) {
      appCountByClient.set(app.client_id, (appCountByClient.get(app.client_id) || 0) + 1);
      if (app.status !== 'Returned') {
        const existing = latestActiveAppByClient.get(app.client_id);
        if (!existing || app.id >= existing.id) {
          latestActiveAppByClient.set(app.client_id, app);
        }
      }
    }

    this.cleanupStaleUpcomingTasks();

    const nextTaskByClient = new Map<number, Task>();
    for (const t of store.tasks) {
      if (t.client_id && t.status === 'Pending') {
        const cur = nextTaskByClient.get(t.client_id);
        if (!cur || t.due_date < cur.due_date) {
          nextTaskByClient.set(t.client_id, t);
        }
      }
    }

    return list.map(client => {
      const activeApp = latestActiveAppByClient.get(client.id) || null;
      const nextTask = nextTaskByClient.get(client.id) || null;
      let activeAppNotes = activeApp?.notes || null;
      if (activeApp && !activeAppNotes && activeApp.status === 'File Missing') {
        for (let i = store.application_status_history.length - 1; i >= 0; i--) {
          const h = store.application_status_history[i];
          if (
            h.application_id === activeApp.id &&
            h.new_status === 'File Missing' &&
            h.notes &&
            !/^(Status changed from .+ to .+|Visa application created)$/i.test(h.notes.trim())
          ) {
            activeAppNotes = h.notes.trim();
            break;
          }
        }
      }

      return {
        ...client,
        application_count: appCountByClient.get(client.id) || 0,
        active_application: activeApp ? {
          id: activeApp.id,
          application_id: activeApp.application_id,
          status: activeApp.status,
          visa_type: visaTypeMap.get(activeApp.visa_type_id) || null,
          delivery_date: activeApp.delivery_date,
          notes: activeAppNotes,
        } : null,
        next_task: nextTask ? {
          id: nextTask.id,
          title: nextTask.title,
          due_date: nextTask.due_date,
          priority: nextTask.priority,
        } : null,
      };
    });
  },

  getClientsPaginated(options: {
    search?: string;
    country?: string;
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
  }) {
    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 25));
    const all = this.getClients(options.search, options.country);

    if (options.sortBy) {
      all.sort((a: any, b: any) => {
        const valA = a[options.sortBy!] ?? '';
        const valB = b[options.sortBy!] ?? '';
        const comp = String(valA).localeCompare(String(valB), undefined, { numeric: true, sensitivity: 'base' });
        return options.sortOrder === 'asc' ? comp : -comp;
      });
    } else {
      all.sort((a, b) => b.id - a.id);
    }

    const total = all.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const startIndex = (page - 1) * limit;
    const data = all.slice(startIndex, startIndex + limit);

    return {
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages,
        hasPrevPage: page > 1,
        hasNextPage: page < totalPages,
      },
    };
  },

  getClientById(id: number) {
    const client = store.clients.find(c => c.id === id || c.client_id === String(id));
    if (!client) return null;

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    const vtById = new Map<number, VisaType>();
    for (const vt of store.visa_types) vtById.set(vt.id, vt);

    const cfById = new Map<number, CustomField>();
    for (const cf of store.client_custom_fields) cfById.set(cf.id, cf);

    // Custom field values
    const customValues = store.client_custom_field_values
      .filter(v => v.client_id === client.id)
      .map(v => {
        const field = cfById.get(v.field_id);
        return {
          field_id: v.field_id,
          field_name: field?.field_name || '',
          field_label: field?.field_label || '',
          field_type: field?.field_type || 'text',
          field_value: v.field_value,
        };
      });

    // Applications with visa type details
    const appIdsSet = new Set<number>();
    const applications = store.visa_applications
      .filter(a => a.client_id === client.id)
      .map(a => {
        appIdsSet.add(a.id);
        const vt = vtById.get(a.visa_type_id);
        const assigned = a.assigned_user_id ? userById.get(a.assigned_user_id) : null;
        return {
          ...a,
          visa_type_name: vt?.name || 'Unknown',
          assigned_user_name: assigned?.name || null,
        };
      });

    this.cleanupStaleUpcomingTasks();

    // Tasks
    const tasks = store.tasks
      .filter(t => t.client_id === client.id)
      .map(t => {
        const assigned = t.assigned_user_id ? userById.get(t.assigned_user_id) : null;
        return {
          ...t,
          assigned_user_name: assigned?.name || null,
        };
      });

    // Comments
    const comments = store.comments
      .filter(c => c.client_id === client.id)
      .map(c => {
        const author = userById.get(c.user_id);
        return {
          ...c,
          user_name: author?.name || 'Staff',
          user_role: author?.role || 'staff',
        };
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    // Activity
    const activity = store.activity_logs
      .filter(l => (l.entity_type === 'CLIENT' && l.entity_id === client.id) ||
                   (l.entity_type === 'APPLICATION' && l.entity_id !== null && appIdsSet.has(l.entity_id)))
      .map(l => {
        const author = l.user_id ? userById.get(l.user_id) : null;
        return {
          ...l,
          user_name: author?.name || 'System',
        };
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    // Hotel Bookings for this client
    const hotelBookings = this.getHotelBookings({ clientId: client.id });

    // Follow-ups for this client
    const followUps = this.getFollowUps({ clientId: client.id });

    // Invoices for this client
    const invoices = this.getInvoices({ clientId: client.id });

    return {
      ...client,
      custom_values: customValues,
      applications,
      tasks,
      hotel_bookings: hotelBookings,
      follow_ups: followUps,
      invoices,
      comments,
      activity,
    };
  },

  checkDuplicate(passportNumber: string, fullName?: string) {
    const cleanPassport = passportNumber.trim().toUpperCase();
    const passportMatches = store.clients.filter(c => c.passport_number.trim().toUpperCase() === cleanPassport);
    
    let nameAndPassportMatches: Client[] = [];
    if (fullName) {
      const cleanName = fullName.trim().toLowerCase();
      nameAndPassportMatches = store.clients.filter(
        c => c.full_name.trim().toLowerCase() === cleanName && c.passport_number.trim().toUpperCase() === cleanPassport
      );
    }

    const duplicates = Array.from(new Set([...passportMatches, ...nameAndPassportMatches]));
    return {
      has_duplicate: duplicates.length > 0,
      matches: duplicates.map(d => ({
        id: d.id,
        client_id: d.client_id,
        full_name: d.full_name,
        passport_number: d.passport_number,
        country: d.country,
      })),
    };
  },

  getNextClientSerial(): { next_serial_number: number; next_client_id: string; last_serial_number: number } {
    let maxSerial = 0;

    for (const c of store.clients) {
      if (c.client_id) {
        const str = String(c.client_id).trim();
        // Check pure digits
        if (/^\d+$/.test(str)) {
          const num = parseInt(str, 10);
          if (!isNaN(num) && num > maxSerial) {
            maxSerial = num;
          }
        } else {
          // Extract trailing or embedded integer numbers from client_id (e.g. CL-000021 -> 21)
          const matches = str.match(/\d+/g);
          if (matches && matches.length > 0) {
            // Take the last group of digits in the ID
            const lastMatch = matches[matches.length - 1];
            const num = parseInt(lastMatch, 10);
            if (!isNaN(num) && num > maxSerial) {
              maxSerial = num;
            }
          }
        }
      }

      if (typeof c.id === 'number' && c.id > maxSerial) {
        maxSerial = Math.max(maxSerial, c.id);
      }
    }

    const nextSerial = maxSerial + 1;
    return {
      last_serial_number: maxSerial,
      next_serial_number: nextSerial,
      next_client_id: String(nextSerial),
    };
  },

  async createClient(data: {
    client_id?: string;
    full_name: string;
    passport_number: string;
    country: string;
    phone?: string;
    whatsapp?: string;
    email?: string;
    date_of_birth?: string;
    address?: string;
    occupation?: string;
    notes?: string;
    google_drive_url?: string;
    photo_url?: string;
    custom_fields?: Record<number, string>;
  }, userId = 1) {
    const nextInfo = this.getNextClientSerial();
    const clientId = data.client_id?.trim() ? data.client_id.trim() : nextInfo.next_client_id;
    const now = new Date().toISOString();
    const id = nextEntityId('clients', store.clients);

    const client: Client = {
      id,
      client_id: clientId,
      full_name: data.full_name.trim(),
      passport_number: data.passport_number.trim().toUpperCase(),
      country: data.country.trim(),
      phone: data.phone?.trim() || null,
      whatsapp: data.whatsapp?.trim() || null,
      email: data.email?.trim() || null,
      date_of_birth: data.date_of_birth || null,
      address: data.address?.trim() || null,
      occupation: data.occupation?.trim() || null,
      notes: data.notes?.trim() || null,
      google_drive_url: sanitizeSafeClientUrl(data.google_drive_url, false),
      photo_url: sanitizeSafeClientUrl(data.photo_url, true),
      created_at: now,
      updated_at: now,
    };

    store.clients.unshift(client);

    // Save custom fields
    const bulkCustomValues: Array<[number, number, string]> = [];
    if (data.custom_fields) {
      for (const [fieldIdStr, val] of Object.entries(data.custom_fields)) {
        const fieldId = parseInt(fieldIdStr, 10);
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          store.client_custom_field_values.push({
            id: nextEntityId('client_custom_field_values', store.client_custom_field_values),
            client_id: id,
            field_id: fieldId,
            field_value: String(val),
            created_at: now,
          });
          bulkCustomValues.push([id, fieldId, String(val)]);
        }
      }
    }

    await runMySQLWrite(async (activePool) => {
      const insertClient = () =>
        activePool.query(
          `INSERT INTO clients (id, client_id, full_name, passport_number, country, phone, whatsapp, email, date_of_birth, address, occupation, notes, google_drive_url, photo_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE
             client_id = VALUES(client_id), full_name = VALUES(full_name), passport_number = VALUES(passport_number),
             country = VALUES(country), phone = VALUES(phone), whatsapp = VALUES(whatsapp), email = VALUES(email),
             date_of_birth = VALUES(date_of_birth), address = VALUES(address), occupation = VALUES(occupation),
             notes = VALUES(notes), google_drive_url = VALUES(google_drive_url), photo_url = VALUES(photo_url), updated_at = NOW()`,
          [
            client.id,
            client.client_id,
            client.full_name,
            client.passport_number,
            client.country,
            client.phone,
            client.whatsapp,
            client.email,
            client.date_of_birth,
            client.address,
            client.occupation,
            client.notes,
            client.google_drive_url,
            client.photo_url,
          ]
        );

      try {
        await insertClient();
      } catch (err: any) {
        if (err?.code === 'ER_DATA_TOO_LONG') {
          await widenClientTextColumns(activePool);
          await insertClient();
        } else {
          throw err;
        }
      }

      if (bulkCustomValues.length > 0) {
        const placeholders = bulkCustomValues.map(() => '(?, ?, ?, NOW(), NOW())').join(', ');
        const flatParams = bulkCustomValues.flat();
        await activePool.query(
          `INSERT INTO client_custom_field_values (client_id, field_id, field_value, created_at, updated_at)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE field_value = VALUES(field_value), updated_at = NOW()`,
          flatParams
        );
      }
    }, { label: 'createClient' });

    saveStore(store);
    this.logActivity(userId, 'CREATE_CLIENT', 'CLIENT', id, `Registered new client ${client.full_name} (${client.client_id})`);
    return client;
  },

  async updateClient(id: number, data: Partial<Client> & { custom_fields?: Record<number, string> }, userId = 1) {
    const client = store.clients.find(c => c.id === id);
    if (!client) return null;

    if (data.client_id !== undefined && data.client_id.trim() !== '') client.client_id = data.client_id.trim();
    if (data.full_name !== undefined) client.full_name = data.full_name.trim();
    if (data.passport_number !== undefined) client.passport_number = data.passport_number.trim().toUpperCase();
    if (data.country !== undefined) client.country = data.country.trim();
    if (data.phone !== undefined) client.phone = data.phone ? data.phone.trim() : null;
    if (data.whatsapp !== undefined) client.whatsapp = data.whatsapp ? data.whatsapp.trim() : null;
    if (data.email !== undefined) client.email = data.email ? data.email.trim() : null;
    if (data.date_of_birth !== undefined) client.date_of_birth = data.date_of_birth || null;
    if (data.address !== undefined) client.address = data.address ? data.address.trim() : null;
    if (data.occupation !== undefined) client.occupation = data.occupation ? data.occupation.trim() : null;
    if (data.notes !== undefined) client.notes = data.notes ? data.notes.trim() : null;
    if (data.google_drive_url !== undefined) client.google_drive_url = sanitizeSafeClientUrl(data.google_drive_url, false);
    if (data.photo_url !== undefined) client.photo_url = sanitizeSafeClientUrl(data.photo_url, true);
    client.updated_at = new Date().toISOString();

    const upsertRows: Array<[number, number, string]> = [];
    const deleteFieldIds: number[] = [];
    if (data.custom_fields) {
      for (const [fieldIdStr, val] of Object.entries(data.custom_fields)) {
        const fieldId = parseInt(fieldIdStr, 10);
        const existing = store.client_custom_field_values.find(v => v.client_id === id && v.field_id === fieldId);
        if (existing) {
          existing.field_value = String(val);
        } else if (val !== undefined && val !== null && String(val).trim() !== '') {
          store.client_custom_field_values.push({
            id: nextEntityId('client_custom_field_values', store.client_custom_field_values),
            client_id: id,
            field_id: fieldId,
            field_value: String(val),
            created_at: new Date().toISOString(),
          });
        }

        if (val !== undefined && val !== null && String(val).trim() !== '') {
          upsertRows.push([id, fieldId, String(val)]);
        } else {
          deleteFieldIds.push(fieldId);
        }
      }
    }

    await runMySQLWrite(async (activePool) => {
      const executeClientUpdate = async () => {
        const [res]: any = await activePool.query(
          `UPDATE clients SET
            client_id = ?, full_name = ?, passport_number = ?, country = ?,
            phone = ?, whatsapp = ?, email = ?, date_of_birth = ?,
            address = ?, occupation = ?, notes = ?, google_drive_url = ?,
            photo_url = ?, updated_at = NOW()
           WHERE id = ?`,
          [
            client.client_id,
            client.full_name,
            client.passport_number,
            client.country,
            client.phone,
            client.whatsapp,
            client.email,
            client.date_of_birth,
            client.address,
            client.occupation,
            client.notes,
            client.google_drive_url,
            client.photo_url,
            id,
          ]
        );
        if (!res || res.affectedRows === 0) {
          await activePool.query(
            `INSERT INTO clients (id, client_id, full_name, passport_number, country, phone, whatsapp, email, date_of_birth, address, occupation, notes, google_drive_url, photo_url, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE
               client_id = VALUES(client_id), full_name = VALUES(full_name), passport_number = VALUES(passport_number),
               country = VALUES(country), phone = VALUES(phone), whatsapp = VALUES(whatsapp), email = VALUES(email),
               date_of_birth = VALUES(date_of_birth), address = VALUES(address), occupation = VALUES(occupation),
               notes = VALUES(notes), google_drive_url = VALUES(google_drive_url), photo_url = VALUES(photo_url), updated_at = NOW()`,
            [
              client.id,
              client.client_id,
              client.full_name,
              client.passport_number,
              client.country,
              client.phone,
              client.whatsapp,
              client.email,
              client.date_of_birth,
              client.address,
              client.occupation,
              client.notes,
              client.google_drive_url,
              client.photo_url,
            ]
          );
        }
      };

      try {
        await executeClientUpdate();
      } catch (err: any) {
        if (err?.code === 'ER_DATA_TOO_LONG') {
          await widenClientTextColumns(activePool);
          await executeClientUpdate();
        } else {
          throw err;
        }
      }

      if (upsertRows.length > 0) {
        const placeholders = upsertRows.map(() => '(?, ?, ?, NOW(), NOW())').join(', ');
        const flatParams = upsertRows.flat();
        await activePool.query(
          `INSERT INTO client_custom_field_values (client_id, field_id, field_value, created_at, updated_at)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE field_value = VALUES(field_value), updated_at = NOW()`,
          flatParams
        );
      }
      if (deleteFieldIds.length > 0) {
        await activePool.query(
          `DELETE FROM client_custom_field_values WHERE client_id = ? AND field_id IN (${deleteFieldIds.map(() => '?').join(',')})`,
          [id, ...deleteFieldIds]
        );
      }
    }, { label: 'updateClient' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_CLIENT', 'CLIENT', id, `Updated profile details for ${client.full_name}`);
    return client;
  },

  async deleteClient(id: number, userId = 1): Promise<boolean> {
    const idx = store.clients.findIndex(c => c.id === id);
    const client = idx !== -1 ? store.clients[idx] : null;
    if (idx === -1 && (!isConnectedToMySQL || !pool)) {
      return false;
    }

    // 1. Remove from in-memory / local JSON store immediately
    if (idx !== -1) {
      store.clients.splice(idx, 1);
    }
    store.client_custom_field_values = store.client_custom_field_values.filter(v => v.client_id !== id);
    const relatedAppIds = store.visa_applications.filter(a => a.client_id === id).map(a => a.id);
    store.visa_applications = store.visa_applications.filter(a => a.client_id !== id);
    store.tasks = store.tasks.filter(t => t.client_id !== id && !relatedAppIds.includes(t.application_id || 0));
    store.comments = store.comments.filter(c => c.client_id !== id && !relatedAppIds.includes(c.application_id || 0));
    store.hotel_bookings = (store.hotel_bookings || []).filter(b => b.client_id !== id);
    store.follow_ups = (store.follow_ups || []).filter(f => f.client_id !== id);
    const clientInvoiceIds = (store.invoices || []).filter(inv => inv.client_id === id).map(inv => inv.id);
    store.invoices = (store.invoices || []).filter(inv => inv.client_id !== id);
    store.invoice_items = (store.invoice_items || []).filter(it => !clientInvoiceIds.includes(it.invoice_id));
    store.application_status_history = store.application_status_history.filter(h => !relatedAppIds.includes(h.application_id));

    // 2. Execute MySQL deletion in durable write-through pipeline
    await runMySQLWrite(async () => {
      await deleteClientFromMySQL(id, client?.client_id);
    }, { label: 'deleteClient' });

    saveStore(store);

    const clientName = client?.full_name || 'Client';
    const clientCode = client?.client_id || `#${id}`;
    this.logActivity(userId, 'DELETE_CLIENT', 'CLIENT', id, `Deleted client profile ${clientName} (${clientCode})`);

    return true;
  },

  // Applications
  getApplications(filters?: { status?: string; visa_type_id?: number; staff_id?: number; search?: string }) {
    this.cleanupStaleUpcomingTasks();
    let list = [...store.visa_applications];

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const vtById = new Map<number, VisaType>();
    for (const vt of store.visa_types) vtById.set(vt.id, vt);

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    if (filters?.status) {
      list = list.filter(a => a.status === filters.status);
    }
    if (filters?.visa_type_id) {
      list = list.filter(a => a.visa_type_id === Number(filters.visa_type_id));
    }
    if (filters?.staff_id) {
      list = list.filter(a => a.assigned_user_id === Number(filters.staff_id));
    }
    if (filters?.search) {
      const q = filters.search.toLowerCase().trim();
      const qClean = q.replace(/^#/, '');
      list = list.filter(a => {
        const client = clientById.get(a.client_id);
        const vt = vtById.get(a.visa_type_id);
        return a.application_id.toLowerCase().includes(q) ||
          String(a.client_id) === qClean ||
          (client && (
            client.full_name.toLowerCase().includes(q) ||
            client.passport_number.toLowerCase().includes(q) ||
            String(client.client_id || '').toLowerCase().includes(qClean)
          )) ||
          (vt && vt.name.toLowerCase().includes(q));
      });
    }

    return list.map(app => {
      const client = clientById.get(app.client_id);
      const vt = vtById.get(app.visa_type_id);
      const staff = app.assigned_user_id ? userById.get(app.assigned_user_id) : null;
      let effectiveNotes = app.notes;
      if (!effectiveNotes && app.status === 'File Missing') {
        for (let i = store.application_status_history.length - 1; i >= 0; i--) {
          const h = store.application_status_history[i];
          if (
            h.application_id === app.id &&
            h.new_status === 'File Missing' &&
            h.notes &&
            !/^(Status changed from .+ to .+|Visa application created)$/i.test(h.notes.trim())
          ) {
            effectiveNotes = h.notes.trim();
            break;
          }
        }
      }
      return {
        ...app,
        notes: effectiveNotes,
        client_name: client?.full_name || 'Unknown',
        client_code: client?.client_id || '',
        passport_number: client?.passport_number || '',
        country: client?.country || '',
        google_drive_url: client?.google_drive_url || null,
        client_photo_url: client?.photo_url || null,
        visa_type_name: vt?.name || 'Unknown',
        assigned_user_name: staff?.name || 'Unassigned',
      };
    }).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  getApplicationsPaginated(options: {
    search?: string;
    status?: string;
    visa_type_id?: number;
    staff_id?: number;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 25));
    const all = this.getApplications({
      status: options.status,
      visa_type_id: options.visa_type_id,
      staff_id: options.staff_id,
      search: options.search,
    });

    const total = all.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const startIndex = (page - 1) * limit;
    const data = all.slice(startIndex, startIndex + limit);

    return {
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages,
        hasPrevPage: page > 1,
        hasNextPage: page < totalPages,
      },
    };
  },

  getApplicationById(id: number) {
    const app = store.visa_applications.find(a => a.id === id || a.application_id === String(id));
    if (!app) return null;

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    const client = store.clients.find(c => c.id === app.client_id);
    const vt = store.visa_types.find(v => v.id === app.visa_type_id);
    const staff = app.assigned_user_id ? userById.get(app.assigned_user_id) : null;

    const history = store.application_status_history
      .filter(h => h.application_id === app.id)
      .map(h => {
        const u = h.changed_by_user_id ? userById.get(h.changed_by_user_id) : null;
        return {
          ...h,
          user_name: u?.name || 'Staff',
        };
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    const tasks = store.tasks
      .filter(t => t.application_id === app.id)
      .map(t => {
        const assigned = t.assigned_user_id ? userById.get(t.assigned_user_id) : null;
        return {
          ...t,
          assigned_user_name: assigned?.name || null,
        };
      });

    return {
      ...app,
      client,
      client_name: client?.full_name || 'Unknown',
      client_code: client?.client_id || '',
      passport_number: client?.passport_number || '',
      country: client?.country || '',
      google_drive_url: client?.google_drive_url || null,
      client_photo_url: client?.photo_url || null,
      visa_type_name: vt?.name || 'Unknown',
      assigned_user_name: staff?.name || null,
      history,
      tasks,
    };
  },

  async createApplication(data: {
    client_id: number;
    visa_type_id: number;
    status?: string;
    delivery_date?: string;
    notes?: string;
    assigned_user_id?: number;
  }, userId = 1) {
    const id = nextEntityId('visa_applications', store.visa_applications);
    const appId = `APP-${String(id).padStart(6, '0')}`;
    const now = new Date().toISOString();
    const status = data.status || 'Upcoming';
    const deliveryDate = (status === 'Online Review Completed' || status === 'Pending Collection' || status === 'Upcoming') && data.delivery_date ? data.delivery_date : null;

    const validAssignedUserId = data.assigned_user_id && store.users.some(u => u.id === data.assigned_user_id) ? data.assigned_user_id : null;
    const validUserId = userId && store.users.some(u => u.id === userId) ? userId : 1;

    const app: VisaApplication = {
      id,
      application_id: appId,
      client_id: data.client_id,
      visa_type_id: data.visa_type_id,
      status,
      delivery_date: deliveryDate,
      notes: data.notes?.trim() || null,
      assigned_user_id: validAssignedUserId,
      created_at: now,
      updated_at: now,
    };

    store.visa_applications.unshift(app);

    // Initial status history
    const histId = nextEntityId('application_status_history', store.application_status_history);
    store.application_status_history.push({
      id: histId,
      application_id: id,
      old_status: null,
      new_status: status,
      delivery_date: app.delivery_date,
      changed_by_user_id: validUserId,
      notes: 'Visa application created',
      created_at: now,
    });

    const client = store.clients.find(c => c.id === data.client_id);
    const clientName = client?.full_name || 'Client';

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, app.client_id, app.id);
      await activePool.query(
        `INSERT INTO application_status_history (id, application_id, old_status, new_status, delivery_date, changed_by_user_id, notes, created_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'Visa application created', NOW())
         ON DUPLICATE KEY UPDATE new_status = VALUES(new_status)`,
        [histId, app.id, status, deliveryDate, resolveValidUserId(validUserId)]
      );
    }, { label: 'createApplication' });

    // If initial status requires a delivery date or has an optional Upcoming Client date, create linked calendar task
    if ((status === 'Online Review Completed' || status === 'Pending Collection') && app.delivery_date) {
      await this.syncDeliveryTask(app, clientName, validUserId);
    } else if (status === 'Upcoming' && app.delivery_date) {
      await this.syncUpcomingTask(app, clientName, validUserId);
    }

    saveStore(store);
    this.logActivity(validUserId, 'CREATE_APPLICATION', 'APPLICATION', id, `Created visa application ${app.application_id} for ${clientName}`);
    return this.getApplicationById(id) || app;
  },

  async updateApplicationStatus(
    id: number,
    newStatus: string,
    deliveryDate?: string | null,
    notes?: string,
    userId = 1,
    skipSaveAndLog = false,
    preserveAppNotes = false
  ) {
    const app = store.visa_applications.find(a => a.id === id);
    if (!app) return null;

    const oldStatus = app.status;
    app.status = newStatus;
    if (!preserveAppNotes && notes !== undefined) {
      app.notes = notes.trim() || null;
    }
    app.updated_at = new Date().toISOString();

    const client = store.clients.find(c => c.id === app.client_id);
    const clientName = client?.full_name || 'Client';

    const isPreparationOrReviewStatus =
      newStatus === 'Need to Prepare' ||
      newStatus === 'Prepared' ||
      newStatus === 'Under Review' ||
      newStatus === 'File Missing' ||
      newStatus === 'Modify';

    // Delivery / Upcoming date business logic
    if (newStatus === 'Pending Collection' || newStatus === 'Rejected') {
      if (deliveryDate) {
        app.delivery_date = deliveryDate;
      }
    } else if (newStatus === 'Online Review Completed' || newStatus === 'Upcoming') {
      if (deliveryDate !== undefined) {
        app.delivery_date = deliveryDate || null;
      }
    } else if (isPreparationOrReviewStatus) {
      app.delivery_date = null;
    }

    // Remove any "Upcoming Client - ..." task if status is no longer Upcoming or if Upcoming date was cleared,
    // and remove any auto-scheduled delivery/upcoming tasks when moving to Need to Prepare / Prepared / Under Review / File Missing / Modify
    // or when Online Review Completed has its delivery_date cleared
    if (newStatus !== 'Upcoming' || !app.delivery_date) {
      const removedTaskIds: number[] = [];
      store.tasks = store.tasks.filter(t => {
        const isUpcomingTask = /^Upcoming Client\s*-/i.test(t.title || '');
        const isLinkedAppOrClient =
          t.application_id === id ||
          (t.client_id === app.client_id && (t.application_id === null || t.application_id === id));
        if (isUpcomingTask && isLinkedAppOrClient) {
          removedTaskIds.push(t.id);
          return false;
        }
        if ((isPreparationOrReviewStatus || (newStatus === 'Online Review Completed' && !app.delivery_date)) && t.is_delivery_task === 1 && isLinkedAppOrClient) {
          removedTaskIds.push(t.id);
          return false;
        }
        return true;
      });

      await runMySQLWrite(async (activePool) => {
        await activePool.query(
          `DELETE FROM tasks WHERE (application_id = ? OR client_id = ?) AND title LIKE 'Upcoming Client%'`,
          [id, app.client_id]
        ).catch(() => {});
        if (isPreparationOrReviewStatus || (newStatus === 'Online Review Completed' && !app.delivery_date)) {
          await activePool.query(
            `DELETE FROM tasks WHERE application_id = ? AND is_delivery_task = 1`,
            [id]
          ).catch(() => {});
        }
        if (removedTaskIds.length > 0) {
          await activePool.query(
            `DELETE FROM tasks WHERE id IN (${removedTaskIds.map(() => '?').join(',')})`,
            removedTaskIds
          ).catch(() => {});
        }
      }, { label: 'updateApplicationStatusCleanupTasks' });
    }

    const histId = nextEntityId('application_status_history', store.application_status_history);
    const trimmedNotes = notes !== undefined ? notes.trim() : '';
    const historyNote = trimmedNotes ? trimmedNotes : `Status changed from ${oldStatus} to ${newStatus}`;
    const validChangedByUserId = resolveValidUserId(userId);

    // Record history
    store.application_status_history.push({
      id: histId,
      application_id: id,
      old_status: oldStatus,
      new_status: newStatus,
      delivery_date: app.delivery_date,
      changed_by_user_id: validChangedByUserId,
      notes: historyNote,
      created_at: new Date().toISOString(),
    });

    const notesToPersist = app.notes ?? null;
    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, app.client_id, id);
      await activePool.query(
        'UPDATE visa_applications SET status = ?, delivery_date = ?, notes = ?, updated_at = NOW() WHERE id = ?',
        [newStatus, app.delivery_date || null, notesToPersist, id]
      );
      const insertHistory = () =>
        activePool.query(
          `INSERT INTO application_status_history (id, application_id, old_status, new_status, delivery_date, changed_by_user_id, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
           ON DUPLICATE KEY UPDATE new_status = VALUES(new_status), notes = VALUES(notes)`,
          [histId, id, oldStatus, newStatus, app.delivery_date || null, validChangedByUserId, historyNote]
        );
      try {
        await insertHistory();
      } catch (err: any) {
        if (err?.code === 'ER_DATA_TOO_LONG') {
          await activePool.query('ALTER TABLE application_status_history MODIFY COLUMN notes TEXT DEFAULT NULL').catch(() => {});
          await insertHistory();
        } else {
          throw err;
        }
      }
      if (newStatus === 'Returned') {
        await activePool.query(
          `UPDATE tasks
           SET status = 'Completed', completed_at = NOW(), updated_at = NOW()
           WHERE (
               (application_id = ? AND (is_delivery_task = 1 OR title LIKE 'Delivery -%' OR title LIKE 'Pending Collection -%' OR title LIKE 'Rejected -%'))
               OR (application_id IS NULL AND client_id = ? AND (is_delivery_task = 1 OR title LIKE 'Delivery -%' OR title LIKE 'Pending Collection -%'))
             )
             AND (title IS NULL OR title NOT LIKE '[Follow-up]%')
             AND status != 'Completed'`,
          [id, app.client_id]
        );
      } else if (oldStatus === 'Returned') {
        await activePool.query(
          `UPDATE tasks
           SET status = 'Pending', completed_at = NULL, updated_at = NOW()
           WHERE (
               (application_id = ? AND (is_delivery_task = 1 OR title LIKE 'Delivery -%' OR title LIKE 'Pending Collection -%' OR title LIKE 'Rejected -%'))
               OR (application_id IS NULL AND client_id = ? AND (is_delivery_task = 1 OR title LIKE 'Delivery -%' OR title LIKE 'Pending Collection -%'))
             )
             AND (title IS NULL OR title NOT LIKE '[Follow-up]%')
             AND status = 'Completed'`,
          [id, app.client_id]
        );
      }
    }, { label: 'updateApplicationStatus' });

    // If status has a collection/delivery date or optional Upcoming Client date, create/update linked task
    if ((newStatus === 'Online Review Completed' || newStatus === 'Pending Collection' || newStatus === 'Rejected') && app.delivery_date) {
      await this.syncDeliveryTask(app, clientName, userId);
    } else if (newStatus === 'Upcoming' && app.delivery_date) {
      await this.syncUpcomingTask(app, clientName, userId);
    }

    const isAppDeliveryTask = (t: Task): boolean => {
      const isFollowUp =
        (t.title && t.title.startsWith('[Follow-up]')) ||
        (store.follow_ups && store.follow_ups.some(f => Number(f.task_id) === Number(t.id)));
      if (isFollowUp) return false;
      const isDeliveryLike =
        t.is_delivery_task === 1 ||
        /^(Delivery|Pending Collection|Rejected)\s*-/i.test(t.title || '');
      if (!isDeliveryLike) return false;
      if (t.application_id === id) return true;
      if (!t.application_id && t.client_id === app.client_id) return true;
      return false;
    };

    // If status is Returned, complete only pending collection/delivery tasks linked to this application
    if (newStatus === 'Returned') {
      store.tasks.forEach(t => {
        if (isAppDeliveryTask(t) && t.status !== 'Completed') {
          t.status = 'Completed';
          t.completed_at = new Date().toISOString();
          t.updated_at = new Date().toISOString();
        }
      });
    } else if (oldStatus === 'Returned') {
      store.tasks.forEach(t => {
        if (isAppDeliveryTask(t) && t.status === 'Completed') {
          t.status = 'Pending';
          t.completed_at = null;
          t.updated_at = new Date().toISOString();
        }
      });
    }

    if (!skipSaveAndLog) {
      saveStore(store);
      this.logActivity(
        userId,
        'STATUS_CHANGE',
        'APPLICATION',
        id,
        `Changed status of ${app.application_id} (${clientName}) to ${newStatus}`
      );
    }
    return app;
  },

  async batchUpdateApplicationStatus(
    applicationIds: number[],
    newStatus: string,
    deliveryDate?: string | null,
    notes?: string,
    userId = 1
  ) {
    if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
      return { success: false, updatedCount: 0, message: 'No applications specified.' };
    }

    let updatedCount = 0;
    const trimmedBatchNotes = notes?.trim();
    for (const appId of applicationIds) {
      const updated = await this.updateApplicationStatus(
        appId,
        newStatus,
        deliveryDate,
        trimmedBatchNotes ? trimmedBatchNotes : `Batch status update to ${newStatus}`,
        userId,
        true,
        !trimmedBatchNotes
      );
      if (updated) {
        updatedCount++;
      }
    }

    saveStore(store);
    this.logActivity(
      userId,
      'BATCH_UPDATE_STATUS',
      'APPLICATION',
      null,
      `Batch updated ${updatedCount} applications to status "${newStatus}"`
    );

    return { success: true, updatedCount, message: `Successfully updated ${updatedCount} applications.` };
  },

  async updateApplication(id: number, data: Partial<VisaApplication>, userId = 1) {
    const app = store.visa_applications.find(a => a.id === id);
    if (!app) return null;

    const client = store.clients.find(c => c.id === app.client_id);
    const clientName = client?.full_name || 'Client';

    const oldStatus = app.status;
    if (data.status !== undefined && data.status !== oldStatus) {
      app.status = data.status;
      if (data.status === 'Returned') {
        await runMySQLWrite(async (activePool) => {
          await activePool.query(
            `UPDATE tasks 
             SET status = 'Completed', completed_at = NOW(), updated_at = NOW() 
             WHERE (application_id = ? OR (client_id = ? AND (is_delivery_task = 1 OR title LIKE '%Delivery%' OR title LIKE '%Collection%'))) 
               AND title NOT LIKE '[Follow-up]%'
               AND status != 'Completed'`,
            [id, app.client_id]
          );
        }, { label: 'updateApplicationCompleteTasks' });

        store.tasks.forEach(t => {
          const isFollowUp = (t.title && t.title.startsWith('[Follow-up]')) || (store.follow_ups && store.follow_ups.some(f => Number(f.task_id) === Number(t.id)));
          if (
            !isFollowUp &&
            (t.application_id === id || (t.client_id === app.client_id && (t.is_delivery_task === 1 || t.title.toLowerCase().includes('delivery') || t.title.toLowerCase().includes('collection')))) &&
            t.status !== 'Completed'
          ) {
            t.status = 'Completed';
            t.completed_at = new Date().toISOString();
            t.updated_at = new Date().toISOString();
          }
        });
      } else if (oldStatus === 'Returned' && data.status !== 'Returned') {
        await runMySQLWrite(async (activePool) => {
          await activePool.query(
            `UPDATE tasks 
             SET status = 'Pending', completed_at = NULL, updated_at = NOW() 
             WHERE (application_id = ? OR (client_id = ? AND (is_delivery_task = 1 OR title LIKE '%Delivery%' OR title LIKE '%Collection%'))) 
               AND title NOT LIKE '[Follow-up]%'
               AND status = 'Completed'`,
            [id, app.client_id]
          );
        }, { label: 'updateApplicationReopenTasks' });

        store.tasks.forEach(t => {
          const isFollowUp = (t.title && t.title.startsWith('[Follow-up]')) || (store.follow_ups && store.follow_ups.some(f => Number(f.task_id) === Number(t.id)));
          if (
            !isFollowUp &&
            (t.application_id === id || (t.client_id === app.client_id && (t.is_delivery_task === 1 || t.title.toLowerCase().includes('delivery') || t.title.toLowerCase().includes('collection')))) &&
            t.status === 'Completed'
          ) {
            t.status = 'Pending';
            t.completed_at = null;
            t.updated_at = new Date().toISOString();
          }
        });
      }
    }

    const oldVisaTypeId = app.visa_type_id;
    if (data.visa_type_id !== undefined && Number(data.visa_type_id) > 0) {
      app.visa_type_id = Number(data.visa_type_id);
    }
    if (data.assigned_user_id !== undefined) app.assigned_user_id = data.assigned_user_id;
    if (data.notes !== undefined) app.notes = data.notes;

    const oldDeliveryDate = app.delivery_date;
    if (data.delivery_date !== undefined) {
      app.delivery_date = data.delivery_date;
    }

    const visaTypeChanged = data.visa_type_id !== undefined && Number(app.visa_type_id) !== Number(oldVisaTypeId);
    const statusChanged = data.status !== undefined && data.status !== oldStatus;
    const deliveryDateChanged = data.delivery_date !== undefined && app.delivery_date !== oldDeliveryDate;

    const isPreparationOrReviewStatus =
      app.status === 'Need to Prepare' ||
      app.status === 'Prepared' ||
      app.status === 'Under Review' ||
      app.status === 'File Missing' ||
      app.status === 'Modify';

    if (isPreparationOrReviewStatus) {
      app.delivery_date = null;
    }

    if (app.status !== 'Upcoming' || !app.delivery_date) {
      const removedTaskIds: number[] = [];
      store.tasks = store.tasks.filter(t => {
        const isUpcomingTask = /^Upcoming Client\s*-/i.test(t.title || '');
        const isLinkedAppOrClient =
          t.application_id === id ||
          (t.client_id === app.client_id && (t.application_id === null || t.application_id === id));
        if (isUpcomingTask && isLinkedAppOrClient) {
          removedTaskIds.push(t.id);
          return false;
        }
        if (isPreparationOrReviewStatus && t.is_delivery_task === 1 && isLinkedAppOrClient) {
          removedTaskIds.push(t.id);
          return false;
        }
        return true;
      });

      if (removedTaskIds.length > 0 || statusChanged) {
        await runMySQLWrite(async (activePool) => {
          await activePool.query(
            `DELETE FROM tasks WHERE (application_id = ? OR client_id = ?) AND title LIKE 'Upcoming Client%'`,
            [id, app.client_id]
          ).catch(() => {});
          if (isPreparationOrReviewStatus) {
            await activePool.query(
              `DELETE FROM tasks WHERE application_id = ? AND is_delivery_task = 1`,
              [id]
            ).catch(() => {});
          }
          if (removedTaskIds.length > 0) {
            await activePool.query(
              `DELETE FROM tasks WHERE id IN (${removedTaskIds.map(() => '?').join(',')})`,
              removedTaskIds
            ).catch(() => {});
          }
        }, { label: 'updateApplicationCleanupTasks' });
      }
    }

    if (app.delivery_date && (statusChanged || deliveryDateChanged)) {
      if (app.status === 'Upcoming') {
        await this.syncUpcomingTask(app, clientName, userId);
      } else if (
        app.status === 'Online Review Completed' ||
        app.status === 'Pending Collection' ||
        app.status === 'Rejected'
      ) {
        await this.syncDeliveryTask(app, clientName, userId);
      }
    }

    app.updated_at = new Date().toISOString();

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, app.client_id, id);
      const validAssignedUserId = resolveValidUserId(app.assigned_user_id);
      await activePool.query(
        `UPDATE visa_applications SET status = ?, visa_type_id = ?, assigned_user_id = ?, notes = ?, delivery_date = ?, updated_at = NOW() WHERE id = ?`,
        [app.status, app.visa_type_id, validAssignedUserId, app.notes || null, app.delivery_date || null, id]
      );
    }, { label: 'updateApplication' });

    saveStore(store);

    if (visaTypeChanged) {
      const oldVtName = store.visa_types.find(v => Number(v.id) === Number(oldVisaTypeId))?.name || `Type #${oldVisaTypeId}`;
      const newVtName = store.visa_types.find(v => Number(v.id) === Number(app.visa_type_id))?.name || `Type #${app.visa_type_id}`;
      this.logActivity(
        userId,
        'UPDATE_APPLICATION',
        'APPLICATION',
        id,
        `Changed visa type for ${app.application_id} (${clientName}) from "${oldVtName}" to "${newVtName}"`
      );
    } else {
      this.logActivity(userId, 'UPDATE_APPLICATION', 'APPLICATION', id, `Updated application ${app.application_id}`);
    }
    return this.getApplicationById(id) || app;
  },

  async syncUpcomingTask(app: VisaApplication, clientName: string, userId: number) {
    if (!app.delivery_date) return;
    const taskTitle = `Upcoming Client - ${clientName}`;
    const existingTask = store.tasks.find(
      t => t.application_id === app.id && t.is_delivery_task === 0 && /^Upcoming Client\s*-/i.test(t.title || '')
    );

    const validAssignedUserId = app.assigned_user_id && store.users.some(u => u.id === app.assigned_user_id)
      ? app.assigned_user_id
      : (userId && store.users.some(u => u.id === userId) ? userId : (store.users[0]?.id || null));

    if (existingTask) {
      existingTask.due_date = app.delivery_date;
      if (existingTask.status === 'Completed') {
        existingTask.status = 'Pending';
        existingTask.completed_at = null;
      }
      existingTask.updated_at = new Date().toISOString();
      if (validAssignedUserId) {
        existingTask.assigned_user_id = validAssignedUserId;
      }
      await runMySQLWrite(async (activePool) => {
        const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, app.client_id, app.id);
        const [res]: any = await activePool.query(
          'UPDATE tasks SET due_date = ?, status = ?, completed_at = ?, assigned_user_id = COALESCE(?, assigned_user_id), updated_at = NOW() WHERE id = ?',
          [app.delivery_date, existingTask.status, null, validAssignedUserId, existingTask.id]
        );
        if (!res || res.affectedRows === 0) {
          await activePool.query(
            `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NOW(), NOW())
             ON DUPLICATE KEY UPDATE due_date = VALUES(due_date), status = VALUES(status), updated_at = NOW()`,
            [existingTask.id, existingTask.title, existingTask.description, validClientId, validAppId, validAssignedUserId, app.delivery_date, existingTask.priority || 'Normal', existingTask.status]
          );
        }
      }, { label: 'syncUpcomingTaskUpdate' });
      this.logActivity(userId, 'UPDATE_TASK', 'TASK', existingTask.id, `Updated upcoming client date to ${app.delivery_date} for task "${existingTask.title}"`);
    } else {
      const taskId = nextEntityId('tasks', store.tasks);
      const taskDesc = `Upcoming client scheduled for ${clientName} (${app.application_id}).${app.notes ? ` Notes: ${app.notes}` : ''}`;
      const newTask: Task = {
        id: taskId,
        title: taskTitle,
        description: taskDesc,
        client_id: app.client_id,
        application_id: app.id,
        assigned_user_id: validAssignedUserId,
        due_date: app.delivery_date,
        priority: 'Normal',
        status: 'Pending',
        is_delivery_task: 0,
        completed_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      store.tasks.push(newTask);

      await runMySQLWrite(async (activePool) => {
        const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, app.client_id, app.id);
        await activePool.query(
          `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Normal', 'Pending', 0, NOW(), NOW())
           ON DUPLICATE KEY UPDATE due_date = VALUES(due_date), status = VALUES(status), updated_at = NOW()`,
          [
            taskId,
            taskTitle,
            taskDesc,
            validClientId,
            validAppId,
            validAssignedUserId,
            app.delivery_date,
          ]
        );
      }, { label: 'syncUpcomingTaskCreate' });

      this.logActivity(userId, 'CREATE_TASK', 'TASK', taskId, `Auto-created upcoming client task "${taskTitle}" on ${app.delivery_date}`);
    }
  },

  async syncDeliveryTask(app: VisaApplication, clientName: string, userId: number) {
    if (!app.delivery_date) return;
    const taskTitle = app.status === 'Pending Collection'
      ? `Pending Collection - ${clientName}`
      : app.status === 'Rejected'
      ? `Rejected - ${clientName}`
      : `Delivery - ${clientName}`;
    const taskDesc = `Scheduled passport/visa collection/delivery for ${clientName} (${app.application_id}). Status: ${app.status}.`;
    const existingTask =
      store.tasks.find(t => t.application_id === app.id && t.is_delivery_task === 1) ||
      store.tasks.find(
        t =>
          !t.application_id &&
          t.client_id === app.client_id &&
          (t.is_delivery_task === 1 || /^(Delivery|Pending Collection|Rejected)\s*-/i.test(t.title || ''))
      );

    const validAssignedUserId = app.assigned_user_id && store.users.some(u => u.id === app.assigned_user_id)
      ? app.assigned_user_id
      : (userId && store.users.some(u => u.id === userId) ? userId : (store.users[0]?.id || null));

    if (existingTask) {
      existingTask.title = taskTitle;
      existingTask.description = taskDesc;
      existingTask.due_date = app.delivery_date;
      existingTask.application_id = app.id;
      existingTask.is_delivery_task = 1;
      if (app.status !== 'Returned' && existingTask.status === 'Completed') {
        existingTask.status = 'Pending';
        existingTask.completed_at = null;
      }
      existingTask.updated_at = new Date().toISOString();
      if (validAssignedUserId) {
        existingTask.assigned_user_id = validAssignedUserId;
      }
      await runMySQLWrite(async (activePool) => {
        const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, app.client_id, app.id);
        const [res]: any = await activePool.query(
          'UPDATE tasks SET title = ?, description = ?, due_date = ?, application_id = COALESCE(?, application_id), is_delivery_task = 1, status = ?, completed_at = ?, assigned_user_id = COALESCE(?, assigned_user_id), updated_at = NOW() WHERE id = ?',
          [taskTitle, taskDesc, app.delivery_date, validAppId, existingTask.status, existingTask.completed_at ? new Date(existingTask.completed_at) : null, validAssignedUserId, existingTask.id]
        );
        if (!res || res.affectedRows === 0) {
          await activePool.query(
            `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'High', ?, 1, NOW(), NOW())
             ON DUPLICATE KEY UPDATE title = VALUES(title), description = VALUES(description), due_date = VALUES(due_date), status = VALUES(status), updated_at = NOW()`,
            [existingTask.id, taskTitle, taskDesc, validClientId, validAppId, validAssignedUserId, app.delivery_date, existingTask.status]
          );
        }
      }, { label: 'syncDeliveryTaskUpdate' });
      this.logActivity(userId, 'UPDATE_TASK', 'TASK', existingTask.id, `Updated task "${existingTask.title}" scheduled on ${app.delivery_date}`);
    } else {
      const taskId = nextEntityId('tasks', store.tasks);
      const newTask: Task = {
        id: taskId,
        title: taskTitle,
        description: taskDesc,
        client_id: app.client_id,
        application_id: app.id,
        assigned_user_id: validAssignedUserId,
        due_date: app.delivery_date,
        priority: 'High',
        status: 'Pending',
        is_delivery_task: 1,
        completed_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      store.tasks.push(newTask);

      await runMySQLWrite(async (activePool) => {
        const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, app.client_id, app.id);
        await activePool.query(
          `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'High', 'Pending', 1, NOW(), NOW())
           ON DUPLICATE KEY UPDATE title = VALUES(title), description = VALUES(description), due_date = VALUES(due_date), status = VALUES(status), updated_at = NOW()`,
          [
            taskId,
            taskTitle,
            taskDesc,
            validClientId,
            validAppId,
            validAssignedUserId,
            app.delivery_date,
          ]
        );
      }, { label: 'syncDeliveryTaskCreate' });

      this.logActivity(userId, 'CREATE_TASK', 'TASK', taskId, `Auto-created task "${taskTitle}" on ${app.delivery_date}`);
    }
  },

  async deleteApplication(id: number, userId = 1) {
    const idx = store.visa_applications.findIndex(a => Number(a.id) === Number(id));
    if (idx === -1) return false;
    const [app] = store.visa_applications.splice(idx, 1);

    // Remove comments linked to this application
    store.comments = store.comments.filter(c => Number(c.application_id) !== Number(id));
    // Remove status history linked to this application
    store.application_status_history = store.application_status_history.filter(h => Number(h.application_id) !== Number(id));
    // Remove tasks linked to this application
    store.tasks = store.tasks.filter(t => Number(t.application_id) !== Number(id));

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM application_status_history WHERE application_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM comments WHERE application_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM tasks WHERE application_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM visa_applications WHERE id = ?', [id]);
    }, { label: 'deleteApplication' });

    saveStore(store);

    this.logActivity(userId, 'DELETE_APPLICATION', 'APPLICATION', id, `Deleted visa application ${app.application_id}`);
    return true;
  },

  cleanupStaleUpcomingTasks() {
    if (lastUpcomingCleanupVersion === dataVersion) {
      return;
    }
    lastUpcomingCleanupVersion = dataVersion;

    let storeModified = false;
    const clearedAppIds: number[] = [];
    const removedTaskIds: number[] = [];

    const appById = new Map<number, VisaApplication>();
    const appsByClientId = new Map<number, VisaApplication[]>();
    for (const a of store.visa_applications) {
      const isPrepOrReview =
        a.status === 'Need to Prepare' ||
        a.status === 'Prepared' ||
        a.status === 'Under Review' ||
        a.status === 'File Missing' ||
        a.status === 'Modify';
      if (isPrepOrReview && a.delivery_date) {
        a.delivery_date = null;
        clearedAppIds.push(a.id);
        storeModified = true;
      }
      appById.set(a.id, a);
      const list = appsByClientId.get(a.client_id) || [];
      list.push(a);
      appsByClientId.set(a.client_id, list);
    }

    const reopenedTaskIds: number[] = [];

    store.tasks = store.tasks.filter(t => {
      const isUpcomingTask = /^Upcoming Client\s*-/i.test(t.title || '');
      if (!isUpcomingTask) return true;

      const linkedApp =
        (t.application_id ? appById.get(t.application_id) : undefined) ||
        (t.client_id ? (appsByClientId.get(t.client_id) || [])[0] : undefined);

      // Keep only if there is a linked application that is still 'Upcoming' and has a delivery_date
      if (!linkedApp || linkedApp.status !== 'Upcoming' || !linkedApp.delivery_date) {
        removedTaskIds.push(t.id);
        storeModified = true;
        return false;
      }

      // Upcoming Client tasks cannot be marked as Completed
      if (t.status === 'Completed') {
        t.status = 'Pending';
        t.completed_at = null;
        reopenedTaskIds.push(t.id);
        storeModified = true;
      }
      return true;
    });

    if (storeModified) {
      saveStore(store);
      void runMySQLWrite(async (activePool) => {
        if (clearedAppIds.length > 0) {
          await activePool.query(
            `UPDATE visa_applications SET delivery_date = NULL WHERE id IN (${clearedAppIds.map(() => '?').join(',')})`,
            clearedAppIds
          ).catch(() => {});
        }
        if (removedTaskIds.length > 0) {
          await activePool.query(
            `DELETE FROM tasks WHERE id IN (${removedTaskIds.map(() => '?').join(',')})`,
            removedTaskIds
          ).catch(() => {});
        }
        if (reopenedTaskIds.length > 0) {
          await activePool.query(
            `UPDATE tasks SET status = 'Pending', completed_at = NULL WHERE id IN (${reopenedTaskIds.map(() => '?').join(',')})`,
            reopenedTaskIds
          ).catch(() => {});
        }
      }, { fireAndForget: true, label: 'cleanupStaleUpcomingTasks' });
    }
  },

  // Tasks
  getTasks(filters?: { status?: string; priority?: string; user_id?: number; client_id?: number; due_date?: string }) {
    this.cleanupStaleUpcomingTasks();
    let list = [...store.tasks];
    if (filters?.status) list = list.filter(t => t.status === filters.status);
    if (filters?.priority) list = list.filter(t => t.priority === filters.priority);
    if (filters?.user_id) list = list.filter(t => t.assigned_user_id === Number(filters.user_id));
    if (filters?.client_id) list = list.filter(t => t.client_id === Number(filters.client_id));
    if (filters?.due_date) list = list.filter(t => t.due_date === filters.due_date);

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const appById = new Map<number, VisaApplication>();
    for (const a of store.visa_applications) appById.set(a.id, a);

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    return list.map(t => {
      const client = t.client_id ? clientById.get(t.client_id) : null;
      const isDeliveryLike = t.is_delivery_task === 1 || /^(Delivery|Pending Collection|Rejected)\s*-/i.test(t.title || '');
      const app =
        (t.application_id ? appById.get(t.application_id) : null) ||
        (isDeliveryLike && t.client_id
          ? store.visa_applications.find(
              a =>
                a.client_id === t.client_id &&
                (a.status === 'Pending Collection' ||
                  a.status === 'Online Review Completed' ||
                  a.status === 'Rejected')
            ) || store.visa_applications.find(a => a.client_id === t.client_id)
          : null);
      const user = t.assigned_user_id ? userById.get(t.assigned_user_id) : null;
      let resolvedTitle = t.title;
      if (isDeliveryLike && app) {
        const cName = client?.full_name || t.title.replace(/^(Delivery|Pending Collection|Rejected)\s*-\s*/i, '').trim() || 'Client';
        if (app.status === 'Pending Collection') {
          resolvedTitle = `Pending Collection - ${cName}`;
        } else if (app.status === 'Rejected') {
          resolvedTitle = `Rejected - ${cName}`;
        } else if (app.status === 'Online Review Completed') {
          resolvedTitle = `Delivery - ${cName}`;
        }
      }
      return {
        ...t,
        title: resolvedTitle,
        application_id: app?.id || t.application_id || null,
        client_name: client?.full_name || null,
        client_code: client?.client_id || null,
        passport_number: client?.passport_number || null,
        application_code: app?.application_id || null,
        assigned_user_name: user?.name || 'Unassigned',
      };
    }).sort((a, b) => new Date(a.due_date).getTime() - new Date(b.due_date).getTime());
  },

  getTaskById(id: number) {
    const t = store.tasks.find(item => Number(item.id) === Number(id));
    if (!t) return null;
    const client = t.client_id ? store.clients.find(c => c.id === t.client_id) : null;
    const isDeliveryLike = t.is_delivery_task === 1 || /^(Delivery|Pending Collection|Rejected)\s*-/i.test(t.title || '');
    const app =
      (t.application_id ? store.visa_applications.find(a => a.id === t.application_id) : null) ||
      (isDeliveryLike && t.client_id
        ? store.visa_applications.find(
            a =>
              a.client_id === t.client_id &&
              (a.status === 'Pending Collection' ||
                a.status === 'Online Review Completed' ||
                a.status === 'Rejected')
          ) || store.visa_applications.find(a => a.client_id === t.client_id)
        : null);
    const user = t.assigned_user_id ? store.users.find(u => u.id === t.assigned_user_id) : null;
    let resolvedTitle = t.title;
    if (isDeliveryLike && app) {
      const cName = client?.full_name || t.title.replace(/^(Delivery|Pending Collection|Rejected)\s*-\s*/i, '').trim() || 'Client';
      if (app.status === 'Pending Collection') {
        resolvedTitle = `Pending Collection - ${cName}`;
      } else if (app.status === 'Rejected') {
        resolvedTitle = `Rejected - ${cName}`;
      } else if (app.status === 'Online Review Completed') {
        resolvedTitle = `Delivery - ${cName}`;
      }
    }
    return {
      ...t,
      title: resolvedTitle,
      application_id: app?.id || t.application_id || null,
      client_name: client?.full_name || null,
      client_code: client?.client_id || null,
      passport_number: client?.passport_number || null,
      application_code: app?.application_id || null,
      assigned_user_name: user?.name || 'Unassigned',
    };
  },

  async createTask(data: {
    title: string;
    description?: string;
    client_id?: number | null;
    application_id?: number | null;
    assigned_user_id?: number | null;
    due_date: string;
    priority?: 'Low' | 'Normal' | 'High' | 'Urgent';
  }, userId = 1) {
    const id = nextEntityId('tasks', store.tasks);
    const now = new Date().toISOString();
    const validAssignedUserId = data.assigned_user_id && store.users.some(u => u.id === data.assigned_user_id) ? data.assigned_user_id : null;

    const task: Task = {
      id,
      title: data.title.trim(),
      description: data.description?.trim() || null,
      client_id: data.client_id || null,
      application_id: data.application_id || null,
      assigned_user_id: validAssignedUserId,
      due_date: data.due_date,
      priority: data.priority || 'Normal',
      status: 'Pending',
      is_delivery_task: 0,
      completed_at: null,
      created_at: now,
      updated_at: now,
    };
    store.tasks.push(task);
    await runMySQLWrite(async (activePool) => {
      const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, task.client_id, task.application_id);
      await activePool.query(
        `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', 0, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           title = VALUES(title), description = VALUES(description), due_date = VALUES(due_date),
           priority = VALUES(priority), status = VALUES(status), updated_at = NOW()`,
        [
          task.id,
          task.title,
          task.description,
          validClientId,
          validAppId,
          task.assigned_user_id,
          task.due_date,
          task.priority,
        ]
      );
    }, { label: 'createTask' });

    saveStore(store);
    this.logActivity(userId, 'CREATE_TASK', 'TASK', id, `Created task: ${task.title}`);
    return task;
  },

  async updateTask(id: number, data: Partial<Task>, userId = 1) {
    const task = store.tasks.find(t => Number(t.id) === Number(id));
    if (!task) return null;

    if (data.title !== undefined) task.title = data.title.trim();
    if (data.description !== undefined) task.description = data.description?.trim() || null;
    if (data.client_id !== undefined) task.client_id = data.client_id;
    if (data.application_id !== undefined) task.application_id = data.application_id;
    if (data.assigned_user_id !== undefined) {
      task.assigned_user_id = data.assigned_user_id && store.users.some(u => u.id === data.assigned_user_id)
        ? data.assigned_user_id
        : null;
    }
    if (data.due_date !== undefined) task.due_date = data.due_date;
    if (data.priority !== undefined) task.priority = data.priority;
    const wasCompleted = task.status === 'Completed';
    const isUpcomingClientTask = /^Upcoming Client\s*-/i.test(task.title || '');
    if (isUpcomingClientTask) {
      task.status = 'Pending';
      task.completed_at = null;
    } else if (data.status !== undefined) {
      task.status = data.status;
      task.completed_at = data.status === 'Completed' ? new Date().toISOString() : null;
    }
    task.updated_at = new Date().toISOString();

    const isFollowUpTask = (task.title && task.title.startsWith('[Follow-up]')) || (store.follow_ups && store.follow_ups.some(f => Number(f.task_id) === Number(task.id)));
    const isDeliveryOrCollection = !isFollowUpTask && (
      task.is_delivery_task === 1 ||
      (task.application_id && (/delivery/i.test(task.title || '') || /collection/i.test(task.title || ''))) ||
      (/^Delivery\s*-/i.test(task.title || ''))
    );

    if (isDeliveryOrCollection && data.status === 'Completed' && !wasCompleted) {
      let appId = task.application_id;
      if (!appId && task.client_id) {
        const activeApp = store.visa_applications.find(a => Number(a.client_id) === Number(task.client_id) && (a.status === 'Pending Collection' || a.delivery_date));
        if (activeApp) appId = activeApp.id;
      }
      if (appId) {
        try {
          await this.updateApplicationStatus(appId, 'Returned', undefined, 'Collection task completed.', userId, true, true);
        } catch (err: any) {
          console.error('[MySQL] Error auto-updating application to Returned on task complete:', err.message);
        }
      }
    } else if (isDeliveryOrCollection && data.status === 'Pending' && wasCompleted) {
      let appId = task.application_id;
      if (!appId && task.client_id) {
        const returnedApp = store.visa_applications.find(a => Number(a.client_id) === Number(task.client_id) && a.status === 'Returned');
        if (returnedApp) appId = returnedApp.id;
      }
      if (appId) {
        const app = store.visa_applications.find(a => a.id === appId);
        if (app && app.status === 'Returned') {
          const history = (store.application_status_history || [])
            .filter(h => h.application_id === appId)
            .sort((a, b) => (b.id || 0) - (a.id || 0));
          const returnedEntry = history.find(h => h.new_status === 'Returned');
          const previousStatus = (returnedEntry && returnedEntry.old_status && returnedEntry.old_status !== 'Returned')
            ? returnedEntry.old_status
            : 'Pending Collection';

          try {
            await this.updateApplicationStatus(appId, previousStatus, undefined, 'Reverted status from Returned because collection task was marked uncompleted.', userId, true, true);
          } catch (err: any) {
            console.error('[MySQL] Error reverting application status on task uncomplete:', err.message);
          }
        }
      }
    }

    // Synchronize linked follow-up if this task was created from a follow-up
    const linkedFollowUp = (store.follow_ups || []).find(f => Number(f.task_id) === Number(id));
    if (linkedFollowUp) {
      if (data.status !== undefined) {
        linkedFollowUp.status = data.status === 'Completed' ? 'Completed' : 'Pending';
        linkedFollowUp.completed_at = data.status === 'Completed' ? (linkedFollowUp.completed_at || new Date().toISOString()) : null;
      }
      if (data.due_date !== undefined) {
        linkedFollowUp.due_date = data.due_date;
      }
      if (data.priority !== undefined) {
        linkedFollowUp.priority = data.priority;
      }
      linkedFollowUp.updated_at = new Date().toISOString();
    }

    await runMySQLWrite(async (activePool) => {
      const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, task.client_id, task.application_id);
      const validAssignedUserId = resolveValidUserId(task.assigned_user_id);
      const [res]: any = await activePool.query(
        `UPDATE tasks SET
          title = ?, description = ?, client_id = ?, application_id = ?,
          assigned_user_id = ?, due_date = ?, priority = ?, status = ?,
          completed_at = ?, updated_at = NOW()
         WHERE id = ?`,
        [
          task.title,
          task.description,
          validClientId,
          validAppId,
          validAssignedUserId,
          task.due_date,
          task.priority,
          task.status,
          task.completed_at ? new Date(task.completed_at) : null,
          id,
        ]
      );
      if (!res || res.affectedRows === 0) {
        await activePool.query(
          `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE
             title = VALUES(title), description = VALUES(description), due_date = VALUES(due_date),
             priority = VALUES(priority), status = VALUES(status), completed_at = VALUES(completed_at), updated_at = NOW()`,
          [
            task.id,
            task.title,
            task.description,
            validClientId,
            validAppId,
            validAssignedUserId,
            task.due_date,
            task.priority,
            task.status,
            task.is_delivery_task || 0,
            task.completed_at ? new Date(task.completed_at) : null,
          ]
        );
      }

      if (linkedFollowUp) {
        await activePool.query(
          `UPDATE follow_ups SET status = ?, due_date = ?, priority = ?, completed_at = ?, updated_at = NOW() WHERE id = ?`,
          [
            linkedFollowUp.status,
            linkedFollowUp.due_date,
            linkedFollowUp.priority,
            linkedFollowUp.completed_at ? new Date(linkedFollowUp.completed_at) : null,
            linkedFollowUp.id,
          ]
        ).catch(() => {});
      }
    }, { label: 'updateTask' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_TASK', 'TASK', id, `Updated task: ${task.title} (${task.status})`);
    return task;
  },

  async deleteTask(id: number, userId = 1) {
    const idx = store.tasks.findIndex(t => Number(t.id) === Number(id));
    const task = idx !== -1 ? store.tasks[idx] : null;

    if (idx !== -1) {
      store.tasks.splice(idx, 1);
    }

    const isDeliveryOrUpcomingTask = Boolean(
      task &&
      !(task.title && task.title.startsWith('[Follow-up]')) &&
      !(store.follow_ups && store.follow_ups.some(f => Number(f.task_id) === Number(task.id))) &&
      (task.is_delivery_task === 1 || /^(Delivery|Pending Collection|Rejected|Upcoming Client)\s*-/i.test(task.title || ''))
    );

    if (task) {
      if (isDeliveryOrUpcomingTask) {
        if (task.application_id) {
          const app = store.visa_applications.find(a => a.id === task.application_id);
          if (app) {
            app.delivery_date = null;
          }
        } else if (task.client_id) {
          const apps = store.visa_applications.filter(a => a.client_id === task.client_id && a.delivery_date);
          apps.forEach(app => {
            app.delivery_date = null;
          });
        }
      }

      if (store.hotel_bookings) {
        store.hotel_bookings.forEach(b => {
          if (Number(b.checkout_task_id) === Number(id)) {
            b.checkout_task_id = null;
          }
        });
      }

      if (store.follow_ups) {
        store.follow_ups.forEach(f => {
          if (Number(f.task_id) === Number(id)) {
            f.task_id = null;
          }
        });
      }
    }

    await runMySQLWrite(async (activePool) => {
      if (task && isDeliveryOrUpcomingTask) {
        if (task.application_id) {
          await activePool.query('UPDATE visa_applications SET delivery_date = NULL WHERE id = ?', [task.application_id]).catch(() => {});
        } else if (task.client_id) {
          await activePool.query('UPDATE visa_applications SET delivery_date = NULL WHERE client_id = ?', [task.client_id]).catch(() => {});
        }
      }
      await activePool.query('UPDATE hotel_bookings SET checkout_task_id = NULL WHERE checkout_task_id = ?', [id]).catch(() => {});
      await activePool.query('UPDATE follow_ups SET task_id = NULL WHERE task_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM tasks WHERE id = ?', [id]);
    }, { label: 'deleteTask' });

    saveStore(store);

    if (task) {
      this.logActivity(userId, 'DELETE_TASK', 'TASK', id, `Deleted task: ${task.title}`);
    }
    return true;
  },

  // Comments
  getComments(clientId: number, applicationId?: number) {
    let list = store.comments.filter(c => c.client_id === clientId);
    if (applicationId) {
      list = list.filter(c => c.application_id === applicationId);
    }
    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    return list.map(c => {
      const u = userById.get(c.user_id);
      return {
        ...c,
        user_name: u?.name || 'Staff',
        user_role: u?.role || 'staff',
      };
    }).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  async createComment(data: { client_id: number; application_id?: number | null; user_id: number; message: string }) {
    const id = nextEntityId('comments', store.comments);
    const now = new Date().toISOString();

    const comment: Comment = {
      id,
      client_id: data.client_id,
      application_id: data.application_id || null,
      user_id: data.user_id,
      message: data.message.trim(),
      created_at: now,
    };
    store.comments.push(comment);
    await runMySQLWrite(async (activePool) => {
      const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, comment.client_id, comment.application_id);
      const validCommentUserId = resolveValidUserId(comment.user_id) || store.users[0]?.id || 1;
      await activePool.query(
        `INSERT INTO comments (id, client_id, application_id, user_id, message, created_at)
         VALUES (?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE message = VALUES(message)`,
        [comment.id, validClientId, validAppId, validCommentUserId, comment.message]
      );
    }, { label: 'createComment' });

    saveStore(store);
    const author = store.users.find(u => u.id === data.user_id);
    this.logActivity(data.user_id, 'ADD_COMMENT', 'CLIENT', data.client_id, `Internal note added by ${author?.name || 'Staff'}`);
    return {
      ...comment,
      user_name: author?.name || 'Staff',
      user_role: author?.role || 'staff',
    };
  },

  getCommentById(id: number) {
    return store.comments.find(c => Number(c.id) === Number(id)) || null;
  },

  async updateComment(id: number, message: string, userId = 1) {
    const comment = store.comments.find(c => Number(c.id) === Number(id));
    if (!comment) return null;

    const trimmed = message.trim();
    if (!trimmed) {
      throw new Error('Comment message cannot be empty');
    }

    comment.message = trimmed;

    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        'UPDATE comments SET message = ? WHERE id = ?',
        [comment.message, comment.id]
      );
      if (!res || res.affectedRows === 0) {
        const { validClientId, validAppId } = await ensureClientAndAppInMySQL(activePool, comment.client_id, comment.application_id);
        const validCommentUserId = resolveValidUserId(comment.user_id) || store.users[0]?.id || 1;
        await activePool.query(
          `INSERT INTO comments (id, client_id, application_id, user_id, message, created_at)
           VALUES (?, ?, ?, ?, ?, NOW())
           ON DUPLICATE KEY UPDATE message = VALUES(message)`,
          [comment.id, validClientId, validAppId, validCommentUserId, comment.message]
        );
      }
    }, { label: 'updateComment' });

    saveStore(store);
    const author = store.users.find(u => u.id === comment.user_id);
    const editor = store.users.find(u => u.id === userId);
    this.logActivity(
      userId,
      'UPDATE_COMMENT',
      'CLIENT',
      comment.client_id,
      `Internal note edited by ${editor?.name || 'Staff'}`
    );

    return {
      ...comment,
      user_name: author?.name || 'Staff',
      user_role: author?.role || 'staff',
    };
  },

  async deleteComment(id: number, userId = 1) {
    const idx = store.comments.findIndex(c => Number(c.id) === Number(id));
    if (idx === -1) return false;

    const [deleted] = store.comments.splice(idx, 1);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM comments WHERE id = ?', [deleted.id]);
    }, { label: 'deleteComment' });

    saveStore(store);

    const actor = store.users.find(u => u.id === userId);
    this.logActivity(
      userId,
      'DELETE_COMMENT',
      'CLIENT',
      deleted.client_id,
      `Internal note deleted by ${actor?.name || 'Staff'}`
    );
    return true;
  },

  // Custom Fields
  getCustomFields(activeOnly = false) {
    let list = [...store.client_custom_fields];
    if (activeOnly) {
      list = list.filter(f => f.is_active === 1);
    }
    return list.sort((a, b) => a.display_order - b.display_order);
  },

  async createCustomField(data: {
    field_name: string;
    field_label: string;
    field_type: 'text' | 'long_text' | 'number' | 'date' | 'dropdown' | 'checkbox';
    field_options?: string;
    is_required?: number;
    display_order?: number;
  }, userId = 1) {
    const id = nextEntityId('client_custom_fields', store.client_custom_fields);
    const cleanName = data.field_name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const field: CustomField = {
      id,
      field_name: cleanName,
      field_label: data.field_label.trim(),
      field_type: data.field_type,
      field_options: data.field_options?.trim() || null,
      is_required: data.is_required || 0,
      is_active: 1,
      display_order: data.display_order || store.client_custom_fields.length + 1,
      created_at: new Date().toISOString(),
    };

    store.client_custom_fields.push(field);
    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO client_custom_fields (id, field_name, field_label, field_type, field_options, is_required, is_active, display_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           field_label = VALUES(field_label), field_type = VALUES(field_type),
           field_options = VALUES(field_options), is_required = VALUES(is_required),
           display_order = VALUES(display_order), updated_at = NOW()`,
        [field.id, field.field_name, field.field_label, field.field_type, field.field_options, field.is_required, field.display_order]
      );
    }, { label: 'createCustomField' });

    saveStore(store);
    this.logActivity(userId, 'CREATE_CUSTOM_FIELD', 'SETTINGS', field.id, `Added custom client field "${field.field_label}"`);
    return field;
  },

  async updateCustomField(id: number, data: Partial<CustomField>, userId = 1) {
    const field = store.client_custom_fields.find(f => f.id === id);
    if (!field) return null;
    if (data.field_label !== undefined) field.field_label = data.field_label.trim();
    if (data.field_type !== undefined) field.field_type = data.field_type;
    if (data.field_options !== undefined) field.field_options = data.field_options?.trim() || null;
    if (data.is_required !== undefined) field.is_required = data.is_required;
    if (data.is_active !== undefined) field.is_active = data.is_active;
    if (data.display_order !== undefined) field.display_order = data.display_order;

    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        `UPDATE client_custom_fields SET field_label = ?, field_type = ?, field_options = ?, is_required = ?, is_active = ?, display_order = ?, updated_at = NOW() WHERE id = ?`,
        [field.field_label, field.field_type, field.field_options, field.is_required, field.is_active, field.display_order, id]
      );
      if (!res || res.affectedRows === 0) {
        await activePool.query(
          `INSERT INTO client_custom_fields (id, field_name, field_label, field_type, field_options, is_required, is_active, display_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE field_label = VALUES(field_label), field_type = VALUES(field_type), field_options = VALUES(field_options), is_required = VALUES(is_required), is_active = VALUES(is_active), display_order = VALUES(display_order), updated_at = NOW()`,
          [field.id, field.field_name, field.field_label, field.field_type, field.field_options, field.is_required, field.is_active, field.display_order]
        );
      }
    }, { label: 'updateCustomField' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_CUSTOM_FIELD', 'SETTINGS', id, `Updated custom field "${field.field_label}"`);
    return field;
  },

  async deleteCustomField(id: number, userId = 1) {
    const idx = store.client_custom_fields.findIndex(f => f.id === id);
    if (idx === -1) return false;
    const [field] = store.client_custom_fields.splice(idx, 1);
    store.client_custom_field_values = store.client_custom_field_values.filter(v => v.field_id !== id);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM client_custom_field_values WHERE field_id = ?', [id]);
      await activePool.query('DELETE FROM client_custom_fields WHERE id = ?', [id]);
    }, { label: 'deleteCustomField' });

    saveStore(store);
    this.logActivity(userId, 'DELETE_CUSTOM_FIELD', 'SETTINGS', id, `Deleted custom field "${field.field_label}"`);
    return true;
  },

  // Client Email Text Templates
  getEmailTemplates(activeOnly = false) {
    if (!Array.isArray(store.client_email_templates)) {
      store.client_email_templates = [];
    }
    let list = [...store.client_email_templates];
    if (activeOnly) {
      list = list.filter(t => Number(t.is_active) === 1);
    }
    return list.sort((a, b) => (a.display_order ?? a.id) - (b.display_order ?? b.id) || a.id - b.id);
  },

  async createEmailTemplate(
    data: {
      name: string;
      category?: string;
      subject?: string;
      body: string;
      is_active?: number;
      display_order?: number;
    },
    userId = 1
  ) {
    if (!Array.isArray(store.client_email_templates)) {
      store.client_email_templates = [];
    }
    const id = nextEntityId('client_email_templates', store.client_email_templates);
    const maxOrder = store.client_email_templates.reduce((m, t) => Math.max(m, Number(t.display_order || 0)), 0);
    const now = new Date().toISOString();
    const tpl: ClientEmailTemplate = {
      id,
      name: data.name.trim().slice(0, 150),
      category: (data.category || 'General').trim().slice(0, 60) || 'General',
      subject: (data.subject || '').trim().slice(0, 255),
      body: data.body.slice(0, 50000),
      is_active: data.is_active !== undefined ? (Number(data.is_active) ? 1 : 0) : 1,
      display_order: data.display_order !== undefined ? Number(data.display_order) : maxOrder + 1,
      created_at: now,
      updated_at: now,
    };

    store.client_email_templates.push(tpl);

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO client_email_templates (id, name, category, subject, body, is_active, display_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           name = VALUES(name), category = VALUES(category), subject = VALUES(subject),
           body = VALUES(body), is_active = VALUES(is_active), display_order = VALUES(display_order), updated_at = NOW()`,
        [tpl.id, tpl.name, tpl.category, tpl.subject, tpl.body, tpl.is_active, tpl.display_order]
      );
    }, { label: 'createEmailTemplate' });

    saveStore(store);
    this.logActivity(userId, 'CREATE_EMAIL_TEMPLATE', 'SETTINGS', tpl.id, `Created client email template "${tpl.name}"`);
    return tpl;
  },

  async updateEmailTemplate(id: number, data: Partial<ClientEmailTemplate>, userId = 1) {
    if (!Array.isArray(store.client_email_templates)) return null;
    const tpl = store.client_email_templates.find(t => Number(t.id) === Number(id));
    if (!tpl) return null;

    if (data.name !== undefined) tpl.name = String(data.name).trim().slice(0, 150);
    if (data.category !== undefined) tpl.category = String(data.category).trim().slice(0, 60) || 'General';
    if (data.subject !== undefined) tpl.subject = String(data.subject).trim().slice(0, 255);
    if (data.body !== undefined) tpl.body = String(data.body).slice(0, 50000);
    if (data.is_active !== undefined) tpl.is_active = Number(data.is_active) ? 1 : 0;
    if (data.display_order !== undefined) tpl.display_order = Number(data.display_order);
    tpl.updated_at = new Date().toISOString();

    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        `UPDATE client_email_templates
         SET name = ?, category = ?, subject = ?, body = ?, is_active = ?, display_order = ?, updated_at = NOW()
         WHERE id = ?`,
        [tpl.name, tpl.category, tpl.subject, tpl.body, tpl.is_active, tpl.display_order, tpl.id]
      );
      if (!res || res.affectedRows === 0) {
        await activePool.query(
          `INSERT INTO client_email_templates (id, name, category, subject, body, is_active, display_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE
             name = VALUES(name), category = VALUES(category), subject = VALUES(subject),
             body = VALUES(body), is_active = VALUES(is_active), display_order = VALUES(display_order), updated_at = NOW()`,
          [tpl.id, tpl.name, tpl.category, tpl.subject, tpl.body, tpl.is_active, tpl.display_order]
        );
      }
    }, { label: 'updateEmailTemplate' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_EMAIL_TEMPLATE', 'SETTINGS', tpl.id, `Updated client email template "${tpl.name}"`);
    return tpl;
  },

  async deleteEmailTemplate(id: number, userId = 1) {
    if (!Array.isArray(store.client_email_templates)) return false;
    const idx = store.client_email_templates.findIndex(t => Number(t.id) === Number(id));
    if (idx === -1) return false;
    const [removed] = store.client_email_templates.splice(idx, 1);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM client_email_templates WHERE id = ?', [id]);
    }, { label: 'deleteEmailTemplate' });

    saveStore(store);
    this.logActivity(userId, 'DELETE_EMAIL_TEMPLATE', 'SETTINGS', id, `Deleted client email template "${removed.name}"`);
    return true;
  },

  // Visa Types
  getVisaTypes(activeOnly = false) {
    let list = [...store.visa_types];
    if (activeOnly) {
      list = list.filter(v => v.is_active === 1);
    }
    return list.sort(
      (a, b) =>
        (a.display_order ?? a.id) - (b.display_order ?? b.id) ||
        a.id - b.id
    );
  },

  async createVisaType(data: { name: string; description?: string }, userId = 1) {
    const id = nextEntityId('visa_types', store.visa_types);
    const maxOrder = store.visa_types.reduce((max, v) => Math.max(max, Number(v.display_order || 0)), 0);
    const vt: VisaType = {
      id,
      name: data.name.trim(),
      description: data.description?.trim() || null,
      is_active: 1,
      display_order: maxOrder + 1,
      created_at: new Date().toISOString(),
    };

    store.visa_types.push(vt);

    await runMySQLWrite(async (activePool) => {
      try {
        await activePool.query(
          `INSERT INTO visa_types (id, name, description, is_active, display_order, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), display_order = VALUES(display_order), updated_at = NOW()`,
          [vt.id, vt.name, vt.description, vt.display_order]
        );
      } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR') {
          await activePool.query('ALTER TABLE visa_types ADD COLUMN display_order INT NOT NULL DEFAULT 0').catch(() => {});
          await activePool.query(
            `INSERT INTO visa_types (id, name, description, is_active, display_order, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), display_order = VALUES(display_order), updated_at = NOW()`,
            [vt.id, vt.name, vt.description, vt.display_order]
          );
        } else {
          throw err;
        }
      }
    }, { label: 'createVisaType' });

    saveStore(store, true);
    this.logActivity(userId, 'CREATE_VISA_TYPE', 'SETTINGS', vt.id, `Added visa type "${vt.name}"`);
    return vt;
  },

  async updateVisaType(id: number, data: Partial<VisaType>, userId = 1) {
    const vt = store.visa_types.find(v => v.id === id);
    if (!vt) return null;
    if (data.name !== undefined) vt.name = data.name.trim();
    if (data.description !== undefined) vt.description = data.description ? data.description.trim() : null;
    if (data.is_active !== undefined) vt.is_active = Number(data.is_active);
    if (data.display_order !== undefined) vt.display_order = Number(data.display_order);

    await runMySQLWrite(async (activePool) => {
      const doUpdate = async () => {
        const [res]: any = await activePool.query(
          'UPDATE visa_types SET name = ?, description = ?, is_active = ?, display_order = ?, updated_at = NOW() WHERE id = ?',
          [vt.name, vt.description, vt.is_active, vt.display_order ?? vt.id, id]
        );
        if (!res || res.affectedRows === 0) {
          await activePool.query(
            `INSERT INTO visa_types (id, name, description, is_active, display_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), is_active = VALUES(is_active), display_order = VALUES(display_order), updated_at = NOW()`,
            [vt.id, vt.name, vt.description, vt.is_active, vt.display_order ?? vt.id]
          );
        }
      };
      try {
        await doUpdate();
      } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR') {
          await activePool.query('ALTER TABLE visa_types ADD COLUMN display_order INT NOT NULL DEFAULT 0').catch(() => {});
          await doUpdate();
        } else {
          throw err;
        }
      }
    }, { label: 'updateVisaType' });

    saveStore(store, true);
    this.logActivity(userId, 'UPDATE_VISA_TYPE', 'SETTINGS', id, `Updated visa type "${vt.name}"`);
    return vt;
  },

  async reorderVisaTypes(orderedIds: number[], userId = 1) {
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return this.getVisaTypes(false);
    }

    const orderMap = new Map<number, number>();
    orderedIds.forEach((rawId, idx) => {
      orderMap.set(Number(rawId), idx + 1);
    });

    let fallbackOrder = orderedIds.length + 1;
    for (const vt of store.visa_types) {
      if (orderMap.has(Number(vt.id))) {
        vt.display_order = orderMap.get(Number(vt.id))!;
      } else {
        vt.display_order = fallbackOrder++;
      }
    }

    store.visa_types.sort(
      (a, b) =>
        (a.display_order ?? a.id) - (b.display_order ?? b.id) ||
        a.id - b.id
    );

    await runMySQLWrite(async (activePool) => {
      try {
        for (const vt of store.visa_types) {
          await activePool.query(
            'UPDATE visa_types SET display_order = ?, updated_at = NOW() WHERE id = ?',
            [vt.display_order ?? vt.id, vt.id]
          );
        }
      } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR') {
          await activePool.query('ALTER TABLE visa_types ADD COLUMN display_order INT NOT NULL DEFAULT 0').catch(() => {});
          for (const vt of store.visa_types) {
            await activePool.query(
              'UPDATE visa_types SET display_order = ?, updated_at = NOW() WHERE id = ?',
              [vt.display_order ?? vt.id, vt.id]
            );
          }
        } else {
          throw err;
        }
      }
    }, { label: 'reorderVisaTypes' });

    saveStore(store, true);
    this.logActivity(userId, 'REORDER_VISA_TYPES', 'SETTINGS', 0, `Rearranged China visa types order`);
    return this.getVisaTypes(false);
  },

  async deleteVisaType(id: number, userId = 1) {
    const idx = store.visa_types.findIndex(v => v.id === id);
    if (idx === -1) return false;

    // Safety check: ensure not in use by applications
    const inUse = store.visa_applications.some(a => a.visa_type_id === id);
    if (inUse) {
      throw new Error('Cannot delete visa type because it is currently assigned to existing visa applications. Please deactivate it instead.');
    }

    const [vt] = store.visa_types.splice(idx, 1);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM visa_types WHERE id = ?', [id]);
    }, { label: 'deleteVisaType' });

    saveStore(store, true);
    this.logActivity(userId, 'DELETE_VISA_TYPE', 'SETTINGS', id, `Deleted visa type "${vt.name}"`);
    return true;
  },

  // Countries
  getCountries(activeOnly = false) {
    let list = [...(store.countries || [])];
    if (activeOnly) {
      list = list.filter(c => c.is_active === 1);
    }
    return list.sort((a, b) => (a.display_order || 0) - (b.display_order || 0) || a.name.localeCompare(b.name));
  },

  async createCountry(data: { name: string; code?: string }, userId = 1) {
    if (!store.countries) store.countries = [];
    const id = nextEntityId('countries', store.countries);
    const country: Country = {
      id,
      name: data.name.trim(),
      code: data.code?.trim().toUpperCase() || null,
      is_active: 1,
      display_order: store.countries.length + 1,
      created_at: new Date().toISOString(),
    };

    store.countries.push(country);

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO countries (id, name, code, is_active, display_order, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, NOW(), NOW())
         ON DUPLICATE KEY UPDATE name = VALUES(name), code = VALUES(code), display_order = VALUES(display_order), updated_at = NOW()`,
        [country.id, country.name, country.code, country.display_order]
      );
    }, { label: 'createCountry' });

    saveStore(store);
    this.logActivity(userId, 'CREATE_COUNTRY', 'SETTINGS', country.id, `Added country "${country.name}"`);
    return country;
  },

  async updateCountry(id: number, data: Partial<Country>, userId = 1) {
    if (!store.countries) return null;
    const country = store.countries.find(c => c.id === id);
    if (!country) return null;
    if (data.name !== undefined) country.name = data.name.trim();
    if (data.code !== undefined) country.code = data.code ? data.code.trim().toUpperCase() : null;
    if (data.is_active !== undefined) country.is_active = data.is_active;
    if (data.display_order !== undefined) country.display_order = data.display_order;

    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        'UPDATE countries SET name = ?, code = ?, is_active = ?, display_order = ?, updated_at = NOW() WHERE id = ?',
        [country.name, country.code, country.is_active, country.display_order, id]
      );
      if (!res || res.affectedRows === 0) {
        await activePool.query(
          `INSERT INTO countries (id, name, code, is_active, display_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE name = VALUES(name), code = VALUES(code), is_active = VALUES(is_active), display_order = VALUES(display_order), updated_at = NOW()`,
          [country.id, country.name, country.code, country.is_active, country.display_order]
        );
      }
    }, { label: 'updateCountry' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_COUNTRY', 'SETTINGS', id, `Updated country "${country.name}"`);
    return country;
  },

  async deleteCountry(id: number, userId = 1) {
    if (!store.countries) return false;
    const idx = store.countries.findIndex(c => c.id === id);
    if (idx === -1) return false;
    const [c] = store.countries.splice(idx, 1);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM countries WHERE id = ?', [id]);
    }, { label: 'deleteCountry' });

    saveStore(store);
    this.logActivity(userId, 'DELETE_COUNTRY', 'SETTINGS', id, `Deleted country "${c.name}"`);
    return true;
  },

  // --------------------------------------------------------------------------
  // Custom Reminder Tags (Visa / Nationality Requirement Rules)
  // --------------------------------------------------------------------------
  getRequirementTags(activeOnly = false): VisaRequirementTag[] {
    if (!Array.isArray(store.visa_requirement_tags)) {
      store.visa_requirement_tags = getInitialData().visa_requirement_tags;
    }
    let list = [...store.visa_requirement_tags];
    if (activeOnly) {
      list = list.filter(t => Number(t.is_active) === 1);
    }
    return list.sort((a, b) => Number(a.id) - Number(b.id));
  },

  async persistRequirementTagsToSettings() {
    const serialized = JSON.stringify(store.visa_requirement_tags || []);
    const now = new Date().toISOString();
    if (!Array.isArray(store.settings)) store.settings = [];
    const existing = store.settings.find(s => s.setting_key === 'visa_requirement_tags_json');
    if (existing) {
      existing.setting_value = serialized;
      existing.updated_at = now;
    } else {
      store.settings.push({
        id: nextEntityId('settings', store.settings),
        setting_key: 'visa_requirement_tags_json',
        setting_value: serialized,
        updated_at: now,
      });
    }

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, NOW())
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = NOW()`,
        ['visa_requirement_tags_json', serialized]
      );
    }, { label: 'persistRequirementTags' });

    saveStore(store, true);
  },

  async createRequirementTag(
    data: {
      tag_label: string;
      description?: string | null;
      countries?: string[];
      visa_type_ids?: number[];
      visa_keywords?: string[];
      color_theme?: 'amber' | 'rose' | 'sky' | 'violet' | 'emerald';
      is_active?: number;
    },
    userId = 1
  ): Promise<VisaRequirementTag> {
    if (!Array.isArray(store.visa_requirement_tags)) {
      store.visa_requirement_tags = [];
    }
    const id = nextEntityId('visa_requirement_tags', store.visa_requirement_tags);
    const now = new Date().toISOString();
    const validColor = ['amber', 'rose', 'sky', 'violet', 'emerald'].includes(String(data.color_theme))
      ? (data.color_theme as VisaRequirementTag['color_theme'])
      : 'amber';

    const tag: VisaRequirementTag = {
      id,
      tag_label: String(data.tag_label || '').trim(),
      description: data.description ? String(data.description).trim() : null,
      countries: Array.isArray(data.countries)
        ? Array.from(new Set(data.countries.map(c => String(c || '').trim()).filter(Boolean)))
        : [],
      visa_type_ids: Array.isArray(data.visa_type_ids)
        ? Array.from(new Set(data.visa_type_ids.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0)))
        : [],
      visa_keywords: Array.isArray(data.visa_keywords)
        ? Array.from(new Set(data.visa_keywords.map(k => String(k || '').trim()).filter(Boolean)))
        : [],
      color_theme: validColor,
      is_active: data.is_active !== undefined ? (Number(data.is_active) ? 1 : 0) : 1,
      created_at: now,
      updated_at: now,
    };

    store.visa_requirement_tags.push(tag);
    await this.persistRequirementTagsToSettings();
    this.logActivity(
      userId,
      'CREATE_REQUIREMENT_TAG',
      'SETTINGS',
      tag.id,
      `Created custom reminder tag "${tag.tag_label}"`
    );
    return tag;
  },

  async updateRequirementTag(
    id: number,
    data: Partial<{
      tag_label: string;
      description: string | null;
      countries: string[];
      visa_type_ids: number[];
      visa_keywords: string[];
      color_theme: 'amber' | 'rose' | 'sky' | 'violet' | 'emerald';
      is_active: number;
    }>,
    userId = 1
  ): Promise<VisaRequirementTag | null> {
    if (!Array.isArray(store.visa_requirement_tags)) return null;
    const tag = store.visa_requirement_tags.find(t => Number(t.id) === Number(id));
    if (!tag) return null;

    if (data.tag_label !== undefined) tag.tag_label = String(data.tag_label || '').trim();
    if (data.description !== undefined) tag.description = data.description ? String(data.description).trim() : null;
    if (Array.isArray(data.countries)) {
      tag.countries = Array.from(new Set(data.countries.map(c => String(c || '').trim()).filter(Boolean)));
    }
    if (Array.isArray(data.visa_type_ids)) {
      tag.visa_type_ids = Array.from(new Set(data.visa_type_ids.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0)));
    }
    if (Array.isArray(data.visa_keywords)) {
      tag.visa_keywords = Array.from(new Set(data.visa_keywords.map(k => String(k || '').trim()).filter(Boolean)));
    }
    if (data.color_theme !== undefined && ['amber', 'rose', 'sky', 'violet', 'emerald'].includes(String(data.color_theme))) {
      tag.color_theme = data.color_theme;
    }
    if (data.is_active !== undefined) {
      tag.is_active = Number(data.is_active) ? 1 : 0;
    }
    tag.updated_at = new Date().toISOString();

    await this.persistRequirementTagsToSettings();
    this.logActivity(
      userId,
      'UPDATE_REQUIREMENT_TAG',
      'SETTINGS',
      tag.id,
      `Updated custom reminder tag "${tag.tag_label}"`
    );
    return tag;
  },

  async deleteRequirementTag(id: number, userId = 1): Promise<boolean> {
    if (!Array.isArray(store.visa_requirement_tags)) return false;
    const idx = store.visa_requirement_tags.findIndex(t => Number(t.id) === Number(id));
    if (idx === -1) return false;
    const [removed] = store.visa_requirement_tags.splice(idx, 1);
    await this.persistRequirementTagsToSettings();
    this.logActivity(
      userId,
      'DELETE_REQUIREMENT_TAG',
      'SETTINGS',
      id,
      `Deleted custom reminder tag "${removed.tag_label}"`
    );
    return true;
  },

  // Activity
  getActivityLogs(limit = 20) {
    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    return store.activity_logs
      .slice(0, Math.max(limit * 2, 50))
      .map(l => {
        const u = l.user_id ? userById.get(l.user_id) : null;
        return {
          ...l,
          user_name: u?.name || 'System',
          user_role: u?.role || 'staff',
        };
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);
  },

  logActivity(userId: number | null, action: string, entityType: string, entityId: number | null, details: string) {
    const validUserId = resolveValidUserId(userId);
    const log: ActivityLog = {
      id: nextEntityId('activity_logs', store.activity_logs),
      user_id: validUserId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      details,
      created_at: new Date().toISOString(),
    };
    store.activity_logs.unshift(log);
    // Keep max 500 logs
    if (store.activity_logs.length > 500) {
      store.activity_logs.pop();
    }
    void runMySQLWrite(async (activePool) => {
      await activePool.query(
        'INSERT INTO activity_logs (user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, NOW())',
        [validUserId, action, entityType, entityId || null, details]
      );
    }, { fireAndForget: true, label: 'logActivity' });
  },

  // --------------------------------------------------------------------------
  // Hotels Management
  // --------------------------------------------------------------------------
  getHotels(activeOnly = false) {
    if (!store.hotels) store.hotels = [];
    let list = [...store.hotels];
    if (activeOnly) {
      list = list.filter(h => h.is_active === 1);
    }

    const roomsByHotelId = new Map<number, HotelRoom[]>();
    for (const r of store.hotel_rooms || []) {
      if (activeOnly && r.is_active !== 1) continue;
      let arr = roomsByHotelId.get(r.hotel_id);
      if (!arr) {
        arr = [];
        roomsByHotelId.set(r.hotel_id, arr);
      }
      arr.push(r);
    }

    return list.map(hotel => {
      const rooms = roomsByHotelId.get(hotel.id) || [];
      return {
        ...hotel,
        rooms_count: rooms.length,
        rooms,
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  },

  getHotelById(id: number) {
    if (!store.hotels) return null;
    const hotel = store.hotels.find(h => h.id === id);
    if (!hotel) return null;
    const rooms = (store.hotel_rooms || []).filter(r => r.hotel_id === hotel.id);
    return {
      ...hotel,
      rooms_count: rooms.length,
      rooms,
    };
  },

  async createHotel(data: { name: string; city?: string; address?: string; star_rating?: number; phone?: string; email?: string; notes?: string }, userId = 1) {
    if (!store.hotels) store.hotels = [];
    const now = new Date().toISOString();
    const id = nextEntityId('hotels', store.hotels);
    const hotel: Hotel = {
      id,
      name: data.name.trim(),
      city: data.city ? data.city.trim() : null,
      address: data.address ? data.address.trim() : null,
      star_rating: data.star_rating !== undefined ? Number(data.star_rating) : 4,
      phone: data.phone ? data.phone.trim() : null,
      email: data.email ? data.email.trim() : null,
      notes: data.notes ? data.notes.trim() : null,
      is_active: 1,
      created_at: now,
      updated_at: now,
    };

    store.hotels.push(hotel);

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO hotels (id, name, city, address, star_rating, phone, email, notes, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           name = VALUES(name), city = VALUES(city), address = VALUES(address),
           star_rating = VALUES(star_rating), phone = VALUES(phone), email = VALUES(email),
           notes = VALUES(notes), updated_at = NOW()`,
        [hotel.id, hotel.name, hotel.city, hotel.address, hotel.star_rating, hotel.phone, hotel.email, hotel.notes]
      );
    }, { label: 'createHotel' });

    saveStore(store);
    this.logActivity(userId, 'CREATE_HOTEL', 'HOTEL', hotel.id, `Added hotel partner "${hotel.name}" in ${hotel.city || 'unspecified city'}`);
    return this.getHotelById(hotel.id);
  },

  async updateHotel(id: number, data: Partial<Hotel>, userId = 1) {
    if (!store.hotels) return null;
    const hotel = store.hotels.find(h => h.id === id);
    if (!hotel) return null;
    if (data.name !== undefined) hotel.name = data.name.trim();
    if (data.city !== undefined) hotel.city = data.city ? data.city.trim() : null;
    if (data.address !== undefined) hotel.address = data.address ? data.address.trim() : null;
    if (data.star_rating !== undefined) hotel.star_rating = Number(data.star_rating);
    if (data.phone !== undefined) hotel.phone = data.phone ? data.phone.trim() : null;
    if (data.email !== undefined) hotel.email = data.email ? data.email.trim() : null;
    if (data.notes !== undefined) hotel.notes = data.notes ? data.notes.trim() : null;
    if (data.is_active !== undefined) hotel.is_active = data.is_active;
    hotel.updated_at = new Date().toISOString();

    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        `UPDATE hotels SET name = ?, city = ?, address = ?, star_rating = ?, phone = ?, email = ?, notes = ?, is_active = ?, updated_at = NOW() WHERE id = ?`,
        [hotel.name, hotel.city, hotel.address, hotel.star_rating, hotel.phone, hotel.email, hotel.notes, hotel.is_active, id]
      );
      if (!res || res.affectedRows === 0) {
        await activePool.query(
          `INSERT INTO hotels (id, name, city, address, star_rating, phone, email, notes, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE name = VALUES(name), city = VALUES(city), address = VALUES(address), star_rating = VALUES(star_rating), phone = VALUES(phone), email = VALUES(email), notes = VALUES(notes), is_active = VALUES(is_active), updated_at = NOW()`,
          [hotel.id, hotel.name, hotel.city, hotel.address, hotel.star_rating, hotel.phone, hotel.email, hotel.notes, hotel.is_active]
        );
      }
    }, { label: 'updateHotel' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_HOTEL', 'HOTEL', id, `Updated hotel "${hotel.name}"`);
    return this.getHotelById(id);
  },

  async deleteHotel(id: number, userId = 1) {
    if (!store.hotels) return false;
    const idx = store.hotels.findIndex(h => h.id === id);
    if (idx === -1) return false;
    const [deleted] = store.hotels.splice(idx, 1);
    if (store.hotel_rooms) {
      store.hotel_rooms = store.hotel_rooms.filter(r => r.hotel_id !== id);
    }

    const removedCheckoutTaskIds: number[] = [];
    if (store.hotel_bookings) {
      store.hotel_bookings = store.hotel_bookings.filter(b => {
        if (b.hotel_id === id) {
          if (b.checkout_task_id) removedCheckoutTaskIds.push(b.checkout_task_id);
          return false;
        }
        return true;
      });
    }
    if (removedCheckoutTaskIds.length > 0 && store.tasks) {
      const taskIdSet = new Set(removedCheckoutTaskIds);
      store.tasks = store.tasks.filter(t => !(taskIdSet.has(t.id) && t.status === 'Pending'));
    }

    await runMySQLWrite(async (activePool) => {
      if (removedCheckoutTaskIds.length > 0) {
        const placeholders = removedCheckoutTaskIds.map(() => '?').join(',');
        await activePool.query(
          `DELETE FROM tasks WHERE id IN (${placeholders}) AND status = 'Pending'`,
          removedCheckoutTaskIds
        ).catch(() => {});
      }
      await activePool.query('DELETE FROM hotel_bookings WHERE hotel_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM hotel_rooms WHERE hotel_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM hotels WHERE id = ?', [id]);
    }, { label: 'deleteHotel' });

    saveStore(store);
    this.logActivity(userId, 'DELETE_HOTEL', 'HOTEL', id, `Deleted hotel "${deleted.name}"`);
    return true;
  },

  // --------------------------------------------------------------------------
  // Hotel Room Types Management
  // --------------------------------------------------------------------------
  getHotelRooms(hotelId: number, activeOnly = false) {
    if (!store.hotel_rooms) store.hotel_rooms = [];
    let rooms = store.hotel_rooms.filter(r => r.hotel_id === hotelId);
    if (activeOnly) {
      rooms = rooms.filter(r => r.is_active === 1);
    }
    return rooms.sort((a, b) => a.name.localeCompare(b.name));
  },

  async createHotelRoom(hotelId: number, data: { name: string; price_per_night?: number; currency?: string; capacity?: number; description?: string }, userId = 1) {
    if (!store.hotel_rooms) store.hotel_rooms = [];
    const now = new Date().toISOString();
    const id = nextEntityId('hotel_rooms', store.hotel_rooms);
    const room: HotelRoom = {
      id,
      hotel_id: hotelId,
      name: data.name.trim(),
      price_per_night: data.price_per_night !== undefined ? Number(data.price_per_night) : null,
      currency: data.currency ? data.currency.trim().toUpperCase() : 'USD',
      capacity: data.capacity !== undefined ? Number(data.capacity) : 2,
      description: data.description ? data.description.trim() : null,
      is_active: 1,
      created_at: now,
      updated_at: now,
    };

    store.hotel_rooms.push(room);

    await runMySQLWrite(async (activePool) => {
      await ensureHotelAndRoomInMySQL(activePool, room.hotel_id, null);
      await activePool.query(
        `INSERT INTO hotel_rooms (id, hotel_id, name, price_per_night, currency, capacity, description, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           name = VALUES(name), price_per_night = VALUES(price_per_night), currency = VALUES(currency),
           capacity = VALUES(capacity), description = VALUES(description), updated_at = NOW()`,
        [room.id, room.hotel_id, room.name, room.price_per_night, room.currency, room.capacity, room.description]
      );
    }, { label: 'createHotelRoom' });

    saveStore(store);
    const hotel = store.hotels.find(h => h.id === hotelId);
    this.logActivity(userId, 'CREATE_HOTEL_ROOM', 'HOTEL', hotelId, `Added room type "${room.name}" to hotel "${hotel?.name || 'Hotel'}"`);
    return room;
  },

  async updateHotelRoom(id: number, data: Partial<HotelRoom>, userId = 1) {
    if (!store.hotel_rooms) return null;
    const room = store.hotel_rooms.find(r => r.id === id);
    if (!room) return null;
    if (data.name !== undefined) room.name = data.name.trim();
    if (data.price_per_night !== undefined) room.price_per_night = data.price_per_night !== null ? Number(data.price_per_night) : null;
    if (data.currency !== undefined) room.currency = data.currency ? data.currency.trim().toUpperCase() : 'USD';
    if (data.capacity !== undefined) room.capacity = Number(data.capacity);
    if (data.description !== undefined) room.description = data.description ? data.description.trim() : null;
    if (data.is_active !== undefined) room.is_active = data.is_active;
    room.updated_at = new Date().toISOString();

    await runMySQLWrite(async (activePool) => {
      const [res]: any = await activePool.query(
        `UPDATE hotel_rooms SET name = ?, price_per_night = ?, currency = ?, capacity = ?, description = ?, is_active = ?, updated_at = NOW() WHERE id = ?`,
        [room.name, room.price_per_night, room.currency, room.capacity, room.description, room.is_active, id]
      );
      if (!res || res.affectedRows === 0) {
        await ensureHotelAndRoomInMySQL(activePool, room.hotel_id, null);
        await activePool.query(
          `INSERT INTO hotel_rooms (id, hotel_id, name, price_per_night, currency, capacity, description, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE name = VALUES(name), price_per_night = VALUES(price_per_night), currency = VALUES(currency), capacity = VALUES(capacity), description = VALUES(description), is_active = VALUES(is_active), updated_at = NOW()`,
          [room.id, room.hotel_id, room.name, room.price_per_night, room.currency, room.capacity, room.description, room.is_active]
        );
      }
    }, { label: 'updateHotelRoom' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_HOTEL_ROOM', 'HOTEL', room.hotel_id, `Updated room type "${room.name}"`);
    return room;
  },

  async deleteHotelRoom(id: number, userId = 1) {
    if (!store.hotel_rooms) return false;
    const idx = store.hotel_rooms.findIndex(r => r.id === id);
    if (idx === -1) return false;
    const [deleted] = store.hotel_rooms.splice(idx, 1);
    if (store.hotel_bookings) {
      store.hotel_bookings.forEach(b => {
        if (b.room_type_id === id) {
          b.room_type_id = null;
        }
      });
    }

    await runMySQLWrite(async (activePool) => {
      await activePool.query('UPDATE hotel_bookings SET room_type_id = NULL WHERE room_type_id = ?', [id]).catch(() => {});
      await activePool.query('DELETE FROM hotel_rooms WHERE id = ?', [id]);
    }, { label: 'deleteHotelRoom' });

    saveStore(store);

    this.logActivity(userId, 'DELETE_HOTEL_ROOM', 'HOTEL', deleted.hotel_id, `Deleted room type "${deleted.name}"`);
    return true;
  },

  // --------------------------------------------------------------------------
  // Hotel Bookings & Customer Assignments
  // --------------------------------------------------------------------------
  resolveStaySegmentsForBooking(b: HotelBooking): HotelStaySegment[] {
    const hotelById = new Map<number, Hotel>();
    for (const h of store.hotels || []) hotelById.set(h.id, h);
    const roomById = new Map<number, HotelRoom>();
    for (const r of store.hotel_rooms || []) roomById.set(r.id, r);

    let rawList: any[] = [];
    if (b.stay_segments) {
      if (Array.isArray(b.stay_segments)) {
        rawList = b.stay_segments;
      } else if (typeof b.stay_segments === 'string' && b.stay_segments.trim()) {
        try {
          const parsed = JSON.parse(b.stay_segments);
          if (Array.isArray(parsed)) rawList = parsed;
        } catch {
          rawList = [];
        }
      }
    }

    const normalized = rawList
      .filter(s => s && s.hotel_id && s.check_in_date && s.check_out_date)
      .map((s, idx) => {
        const hid = Number(s.hotel_id);
        const h = hotelById.get(hid);
        const rid = s.room_type_id ? Number(s.room_type_id) : null;
        const r = rid ? roomById.get(rid) : null;
        const inDate = String(s.check_in_date).slice(0, 10);
        const outDate = String(s.check_out_date).slice(0, 10);
        return {
          id: s.id ? String(s.id) : `seg-${b.id || 0}-${idx + 1}`,
          hotel_id: hid,
          hotel_name: h?.name || s.hotel_name || 'Unknown Hotel',
          hotel_city: h?.city ?? s.hotel_city ?? null,
          room_type_id: rid,
          room_type_name: s.room_type_name || r?.name || null,
          check_in_date: inDate,
          check_out_date: outDate >= inDate ? outDate : inDate,
          price: s.price ? String(s.price).trim() : null,
          note: s.note ? String(s.note).trim() : null,
        };
      })
      .sort((a, bSeg) => {
        const cmp = a.check_in_date.localeCompare(bSeg.check_in_date);
        return cmp !== 0 ? cmp : a.check_out_date.localeCompare(bSeg.check_out_date);
      });

    if (normalized.length > 0) {
      return normalized;
    }

    const h = hotelById.get(b.hotel_id);
    const r = b.room_type_id ? roomById.get(b.room_type_id) : null;
    return [
      {
        id: `seg-${b.id || 0}-1`,
        hotel_id: b.hotel_id,
        hotel_name: h?.name || 'Unknown Hotel',
        hotel_city: h?.city || null,
        room_type_id: b.room_type_id || null,
        room_type_name: b.room_type_name || r?.name || null,
        check_in_date: String(b.check_in_date || '').slice(0, 10),
        check_out_date: String(b.check_out_date || '').slice(0, 10),
        price: null,
        note: null,
      },
    ];
  },

  resolveAdditionalClientIds(b: { client_id: number; additional_client_ids?: number[] | string | null }): number[] {
    let raw: any[] = [];
    if (b.additional_client_ids) {
      if (Array.isArray(b.additional_client_ids)) {
        raw = b.additional_client_ids;
      } else if (typeof b.additional_client_ids === 'string' && b.additional_client_ids.trim()) {
        try {
          const parsed = JSON.parse(b.additional_client_ids);
          if (Array.isArray(parsed)) raw = parsed;
        } catch {
          raw = [];
        }
      }
    }
    const seen = new Set<number>([Number(b.client_id)]);
    const validIds: number[] = [];
    for (const item of raw) {
      const cid = Number(item);
      if (!isNaN(cid) && cid > 0 && !seen.has(cid)) {
        seen.add(cid);
        validIds.push(cid);
      }
    }
    return validIds;
  },

  resolveGuestsForBooking(
    b: { client_id: number; additional_client_ids?: number[] | string | null },
    clientById: Map<number, Client>
  ) {
    const primaryClient = clientById.get(b.client_id);
    const guests: Array<{
      client_id: number;
      client_name: string;
      client_code: string;
      passport_number: string;
      client_photo_url: string | null;
      is_primary: boolean;
    }> = [
      {
        client_id: b.client_id,
        client_name: primaryClient?.full_name || 'Unknown Client',
        client_code: primaryClient?.client_id || '',
        passport_number: primaryClient?.passport_number || '',
        client_photo_url: primaryClient?.photo_url || null,
        is_primary: true,
      },
    ];

    const extraIds = this.resolveAdditionalClientIds(b);
    for (const cid of extraIds) {
      const c = clientById.get(cid);
      if (c) {
        guests.push({
          client_id: c.id,
          client_name: c.full_name,
          client_code: c.client_id || '',
          passport_number: c.passport_number || '',
          client_photo_url: c.photo_url || null,
          is_primary: false,
        });
      }
    }
    return guests;
  },

  getHotelBookings(filters?: { clientId?: number; hotelId?: number; status?: string; search?: string }) {
    if (!store.hotel_bookings) store.hotel_bookings = [];
    let list = [...store.hotel_bookings];

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const hotelById = new Map<number, Hotel>();
    for (const h of store.hotels || []) hotelById.set(h.id, h);

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    if (filters?.clientId) {
      list = list.filter(
        b => b.client_id === filters.clientId || this.resolveAdditionalClientIds(b).includes(filters.clientId!)
      );
    }
    if (filters?.hotelId) {
      list = list.filter(b => {
        if (b.hotel_id === filters.hotelId) return true;
        const segs = this.resolveStaySegmentsForBooking(b);
        return segs.some(s => s.hotel_id === filters.hotelId);
      });
    }
    if (filters?.status && filters.status !== 'all') {
      list = list.filter(b => b.status === filters.status);
    }
    if (filters?.search) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(b => {
        const guests = this.resolveGuestsForBooking(b, clientById);
        const matchesGuest = guests.some(
          g =>
            g.client_name.toLowerCase().includes(q) ||
            g.passport_number.toLowerCase().includes(q) ||
            g.client_code.toLowerCase().includes(q)
        );
        const hotel = hotelById.get(b.hotel_id);
        const segs = this.resolveStaySegmentsForBooking(b);
        const matchesSegment = segs.some(
          s =>
            (s.hotel_name && s.hotel_name.toLowerCase().includes(q)) ||
            (s.hotel_city && s.hotel_city.toLowerCase().includes(q)) ||
            (s.room_type_name && s.room_type_name.toLowerCase().includes(q)) ||
            (s.note && s.note.toLowerCase().includes(q))
        );
        return (
          matchesGuest ||
          matchesSegment ||
          b.booking_reference.toLowerCase().includes(q) ||
          (b.room_type_name && b.room_type_name.toLowerCase().includes(q)) ||
          (b.comment && b.comment.toLowerCase().includes(q)) ||
          (hotel && (hotel.name.toLowerCase().includes(q) || (hotel.city && hotel.city.toLowerCase().includes(q))))
        );
      });
    }

    return list.map(b => {
      const client = clientById.get(b.client_id);
      const guests = this.resolveGuestsForBooking(b, clientById);
      const extraClientIds = guests.filter(g => !g.is_primary).map(g => g.client_id);
      const segs = this.resolveStaySegmentsForBooking(b);
      const latestSeg = segs[segs.length - 1];
      const primaryHotelId = latestSeg ? latestSeg.hotel_id : b.hotel_id;
      const hotel = hotelById.get(primaryHotelId) || hotelById.get(b.hotel_id);
      const user = b.created_by_user_id ? userById.get(b.created_by_user_id) : null;

      return {
        ...b,
        additional_client_ids: extraClientIds,
        guests,
        guest_count: Math.max(b.guest_count || 1, guests.length),
        hotel_id: primaryHotelId,
        room_type_id: latestSeg ? latestSeg.room_type_id : b.room_type_id,
        room_type_name: latestSeg ? latestSeg.room_type_name : b.room_type_name,
        check_in_date: segs[0]?.check_in_date || b.check_in_date,
        check_out_date: latestSeg?.check_out_date || b.check_out_date,
        stay_segments: segs,
        client_name: client?.full_name || 'Unknown Client',
        client_code: client?.client_id || '',
        passport_number: client?.passport_number || '',
        client_photo_url: client?.photo_url || null,
        hotel_name: hotel?.name || latestSeg?.hotel_name || 'Unknown Hotel',
        hotel_city: hotel?.city || latestSeg?.hotel_city || null,
        hotel_address: hotel?.address || null,
        hotel_star_rating: hotel?.star_rating || 4,
        created_by_user_name: user?.name || null,
      };
    }).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  getHotelBookingById(id: number) {
    if (!store.hotel_bookings) return null;
    const b = store.hotel_bookings.find(item => item.id === id);
    if (!b) return null;
    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);
    const client = clientById.get(b.client_id);
    const guests = this.resolveGuestsForBooking(b, clientById);
    const extraClientIds = guests.filter(g => !g.is_primary).map(g => g.client_id);
    const segs = this.resolveStaySegmentsForBooking(b);
    const latestSeg = segs[segs.length - 1];
    const primaryHotelId = latestSeg ? latestSeg.hotel_id : b.hotel_id;
    const hotel = (store.hotels || []).find(h => h.id === primaryHotelId) || (store.hotels || []).find(h => h.id === b.hotel_id);
    const user = b.created_by_user_id ? store.users.find(u => u.id === b.created_by_user_id) : null;
    return {
      ...b,
      additional_client_ids: extraClientIds,
      guests,
      guest_count: Math.max(b.guest_count || 1, guests.length),
      hotel_id: primaryHotelId,
      room_type_id: latestSeg ? latestSeg.room_type_id : b.room_type_id,
      room_type_name: latestSeg ? latestSeg.room_type_name : b.room_type_name,
      check_in_date: segs[0]?.check_in_date || b.check_in_date,
      check_out_date: latestSeg?.check_out_date || b.check_out_date,
      stay_segments: segs,
      client_name: client?.full_name || 'Unknown Client',
      client_code: client?.client_id || '',
      passport_number: client?.passport_number || '',
      client_photo_url: client?.photo_url || null,
      hotel_name: hotel?.name || latestSeg?.hotel_name || 'Unknown Hotel',
      hotel_city: hotel?.city || latestSeg?.hotel_city || null,
      hotel_address: hotel?.address || null,
      hotel_star_rating: hotel?.star_rating || 4,
      created_by_user_name: user?.name || null,
    };
  },

  async createHotelBooking(data: {
    client_id: number;
    additional_client_ids?: number[] | null;
    hotel_id: number;
    room_type_id?: number | null;
    room_type_name?: string | null;
    check_in_date: string;
    check_out_date: string;
    guest_count?: number;
    room_count?: number;
    status?: 'Confirmed' | 'Checked In' | 'Checked Out' | 'Cancelled';
    comment?: string | null;
    special_requests?: string | null;
    total_price?: number | string | null;
    price_details?: string | null;
    stay_segments?: any[] | null;
    currency?: string;
  }, userId = 1) {
    if (!store.hotel_bookings) store.hotel_bookings = [];

    const client = store.clients.find(c => c.id === data.client_id);
    if (!client) throw new Error('Client not found');

    const hotel = (store.hotels || []).find(h => h.id === data.hotel_id);
    if (!hotel) throw new Error('Hotel not found');

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const extraClientIds = this.resolveAdditionalClientIds({
      client_id: data.client_id,
      additional_client_ids: data.additional_client_ids,
    }).filter(cid => clientById.has(cid));
    const additionalClientsJson = extraClientIds.length > 0 ? JSON.stringify(extraClientIds) : null;
    const allRoomClients = [client, ...extraClientIds.map(cid => clientById.get(cid)!).filter(Boolean)];
    const allGuestNamesStr = allRoomClients.map(c => c.full_name).join(', ');
    const allGuestsDetailStr = allRoomClients.map(c => `${c.full_name} (${c.passport_number})`).join(', ');

    // Resolve room type name if room_type_id is provided
    let roomName = data.room_type_name || null;
    if (data.room_type_id) {
      const room = (store.hotel_rooms || []).find(r => r.id === data.room_type_id);
      if (room) {
        roomName = room.name;
      }
    }

    const id = nextEntityId('hotel_bookings', store.hotel_bookings);
    const refNum = `HB-${String(id).padStart(6, '0')}`;
    const now = new Date().toISOString();

    // Build normalized stay segments
    let rawSegmentsInput = Array.isArray(data.stay_segments) && data.stay_segments.length > 0
      ? data.stay_segments
      : [
          {
            id: `seg-${id}-1`,
            hotel_id: data.hotel_id,
            room_type_id: data.room_type_id || null,
            room_type_name: roomName,
            check_in_date: data.check_in_date,
            check_out_date: data.check_out_date,
            price: null,
            note: null,
          },
        ];

    const tempBookingForNorm: HotelBooking = {
      id,
      booking_reference: refNum,
      client_id: data.client_id,
      additional_client_ids: additionalClientsJson,
      hotel_id: data.hotel_id,
      room_type_id: data.room_type_id || null,
      room_type_name: roomName,
      check_in_date: data.check_in_date,
      check_out_date: data.check_out_date,
      guest_count: Math.max(data.guest_count || 1, allRoomClients.length),
      room_count: data.room_count || 1,
      status: data.status || 'Confirmed',
      stay_segments: rawSegmentsInput,
      created_at: now,
      updated_at: now,
    };
    const resolvedSegments = this.resolveStaySegmentsForBooking(tempBookingForNorm);
    const firstSeg = resolvedSegments[0];
    const lastSeg = resolvedSegments[resolvedSegments.length - 1];
    const finalHotel = (store.hotels || []).find(h => h.id === lastSeg.hotel_id) || hotel;

    // Parse price expression (supports e.g. "200 + 100 + 50")
    const parsePriceFields = (rawTotal: any, rawDetails: any): { total_price: number | null; price_details: string | null } => {
      const exprSource = rawDetails !== undefined && rawDetails !== null && String(rawDetails).trim() !== ''
        ? String(rawDetails).trim()
        : (rawTotal !== undefined && rawTotal !== null && String(rawTotal).trim() !== '' ? String(rawTotal).trim() : '');
      if (!exprSource) {
        return { total_price: null, price_details: null };
      }
      const segments = exprSource.split('+').map(s => s.trim()).filter(Boolean);
      const amounts: number[] = [];
      for (const seg of segments) {
        const m = seg.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
        if (m) {
          const val = parseFloat(m[0]);
          if (!isNaN(val)) amounts.push(val);
        }
      }
      const computedSum = amounts.length > 0
        ? Math.round(amounts.reduce((a, b) => a + b, 0) * 100) / 100
        : (rawTotal !== undefined && rawTotal !== null && !isNaN(Number(rawTotal)) ? Number(rawTotal) : null);
      return {
        total_price: computedSum,
        price_details: segments.join(' + ') || exprSource,
      };
    };

    const resolvedPrice = parsePriceFields(data.total_price, data.price_details);

    // AUTOMATIC TASK CREATION: Create a task for staff on the final check-out date!
    const checkoutTaskId = nextEntityId('tasks', store.tasks);
    const taskTitle = resolvedSegments.length > 1
      ? `Hotel Check-Out: ${allGuestNamesStr} (${finalHotel.name} • ${resolvedSegments.length} Hotels)`
      : `Hotel Check-Out: ${allGuestNamesStr} (${finalHotel.name})`;
    const itinerarySummary = resolvedSegments.length > 1
      ? `\nMulti-Hotel Stay Itinerary (${resolvedSegments.length} Hotels):\n` +
        resolvedSegments
          .map((s, idx) => `  #${idx + 1} ${s.hotel_name}${s.room_type_name ? ` [${s.room_type_name}]` : ''}: ${s.check_in_date} → ${s.check_out_date}${s.note ? ` (${s.note})` : ''}`)
          .join('\n')
      : '';
    const taskDesc = `Scheduled checkout at ${finalHotel.name}${lastSeg.room_type_name ? ` [${lastSeg.room_type_name}]` : ''}.\nCheck-in: ${firstSeg.check_in_date} → Final Check-out: ${lastSeg.check_out_date}.${itinerarySummary}\nRoom Guests (${allRoomClients.length}): ${allGuestsDetailStr}.${data.comment ? `\nComment/Notes: ${data.comment}` : ''}`;

    const validAssignedUserId =
      userId && store.users.some(u => u.id === userId) ? userId : null;

    const checkoutTask: Task = {
      id: checkoutTaskId,
      title: taskTitle,
      description: taskDesc,
      client_id: client.id,
      application_id: null,
      assigned_user_id: validAssignedUserId,
      due_date: lastSeg.check_out_date,
      priority: 'High',
      status: 'Pending',
      is_delivery_task: 0,
      completed_at: null,
      created_at: now,
      updated_at: now,
    };
    store.tasks.push(checkoutTask);

    const staySegmentsJson = JSON.stringify(resolvedSegments);

    const booking: HotelBooking = {
      id,
      booking_reference: refNum,
      client_id: data.client_id,
      additional_client_ids: additionalClientsJson,
      hotel_id: lastSeg.hotel_id,
      room_type_id: lastSeg.room_type_id || null,
      room_type_name: lastSeg.room_type_name || null,
      check_in_date: firstSeg.check_in_date,
      check_out_date: lastSeg.check_out_date,
      guest_count: Math.max(data.guest_count || 1, allRoomClients.length),
      room_count: data.room_count || 1,
      status: data.status || 'Confirmed',
      comment: data.comment ? data.comment.trim() : null,
      special_requests: data.special_requests ? data.special_requests.trim() : null,
      total_price: resolvedPrice.total_price,
      price_details: resolvedPrice.price_details,
      stay_segments: staySegmentsJson,
      currency: data.currency ? data.currency.trim().toUpperCase() : 'MYR',
      checkout_task_id: checkoutTaskId,
      created_by_user_id: validAssignedUserId,
      created_at: now,
      updated_at: now,
    };

    store.hotel_bookings.push(booking);

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, client.id, null);
      const { validRoomTypeId } = await ensureHotelAndRoomInMySQL(activePool, booking.hotel_id, booking.room_type_id);
      const safeCreatorId = resolveValidUserId(booking.created_by_user_id);

      await activePool.query(
        `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, 'High', 'Pending', 0, NOW(), NOW())
         ON DUPLICATE KEY UPDATE title = VALUES(title), due_date = VALUES(due_date), updated_at = NOW()`,
        [checkoutTaskId, taskTitle, taskDesc, client.id, safeCreatorId, booking.check_out_date]
      );

      const insertFullBooking = async () => {
        await activePool.query(
          `INSERT INTO hotel_bookings (id, booking_reference, client_id, additional_client_ids, hotel_id, room_type_id, room_type_name, check_in_date, check_out_date, guest_count, room_count, status, comment, special_requests, total_price, price_details, stay_segments, currency, checkout_task_id, created_by_user_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE
             booking_reference = VALUES(booking_reference), status = VALUES(status),
             additional_client_ids = VALUES(additional_client_ids),
             total_price = VALUES(total_price), price_details = VALUES(price_details),
             stay_segments = VALUES(stay_segments),
             check_in_date = VALUES(check_in_date), check_out_date = VALUES(check_out_date), updated_at = NOW()`,
          [
            booking.id,
            booking.booking_reference,
            booking.client_id,
            additionalClientsJson,
            booking.hotel_id,
            validRoomTypeId,
            booking.room_type_name,
            booking.check_in_date,
            booking.check_out_date,
            booking.guest_count,
            booking.room_count,
            booking.status,
            booking.comment,
            booking.special_requests,
            booking.total_price,
            booking.price_details,
            staySegmentsJson,
            booking.currency,
            booking.checkout_task_id,
            safeCreatorId,
          ]
        );
      };

      try {
        await insertFullBooking();
      } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.code === 'ER_DATA_TOO_LONG') {
          await Promise.allSettled([
            activePool.query("ALTER TABLE hotel_bookings ADD COLUMN price_details VARCHAR(500) DEFAULT NULL").catch(() => {}),
            activePool.query("ALTER TABLE hotel_bookings MODIFY COLUMN price_details VARCHAR(500) DEFAULT NULL").catch(() => {}),
            activePool.query("ALTER TABLE hotel_bookings ADD COLUMN stay_segments LONGTEXT DEFAULT NULL").catch(() => {}),
            activePool.query("ALTER TABLE hotel_bookings ADD COLUMN additional_client_ids LONGTEXT DEFAULT NULL").catch(() => {}),
          ]);
          await insertFullBooking();
        } else {
          throw err;
        }
      }
    }, { label: 'createHotelBooking' });

    saveStore(store, true);

    this.logActivity(
      userId,
      'CREATE_HOTEL_BOOKING',
      'HOTEL',
      id,
      `Assigned hotel "${finalHotel.name}" to ${allGuestNamesStr} (${booking.check_in_date} to ${booking.check_out_date}). Check-out task created on ${booking.check_out_date}.`
    );

    return this.getHotelBookingById(id);
  },

  async updateHotelBooking(id: number, data: Partial<HotelBooking> & { total_price?: number | string | null; price_details?: string | null; stay_segments?: any[] | string | null; additional_client_ids?: number[] | string | null }, userId = 1) {
    if (!store.hotel_bookings) return null;
    const booking = store.hotel_bookings.find(b => b.id === id);
    if (!booking) return null;

    const oldCheckoutDate = booking.check_out_date;
    // Capture previous stay segment before overwriting booking.hotel_id so legacy single-stay bookings
    // keep their first hotel if hotel_id was changed without passing stay_segments
    const previousResolvedSegments = this.resolveStaySegmentsForBooking(booking);

    if (data.client_id !== undefined && Number(data.client_id) > 0) {
      booking.client_id = Number(data.client_id);
    }
    if (data.additional_client_ids !== undefined) {
      const clientById = new Map<number, Client>();
      for (const c of store.clients) clientById.set(c.id, c);
      const extraIds = this.resolveAdditionalClientIds({
        client_id: booking.client_id,
        additional_client_ids: data.additional_client_ids,
      }).filter(cid => clientById.has(cid));
      booking.additional_client_ids = extraIds.length > 0 ? JSON.stringify(extraIds) : null;
      booking.guest_count = Math.max(booking.guest_count || 1, 1 + extraIds.length);
    }

    if (data.hotel_id !== undefined) booking.hotel_id = Number(data.hotel_id);
    if (data.room_type_id !== undefined) booking.room_type_id = data.room_type_id ? Number(data.room_type_id) : null;
    if (data.room_type_name !== undefined) booking.room_type_name = data.room_type_name;
    if (data.check_in_date !== undefined) booking.check_in_date = data.check_in_date;
    if (data.check_out_date !== undefined) booking.check_out_date = data.check_out_date;
    if (data.guest_count !== undefined) {
      const extraIds = this.resolveAdditionalClientIds(booking);
      booking.guest_count = Math.max(Number(data.guest_count), 1 + extraIds.length);
    }
    if (data.room_count !== undefined) booking.room_count = Number(data.room_count);
    if (data.status !== undefined) booking.status = data.status;
    if (data.comment !== undefined) booking.comment = data.comment ? data.comment.trim() : null;
    if (data.special_requests !== undefined) booking.special_requests = data.special_requests ? data.special_requests.trim() : null;

    if (data.stay_segments !== undefined) {
      booking.stay_segments = data.stay_segments;
      const segs = this.resolveStaySegmentsForBooking(booking);
      if (segs.length > 0) {
        const firstSeg = segs[0];
        const lastSeg = segs[segs.length - 1];
        booking.check_in_date = firstSeg.check_in_date;
        booking.check_out_date = lastSeg.check_out_date;
        booking.hotel_id = lastSeg.hotel_id;
        booking.room_type_id = lastSeg.room_type_id || null;
        booking.room_type_name = lastSeg.room_type_name || null;
        booking.stay_segments = JSON.stringify(segs);
      }
    } else {
      // Keep single-segment bookings in sync when top-level dates or hotel change,
      // while never wiping out an existing multi-hotel stay history!
      if (previousResolvedSegments.length <= 1) {
        const singleSeg: HotelStaySegment = {
          ...(previousResolvedSegments[0] || { id: `seg-${booking.id}-1` }),
          hotel_id: booking.hotel_id,
          room_type_id: booking.room_type_id || null,
          room_type_name: booking.room_type_name || null,
          check_in_date: booking.check_in_date,
          check_out_date: booking.check_out_date,
        };
        booking.stay_segments = JSON.stringify(this.resolveStaySegmentsForBooking({ ...booking, stay_segments: [singleSeg] }));
      } else {
        // Multi-hotel history exists; preserve all segments and only adjust first/last dates if edited in general Edit form
        const updatedSegs = [...previousResolvedSegments];
        if (data.check_in_date !== undefined) {
          updatedSegs[0] = { ...updatedSegs[0], check_in_date: data.check_in_date };
        }
        if (data.check_out_date !== undefined) {
          updatedSegs[updatedSegs.length - 1] = {
            ...updatedSegs[updatedSegs.length - 1],
            check_out_date: data.check_out_date,
          };
        }
        const reResolved = this.resolveStaySegmentsForBooking({ ...booking, stay_segments: updatedSegs });
        booking.check_in_date = reResolved[0].check_in_date;
        booking.check_out_date = reResolved[reResolved.length - 1].check_out_date;
        booking.hotel_id = reResolved[reResolved.length - 1].hotel_id;
        booking.stay_segments = JSON.stringify(reResolved);
      }
    }

    if (data.price_details !== undefined || data.total_price !== undefined) {
      const exprSource = data.price_details !== undefined && data.price_details !== null
        ? String(data.price_details).trim()
        : (data.total_price !== undefined && data.total_price !== null ? String(data.total_price).trim() : '');
      if (!exprSource) {
        booking.total_price = null;
        booking.price_details = null;
      } else {
        const segments = exprSource.split('+').map(s => s.trim()).filter(Boolean);
        const amounts: number[] = [];
        for (const seg of segments) {
          const m = seg.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
          if (m) {
            const val = parseFloat(m[0]);
            if (!isNaN(val)) amounts.push(val);
          }
        }
        booking.total_price = amounts.length > 0
          ? Math.round(amounts.reduce((a, b) => a + b, 0) * 100) / 100
          : (data.total_price !== undefined && data.total_price !== null && !isNaN(Number(data.total_price)) ? Number(data.total_price) : null);
        booking.price_details = segments.join(' + ') || exprSource;
      }
    }

    if (data.currency !== undefined) booking.currency = data.currency ? data.currency.trim().toUpperCase() : 'MYR';

    booking.updated_at = new Date().toISOString();

    const currentSegments = this.resolveStaySegmentsForBooking(booking);
    const staySegmentsJson = JSON.stringify(currentSegments);
    booking.stay_segments = staySegmentsJson;

    const currentExtraIds = this.resolveAdditionalClientIds(booking);
    const additionalClientsJson = currentExtraIds.length > 0 ? JSON.stringify(currentExtraIds) : null;
    booking.additional_client_ids = additionalClientsJson;

    // Sync linked checkout task status, dates, and description with booking updates
    let syncedTaskUpdate: { id: number; title: string; description: string | null; due_date: string; status: Task['status']; completed_at: string | null } | null = null;
    let cancelledTaskIdToDelete: number | null = null;

    if (booking.checkout_task_id) {
      const taskIdx = store.tasks.findIndex(t => t.id === booking.checkout_task_id);
      if (taskIdx !== -1) {
        const task = store.tasks[taskIdx];
        if (booking.status === 'Cancelled' && task.status === 'Pending') {
          cancelledTaskIdToDelete = task.id;
          store.tasks.splice(taskIdx, 1);
          booking.checkout_task_id = null;
        } else {
          const clientById = new Map<number, Client>();
          for (const c of store.clients) clientById.set(c.id, c);
          const guests = this.resolveGuestsForBooking(booking, clientById);
          const allGuestNamesStr = guests.map(g => g.client_name).join(', ');
          const allGuestsDetailStr = guests.map(g => `${g.client_name} (${g.passport_number})`).join(', ');
          const hotel = (store.hotels || []).find(h => h.id === booking.hotel_id);
          if (hotel) {
            task.title = currentSegments.length > 1
              ? `Hotel Check-Out: ${allGuestNamesStr} (${hotel.name} • ${currentSegments.length} Hotels)`
              : `Hotel Check-Out: ${allGuestNamesStr} (${hotel.name})`;
            const itinerarySummary = currentSegments.length > 1
              ? `\nMulti-Hotel Stay Itinerary (${currentSegments.length} Hotels):\n` +
                currentSegments
                  .map((s, idx) => `  #${idx + 1} ${s.hotel_name}${s.room_type_name ? ` [${s.room_type_name}]` : ''}: ${s.check_in_date} → ${s.check_out_date}${s.note ? ` (${s.note})` : ''}`)
                  .join('\n')
              : '';
            task.description = `Scheduled checkout at ${hotel.name}${booking.room_type_name ? ` [${booking.room_type_name}]` : ''}.\nCheck-in: ${booking.check_in_date} → Final Check-out: ${booking.check_out_date}.${itinerarySummary}\nRoom Guests (${guests.length}): ${allGuestsDetailStr}.${booking.comment ? `\nComment/Notes: ${booking.comment}` : ''}`;
          }
          if (booking.check_out_date && booking.check_out_date !== oldCheckoutDate) {
            task.due_date = booking.check_out_date;
          }
          if (booking.status === 'Checked Out' && task.status !== 'Completed') {
            task.status = 'Completed';
            task.completed_at = new Date().toISOString();
          } else if ((booking.status === 'Confirmed' || booking.status === 'Checked In') && data.status !== undefined && task.status === 'Completed') {
            task.status = 'Pending';
            task.completed_at = null;
          }
          task.updated_at = new Date().toISOString();
          syncedTaskUpdate = {
            id: task.id,
            title: task.title,
            description: task.description,
            due_date: task.due_date,
            status: task.status,
            completed_at: task.completed_at,
          };
        }
      }
    }

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, booking.client_id, null);
      const { validRoomTypeId } = await ensureHotelAndRoomInMySQL(activePool, booking.hotel_id, booking.room_type_id);
      const safeCreatorId = resolveValidUserId(booking.created_by_user_id);

      const updateOrInsertBooking = async () => {
        const [res]: any = await activePool.query(
          `UPDATE hotel_bookings SET client_id = ?, additional_client_ids = ?, hotel_id = ?, room_type_id = ?, room_type_name = ?, check_in_date = ?, check_out_date = ?, guest_count = ?, room_count = ?, status = ?, comment = ?, special_requests = ?, total_price = ?, price_details = ?, stay_segments = ?, currency = ?, checkout_task_id = ?, updated_at = NOW() WHERE id = ?`,
          [booking.client_id, additionalClientsJson, booking.hotel_id, validRoomTypeId, booking.room_type_name, booking.check_in_date, booking.check_out_date, booking.guest_count, booking.room_count, booking.status, booking.comment, booking.special_requests, booking.total_price, booking.price_details || null, staySegmentsJson, booking.currency, booking.checkout_task_id, id]
        );
        if (!res || res.affectedRows === 0) {
          await activePool.query(
            `INSERT INTO hotel_bookings (id, booking_reference, client_id, additional_client_ids, hotel_id, room_type_id, room_type_name, check_in_date, check_out_date, guest_count, room_count, status, comment, special_requests, total_price, price_details, stay_segments, currency, checkout_task_id, created_by_user_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE
               client_id = VALUES(client_id), additional_client_ids = VALUES(additional_client_ids), hotel_id = VALUES(hotel_id),
               room_type_id = VALUES(room_type_id), room_type_name = VALUES(room_type_name),
               check_in_date = VALUES(check_in_date), check_out_date = VALUES(check_out_date),
               guest_count = VALUES(guest_count), room_count = VALUES(room_count), status = VALUES(status),
               comment = VALUES(comment), special_requests = VALUES(special_requests),
               total_price = VALUES(total_price), price_details = VALUES(price_details),
               stay_segments = VALUES(stay_segments), currency = VALUES(currency),
               checkout_task_id = VALUES(checkout_task_id), updated_at = NOW()`,
            [booking.id, booking.booking_reference, booking.client_id, additionalClientsJson, booking.hotel_id, validRoomTypeId, booking.room_type_name, booking.check_in_date, booking.check_out_date, booking.guest_count, booking.room_count, booking.status, booking.comment, booking.special_requests, booking.total_price, booking.price_details || null, staySegmentsJson, booking.currency, booking.checkout_task_id, safeCreatorId]
          );
        }
      };

      try {
        await updateOrInsertBooking();
      } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.code === 'ER_DATA_TOO_LONG') {
          await Promise.allSettled([
            activePool.query("ALTER TABLE hotel_bookings ADD COLUMN price_details VARCHAR(500) DEFAULT NULL").catch(() => {}),
            activePool.query("ALTER TABLE hotel_bookings MODIFY COLUMN price_details VARCHAR(500) DEFAULT NULL").catch(() => {}),
            activePool.query("ALTER TABLE hotel_bookings ADD COLUMN stay_segments LONGTEXT DEFAULT NULL").catch(() => {}),
            activePool.query("ALTER TABLE hotel_bookings ADD COLUMN additional_client_ids LONGTEXT DEFAULT NULL").catch(() => {}),
          ]);
          await updateOrInsertBooking();
        } else {
          throw err;
        }
      }
      if (cancelledTaskIdToDelete) {
        await activePool.query("DELETE FROM tasks WHERE id = ? AND status = 'Pending'", [cancelledTaskIdToDelete]).catch(() => {});
      } else if (syncedTaskUpdate) {
        await activePool.query(
          'UPDATE tasks SET title = ?, description = ?, due_date = ?, status = ?, completed_at = ?, updated_at = NOW() WHERE id = ?',
          [
            syncedTaskUpdate.title,
            syncedTaskUpdate.description,
            syncedTaskUpdate.due_date,
            syncedTaskUpdate.status,
            syncedTaskUpdate.completed_at ? new Date(syncedTaskUpdate.completed_at) : null,
            syncedTaskUpdate.id,
          ]
        ).catch(() => {});
      }
    }, { label: 'updateHotelBooking' });

    saveStore(store, true);
    this.logActivity(userId, 'UPDATE_HOTEL_BOOKING', 'HOTEL', id, `Updated hotel booking ${booking.booking_reference}`);
    return this.getHotelBookingById(id);
  },

  async deleteHotelBooking(id: number, userId = 1) {
    if (!store.hotel_bookings) return false;
    const idx = store.hotel_bookings.findIndex(b => b.id === id);
    if (idx === -1) return false;
    const [booking] = store.hotel_bookings.splice(idx, 1);

    // If associated checkout task is still pending, delete it
    if (booking.checkout_task_id) {
      const taskIdx = store.tasks.findIndex(t => t.id === booking.checkout_task_id);
      if (taskIdx !== -1 && store.tasks[taskIdx].status === 'Pending') {
        store.tasks.splice(taskIdx, 1);
      }
    }

    await runMySQLWrite(async (activePool) => {
      if (booking.checkout_task_id) {
        await activePool.query('DELETE FROM tasks WHERE id = ? AND status = "Pending"', [booking.checkout_task_id]).catch(() => {});
      }
      await activePool.query('DELETE FROM hotel_bookings WHERE id = ?', [id]);
    }, { label: 'deleteHotelBooking' });

    saveStore(store);

    this.logActivity(userId, 'DELETE_HOTEL_BOOKING', 'HOTEL', id, `Deleted hotel booking ${booking.booking_reference}`);
    return true;
  },

  // --------------------------------------------------------------------------
  // Recurring Visa Follow-up System (Client messaging & tasks)
  // --------------------------------------------------------------------------
  getFollowUps(filters?: { clientId?: number; status?: string; cadence?: string; search?: string }) {
    if (!store.follow_ups) store.follow_ups = [];
    let list = [...store.follow_ups];

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    if (filters?.clientId) {
      list = list.filter(f => f.client_id === filters.clientId);
    }
    if (filters?.status && filters.status !== 'all') {
      list = list.filter(f => f.status === filters.status);
    }
    if (filters?.cadence && filters.cadence !== 'all') {
      list = list.filter(f => f.cadence === filters.cadence);
    }
    if (filters?.search) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(f => {
        const client = clientById.get(f.client_id);
        return (
          f.title.toLowerCase().includes(q) ||
          f.reason.toLowerCase().includes(q) ||
          (f.notes && f.notes.toLowerCase().includes(q)) ||
          (client && (
            client.full_name.toLowerCase().includes(q) ||
            client.passport_number.toLowerCase().includes(q) ||
            client.client_id.toLowerCase().includes(q) ||
            (client.phone && client.phone.toLowerCase().includes(q)) ||
            (client.whatsapp && client.whatsapp.toLowerCase().includes(q))
          ))
        );
      });
    }

    return list.map(f => {
      const client = clientById.get(f.client_id);
      const assignedUser = f.assigned_user_id ? userById.get(f.assigned_user_id) : null;
      const createdUser = f.created_by_user_id ? userById.get(f.created_by_user_id) : null;

      return {
        ...f,
        client_name: client?.full_name || 'Unknown Client',
        client_code: client?.client_id || '',
        passport_number: client?.passport_number || '',
        client_phone: client?.phone || null,
        client_whatsapp: client?.whatsapp || null,
        client_photo_url: client?.photo_url || null,
        assigned_user_name: assignedUser?.name || null,
        created_by_user_name: createdUser?.name || null,
      };
    }).sort((a, b) => {
      const aComp = a.status === 'Completed' ? 1 : 0;
      const bComp = b.status === 'Completed' ? 1 : 0;
      if (aComp !== bComp) return aComp - bComp;
      return new Date(a.due_date).getTime() - new Date(b.due_date).getTime();
    });
  },

  getFollowUpById(id: number) {
    if (!store.follow_ups) return null;
    const f = store.follow_ups.find(item => Number(item.id) === Number(id));
    if (!f) return null;
    const client = store.clients.find(c => c.id === f.client_id);
    const assignedUser = f.assigned_user_id ? store.users.find(u => u.id === f.assigned_user_id) : null;
    const createdUser = f.created_by_user_id ? store.users.find(u => u.id === f.created_by_user_id) : null;

    return {
      ...f,
      client_name: client?.full_name || 'Unknown Client',
      client_code: client?.client_id || '',
      passport_number: client?.passport_number || '',
      client_phone: client?.phone || null,
      client_whatsapp: client?.whatsapp || null,
      client_photo_url: client?.photo_url || null,
      assigned_user_name: assignedUser?.name || null,
      created_by_user_name: createdUser?.name || null,
    };
  },

  async createFollowUp(data: {
    client_id: number;
    title?: string;
    reason: string;
    channel?: 'WhatsApp' | 'Phone Call' | 'WeChat' | 'Email' | 'SMS';
    cadence?: '1 Month' | '2 Months' | '3 Months' | '6 Months' | 'One-time';
    due_date: string;
    notes?: string | null;
    message_template?: string | null;
    priority?: 'Low' | 'Normal' | 'High' | 'Urgent';
    assigned_user_id?: number | null;
  }, userId = 1) {
    if (!store.follow_ups) store.follow_ups = [];

    const client = store.clients.find(c => c.id === data.client_id);
    if (!client) throw new Error('Client not found');

    const channel = data.channel || 'WhatsApp';
    const cadence = data.cadence || '1 Month';
    const reason = data.reason || 'Recurring Visa Renewal Check';
    const priority = data.priority || 'Normal';
    const title = data.title && data.title.trim() ? data.title.trim() : `${channel}: ${reason}`;
    const now = new Date().toISOString();

    const id = nextEntityId('follow_ups', store.follow_ups);

    // AUTOMATIC TASK CREATION: Follow-ups are automatically added as tasks on the calendar!
    const taskId = nextEntityId('tasks', store.tasks);
    const taskTitle = `[Follow-up] ${client.full_name}: ${title}`;
    const taskDesc = `Channel: ${channel} | Cadence: ${cadence}\nReason: ${reason}\nClient: ${client.full_name} (${client.passport_number})\nContact: ${client.whatsapp || client.phone || 'N/A'}${data.notes ? `\nNotes: ${data.notes}` : ''}${data.message_template ? `\nSuggested Message:\n${data.message_template}` : ''}`;

    const linkedTask: Task = {
      id: taskId,
      title: taskTitle,
      description: taskDesc,
      client_id: client.id,
      application_id: null,
      assigned_user_id: data.assigned_user_id || userId || 1,
      due_date: data.due_date,
      priority,
      status: 'Pending',
      is_delivery_task: 0,
      completed_at: null,
      created_at: now,
      updated_at: now,
    };
    store.tasks.push(linkedTask);

    const followUp: FollowUp = {
      id,
      client_id: data.client_id,
      title,
      reason,
      channel,
      cadence,
      due_date: data.due_date,
      notes: data.notes ? data.notes.trim() : null,
      message_template: data.message_template ? data.message_template.trim() : null,
      status: 'Pending',
      priority,
      task_id: taskId,
      assigned_user_id: data.assigned_user_id || userId || 1,
      completed_at: null,
      completed_notes: null,
      created_by_user_id: userId,
      created_at: now,
      updated_at: now,
    };

    store.follow_ups.push(followUp);

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, client.id, null);
      const safeAssignedId = resolveValidUserId(followUp.assigned_user_id);
      const safeCreatedById = resolveValidUserId(followUp.created_by_user_id);

      await activePool.query(
        `INSERT INTO tasks (id, title, description, client_id, application_id, assigned_user_id, due_date, priority, status, is_delivery_task, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'Pending', 0, NOW(), NOW())
         ON DUPLICATE KEY UPDATE title = VALUES(title), due_date = VALUES(due_date), updated_at = NOW()`,
        [taskId, taskTitle, taskDesc, client.id, safeAssignedId, data.due_date, priority]
      );

      await activePool.query(
        `INSERT INTO follow_ups (id, client_id, title, reason, channel, cadence, due_date, notes, message_template, status, priority, task_id, assigned_user_id, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, ?, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           title = VALUES(title), due_date = VALUES(due_date), status = VALUES(status), updated_at = NOW()`,
        [
          followUp.id,
          followUp.client_id,
          followUp.title,
          followUp.reason,
          followUp.channel,
          followUp.cadence,
          followUp.due_date,
          followUp.notes,
          followUp.message_template,
          followUp.priority,
          followUp.task_id,
          safeAssignedId,
          safeCreatedById,
        ]
      );
    }, { label: 'createFollowUp' });

    saveStore(store);
    this.logActivity(
      userId,
      'CREATE_FOLLOW_UP',
      'FOLLOW_UP',
      id,
      `Scheduled follow-up with ${client.full_name} (${cadence} via ${channel}) due on ${data.due_date}`
    );

    return this.getFollowUpById(id);
  },

  async updateFollowUp(id: number, data: Partial<FollowUp>, userId = 1) {
    if (!store.follow_ups) return null;
    const fu = store.follow_ups.find(f => Number(f.id) === Number(id));
    if (!fu) return null;

    if (data.title !== undefined) fu.title = data.title.trim();
    if (data.reason !== undefined) fu.reason = data.reason.trim();
    if (data.channel !== undefined) fu.channel = data.channel;
    if (data.cadence !== undefined) fu.cadence = data.cadence;
    if (data.due_date !== undefined) fu.due_date = data.due_date;
    if (data.notes !== undefined) fu.notes = data.notes?.trim() || null;
    if (data.message_template !== undefined) fu.message_template = data.message_template?.trim() || null;
    if (data.priority !== undefined) fu.priority = data.priority;
    if (data.assigned_user_id !== undefined) fu.assigned_user_id = data.assigned_user_id;

    if (data.status !== undefined) {
      fu.status = data.status;
      fu.completed_at = data.status === 'Completed' ? (fu.completed_at || new Date().toISOString()) : null;
    }
    if (data.completed_notes !== undefined) fu.completed_notes = data.completed_notes?.trim() || null;
    fu.updated_at = new Date().toISOString();

    // Synchronize linked task in tasks table
    if (fu.task_id) {
      const task = store.tasks.find(t => t.id === fu.task_id);
      if (task) {
        if (data.due_date) task.due_date = data.due_date;
        if (data.priority) task.priority = data.priority;
        if (data.assigned_user_id !== undefined) task.assigned_user_id = data.assigned_user_id;
        if (data.status !== undefined) {
          task.status = data.status === 'Completed' ? 'Completed' : 'Pending';
          task.completed_at = data.status === 'Completed' ? (task.completed_at || new Date().toISOString()) : null;
        }
        task.updated_at = new Date().toISOString();
      }
    }

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, fu.client_id, null);
      const safeAssignedId = resolveValidUserId(fu.assigned_user_id);
      const safeCreatedById = resolveValidUserId(fu.created_by_user_id);

      const [res]: any = await activePool.query(
        `UPDATE follow_ups SET
          title = ?, reason = ?, channel = ?, cadence = ?, due_date = ?,
          notes = ?, message_template = ?, status = ?, priority = ?,
          assigned_user_id = ?, completed_at = ?, completed_notes = ?, updated_at = NOW()
         WHERE id = ?`,
        [
          fu.title,
          fu.reason,
          fu.channel,
          fu.cadence,
          fu.due_date,
          fu.notes,
          fu.message_template,
          fu.status,
          fu.priority,
          safeAssignedId,
          fu.completed_at ? new Date(fu.completed_at) : null,
          fu.completed_notes,
          id,
        ]
      );

      if (!res || res.affectedRows === 0) {
        await activePool.query(
          `INSERT INTO follow_ups (id, client_id, title, reason, channel, cadence, due_date, notes, message_template, status, priority, task_id, assigned_user_id, completed_at, completed_notes, created_by_user_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
           ON DUPLICATE KEY UPDATE
             title = VALUES(title), reason = VALUES(reason), channel = VALUES(channel), cadence = VALUES(cadence),
             due_date = VALUES(due_date), notes = VALUES(notes), message_template = VALUES(message_template),
             status = VALUES(status), priority = VALUES(priority), assigned_user_id = VALUES(assigned_user_id),
             completed_at = VALUES(completed_at), completed_notes = VALUES(completed_notes), updated_at = NOW()`,
          [
            fu.id,
            fu.client_id,
            fu.title,
            fu.reason,
            fu.channel,
            fu.cadence,
            fu.due_date,
            fu.notes,
            fu.message_template,
            fu.status,
            fu.priority,
            fu.task_id,
            safeAssignedId,
            fu.completed_at ? new Date(fu.completed_at) : null,
            fu.completed_notes,
            safeCreatedById,
          ]
        );
      }

      if (fu.task_id) {
        await activePool.query(
          `UPDATE tasks SET due_date = ?, priority = ?, status = ?, completed_at = ?, updated_at = NOW() WHERE id = ?`,
          [
            fu.due_date,
            fu.priority,
            fu.status === 'Completed' ? 'Completed' : 'Pending',
            fu.completed_at ? new Date(fu.completed_at) : null,
            fu.task_id,
          ]
        ).catch(() => {});
      }
    }, { label: 'updateFollowUp' });

    saveStore(store);
    this.logActivity(userId, 'UPDATE_FOLLOW_UP', 'FOLLOW_UP', id, `Updated follow-up: ${fu.title} (${fu.status})`);
    return this.getFollowUpById(id);
  },

  async completeFollowUp(id: number, data?: {
    completed_notes?: string;
    schedule_next?: boolean;
    next_cadence?: '1 Month' | '2 Months' | '3 Months' | '6 Months' | 'One-time';
    next_due_date?: string;
  }, userId = 1) {
    const updated = await this.updateFollowUp(id, {
      status: 'Completed',
      completed_notes: data?.completed_notes || 'Follow-up marked completed by staff.',
    }, userId);

    if (!updated) return null;

    let nextFollowUp = null;
    if (data?.schedule_next) {
      const targetCadence = data.next_cadence || updated.cadence || '1 Month';
      let nextDate = data.next_due_date;
      if (!nextDate) {
        const baseDate = new Date(updated.due_date || new Date().toISOString());
        if (isNaN(baseDate.getTime())) {
          baseDate.setTime(Date.now());
        }
        if (targetCadence === '1 Month') {
          baseDate.setDate(baseDate.getDate() + 30);
        } else if (targetCadence === '2 Months') {
          baseDate.setDate(baseDate.getDate() + 60);
        } else if (targetCadence === '3 Months') {
          baseDate.setDate(baseDate.getDate() + 90);
        } else if (targetCadence === '6 Months') {
          baseDate.setDate(baseDate.getDate() + 180);
        } else {
          baseDate.setDate(baseDate.getDate() + 30);
        }
        nextDate = baseDate.toISOString().split('T')[0];
      }

      nextFollowUp = await this.createFollowUp({
        client_id: updated.client_id,
        title: updated.title,
        reason: updated.reason,
        channel: updated.channel,
        cadence: targetCadence,
        due_date: nextDate,
        notes: updated.notes,
        message_template: updated.message_template,
        priority: updated.priority,
        assigned_user_id: updated.assigned_user_id,
      }, userId);
    }

    return {
      completed_follow_up: updated,
      next_follow_up: nextFollowUp,
    };
  },

  async deleteFollowUp(id: number, userId = 1) {
    if (!store.follow_ups) store.follow_ups = [];
    const numId = Number(id);
    if (isNaN(numId)) return false;

    const idx = store.follow_ups.findIndex(f => Number(f.id) === numId);
    const fu = idx !== -1 ? store.follow_ups[idx] : null;
    const taskId = fu ? fu.task_id : null;
    const title = fu ? fu.title : `Follow-up #${numId}`;

    if (idx !== -1) {
      store.follow_ups.splice(idx, 1);
    }

    if (taskId) {
      const taskIdx = store.tasks.findIndex(t => Number(t.id) === Number(taskId));
      if (taskIdx !== -1) {
        store.tasks.splice(taskIdx, 1);
      }
    }

    await runMySQLWrite(async (activePool) => {
      if (taskId) {
        await activePool.query('DELETE FROM tasks WHERE id = ?', [taskId]).catch(() => {});
      }
      await activePool.query('DELETE FROM follow_ups WHERE id = ?', [numId]);
    }, { label: 'deleteFollowUp' });

    saveStore(store);

    this.logActivity(userId, 'DELETE_FOLLOW_UP', 'FOLLOW_UP', numId, `Deleted follow-up: ${title}`);
    return true;
  },

  // Dashboard Statistics
  getDashboardMetrics() {
    const today = new Date().toISOString().split('T')[0];

    const totalClients = store.clients.length;
    let activeApplications = 0;

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const vtById = new Map<number, VisaType>();
    for (const vt of store.visa_types) vtById.set(vt.id, vt);

    const attentionSet = new Set(['File Missing', 'Need to Prepare', 'Modify', 'Rejected', 'Pending Collection']);
    const appsRequiringAttention: any[] = [];
    const latestAppByClient = new Map<number, VisaApplication>();

    for (const a of store.visa_applications) {
      if (a.status !== 'Rejected' && a.status !== 'Returned') {
        activeApplications++;
      }
      const prevApp = latestAppByClient.get(a.client_id);
      if (!prevApp || Number(a.id) >= Number(prevApp.id)) {
        latestAppByClient.set(a.client_id, a);
      }
      const isMissingDeliveryDate =
        a.status === 'Online Review Completed' && (!a.delivery_date || !String(a.delivery_date).trim());
      if (attentionSet.has(a.status) || isMissingDeliveryDate) {
        const client = clientById.get(a.client_id);
        const vt = vtById.get(a.visa_type_id);
        appsRequiringAttention.push({
          ...a,
          client_name: client?.full_name || 'Client',
          passport_number: client?.passport_number || '',
          visa_type_name: vt?.name || '',
        });
      }
    }

    let todayTasks = 0;
    let overdueTasks = 0;
    let upcomingTasks = 0;
    for (const t of store.tasks) {
      if (t.status !== 'Pending') continue;
      const due = t.due_date ? String(t.due_date).slice(0, 10) : '';
      if (!due) continue;
      if (due === today) todayTasks++;
      else if (due < today) overdueTasks++;
      else upcomingTasks++;
    }

    const getCreatedTimestamp = (c: Client): number => {
      if (!c.created_at) return 0;
      const raw = String(c.created_at).trim();
      const normalized = raw.includes(' ') && !raw.includes('T') ? raw.replace(' ', 'T') : raw;
      const t = new Date(normalized).getTime();
      return isNaN(t) ? 0 : t;
    };

    const recentClients = [...store.clients]
      .sort(
        (a, b) =>
          getCreatedTimestamp(b) - getCreatedTimestamp(a) ||
          Number(b.id) - Number(a.id)
      )
      .slice(0, 6)
      .map(c => ({
        ...c,
        active_status: latestAppByClient.get(c.id)?.status || 'New',
      }));

    const recentActivity = this.getActivityLogs(8);

    return {
      total_clients: totalClients,
      active_applications: activeApplications,
      today_tasks: todayTasks,
      overdue_tasks: overdueTasks,
      upcoming_tasks: upcomingTasks,
      apps_requiring_attention: appsRequiringAttention,
      recent_clients: recentClients,
      recent_activity: recentActivity,
    };
  },

  // --------------------------------------------------------------------------
  // Data Purge & Historical Storage Management (Preserves Clients)
  // --------------------------------------------------------------------------
  previewPurgeData(options: {
    startDate?: string;
    endDate?: string;
    targets: {
      applications?: boolean;
      hotel_bookings?: boolean;
      tasks?: boolean;
      follow_ups?: boolean;
      status_history?: boolean;
      activity_logs?: boolean;
    };
  }) {
    const { startDate, endDate } = options;
    const targets = options.targets || {};

    const normalizeDateStr = (dateVal?: any): string | null => {
      if (!dateVal) return null;
      if (dateVal instanceof Date) {
        if (isNaN(dateVal.getTime())) return null;
        return dateVal.toISOString().slice(0, 10);
      }
      if (typeof dateVal === 'number') {
        const d = new Date(dateVal);
        return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
      }
      const s = String(dateVal).trim();
      if (!s || s === 'null' || s === 'undefined') return null;
      if (s.includes('T')) return s.split('T')[0];
      if (s.includes(' ')) return s.split(' ')[0];
      return s.slice(0, 10);
    };

    const normStartDate = normalizeDateStr(startDate);
    const normEndDate = normalizeDateStr(endDate);

    const isDateInRange = (dateVal?: any) => {
      const d = normalizeDateStr(dateVal);
      if (!d) return false;
      if (normStartDate && d < normStartDate) return false;
      if (normEndDate && d > normEndDate) return false;
      return true;
    };

    let matchingApps = 0;
    let matchingBookings = 0;
    let matchingTasks = 0;
    let matchingFollowUps = 0;
    let matchingHistory = 0;
    let matchingLogs = 0;

    if (targets.applications) {
      matchingApps = (store.visa_applications || []).filter(a => isDateInRange(a.created_at) || isDateInRange(a.updated_at)).length;
    }

    if (targets.hotel_bookings) {
      matchingBookings = (store.hotel_bookings || []).filter(
        b => isDateInRange(b.created_at) || isDateInRange(b.check_in_date) || isDateInRange(b.check_out_date)
      ).length;
    }

    if (targets.tasks) {
      matchingTasks = (store.tasks || []).filter(t => isDateInRange(t.created_at) || isDateInRange(t.due_date)).length;
    }

    if (targets.follow_ups) {
      matchingFollowUps = (store.follow_ups || []).filter(
        f => isDateInRange(f.created_at) || isDateInRange(f.due_date) || isDateInRange(f.completed_at)
      ).length;
    }

    if (targets.status_history) {
      matchingHistory = (store.application_status_history || []).filter(h => isDateInRange(h.created_at || (h as any).changed_at)).length;
    }

    if (targets.activity_logs) {
      matchingLogs = (store.activity_logs || []).filter(l => isDateInRange(l.created_at)).length;
    }

    const totalToDelete = matchingApps + matchingBookings + matchingTasks + matchingFollowUps + matchingHistory + matchingLogs;

    return {
      date_range: {
        start_date: normStartDate || 'Beginning of time',
        end_date: normEndDate || 'Latest record',
      },
      counts: {
        applications: matchingApps,
        hotel_bookings: matchingBookings,
        tasks: matchingTasks,
        follow_ups: matchingFollowUps,
        status_history: matchingHistory,
        activity_logs: matchingLogs,
        total: totalToDelete,
      },
      clients_preserved: (store.clients || []).length,
      current_records: {
        clients: (store.clients || []).length,
        applications: (store.visa_applications || []).length,
        hotel_bookings: (store.hotel_bookings || []).length,
        tasks: (store.tasks || []).length,
        follow_ups: (store.follow_ups || []).length,
        status_history: (store.application_status_history || []).length,
        activity_logs: (store.activity_logs || []).length,
      },
    };
  },

  async purgeData(
    options: {
      startDate?: string;
      endDate?: string;
      targets: {
        applications?: boolean;
        hotel_bookings?: boolean;
        tasks?: boolean;
        follow_ups?: boolean;
        status_history?: boolean;
        activity_logs?: boolean;
      };
    },
    operatorId: number = 1
  ) {
    const { startDate, endDate } = options;
    const targets = options.targets || {};

    const normalizeDateStr = (dateVal?: any): string | null => {
      if (!dateVal) return null;
      if (dateVal instanceof Date) {
        if (isNaN(dateVal.getTime())) return null;
        return dateVal.toISOString().slice(0, 10);
      }
      if (typeof dateVal === 'number') {
        const d = new Date(dateVal);
        return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
      }
      const s = String(dateVal).trim();
      if (!s || s === 'null' || s === 'undefined') return null;
      if (s.includes('T')) return s.split('T')[0];
      if (s.includes(' ')) return s.split(' ')[0];
      return s.slice(0, 10);
    };

    const normStartDate = normalizeDateStr(startDate);
    const normEndDate = normalizeDateStr(endDate);

    const isDateInRange = (dateVal?: any) => {
      const d = normalizeDateStr(dateVal);
      if (!d) return false;
      if (normStartDate && d < normStartDate) return false;
      if (normEndDate && d > normEndDate) return false;
      return true;
    };

    let deletedAppsCount = 0;
    let deletedBookingsCount = 0;
    let deletedTasksCount = 0;
    let deletedFollowUpsCount = 0;
    let deletedHistoryCount = 0;
    let deletedLogsCount = 0;

    const deletedAppIdList: number[] = [];
    const deletedBookingIdList: number[] = [];
    const deletedTaskIdSet = new Set<number>();
    const deletedFollowUpIdList: number[] = [];
    const deletedHistoryIdList: number[] = [];
    const deletedLogIdList: number[] = [];
    const clearedFollowUpTaskIdList: number[] = [];

    // 1. Purge Visa Applications & cascaded tasks/comments/history
    if (targets.applications) {
      const appsToKeep: VisaApplication[] = [];
      const deletedAppIds = new Set<number>();

      for (const app of store.visa_applications || []) {
        if (isDateInRange(app.created_at) || isDateInRange(app.updated_at)) {
          deletedAppIds.add(app.id);
          deletedAppIdList.push(app.id);
          deletedAppsCount++;
        } else {
          appsToKeep.push(app);
        }
      }

      store.visa_applications = appsToKeep;

      if (deletedAppIds.size > 0) {
        store.comments = (store.comments || []).filter(c => !c.application_id || !deletedAppIds.has(c.application_id));
        store.application_status_history = (store.application_status_history || []).filter(h => !deletedAppIds.has(h.application_id));
        store.tasks = (store.tasks || []).filter(t => {
          if (t.application_id && deletedAppIds.has(t.application_id)) {
            deletedTaskIdSet.add(Number(t.id));
            return false;
          }
          return true;
        });
      }
    }

    // 2. Purge Hotel Bookings & linked checkout tasks
    if (targets.hotel_bookings) {
      const bookingsToKeep: HotelBooking[] = [];
      const deletedCheckoutTaskIds = new Set<number>();

      for (const b of store.hotel_bookings || []) {
        if (isDateInRange(b.created_at) || isDateInRange(b.check_in_date) || isDateInRange(b.check_out_date)) {
          deletedBookingIdList.push(b.id);
          deletedBookingsCount++;
          if (b.checkout_task_id) {
            deletedCheckoutTaskIds.add(b.checkout_task_id);
            deletedTaskIdSet.add(Number(b.checkout_task_id));
          }
        } else {
          bookingsToKeep.push(b);
        }
      }

      store.hotel_bookings = bookingsToKeep;

      if (deletedCheckoutTaskIds.size > 0) {
        store.tasks = (store.tasks || []).filter(t => !deletedCheckoutTaskIds.has(t.id));
      }
    }

    // 3. Purge Tasks in Date Range
    if (targets.tasks) {
      const tasksToKeep: Task[] = [];
      const deletedTaskIds = new Set<number>();
      for (const task of store.tasks || []) {
        if (isDateInRange(task.created_at) || isDateInRange(task.due_date)) {
          deletedTasksCount++;
          deletedTaskIds.add(Number(task.id));
          deletedTaskIdSet.add(Number(task.id));
        } else {
          tasksToKeep.push(task);
        }
      }
      store.tasks = tasksToKeep;

      if (store.follow_ups && deletedTaskIds.size > 0) {
        store.follow_ups.forEach(f => {
          if (f.task_id && deletedTaskIds.has(Number(f.task_id))) {
            f.task_id = null;
            clearedFollowUpTaskIdList.push(f.id);
          }
        });
      }
    }

    // 4. Purge Follow-up Reminders & History in Date Range
    if (targets.follow_ups) {
      const followUpsToKeep: FollowUp[] = [];
      const deletedFollowUpTaskIds = new Set<number>();

      for (const fu of store.follow_ups || []) {
        if (
          isDateInRange(fu.created_at) ||
          isDateInRange(fu.due_date) ||
          isDateInRange(fu.completed_at)
        ) {
          deletedFollowUpIdList.push(fu.id);
          deletedFollowUpsCount++;
          if (fu.task_id) {
            deletedFollowUpTaskIds.add(Number(fu.task_id));
            deletedTaskIdSet.add(Number(fu.task_id));
          }
        } else {
          followUpsToKeep.push(fu);
        }
      }

      store.follow_ups = followUpsToKeep;

      if (deletedFollowUpTaskIds.size > 0) {
        store.tasks = (store.tasks || []).filter(t => !deletedFollowUpTaskIds.has(Number(t.id)));
      }
    }

    // 5. Purge Status Audit History in Date Range
    if (targets.status_history) {
      const historyToKeep: ApplicationStatusHistory[] = [];
      for (const item of store.application_status_history || []) {
        if (isDateInRange(item.created_at || (item as any).changed_at)) {
          deletedHistoryIdList.push(item.id);
          deletedHistoryCount++;
        } else {
          historyToKeep.push(item);
        }
      }
      store.application_status_history = historyToKeep;
    }

    // 6. Purge Activity Logs in Date Range
    if (targets.activity_logs) {
      const logsToKeep: ActivityLog[] = [];
      for (const item of store.activity_logs || []) {
        if (isDateInRange(item.created_at)) {
          deletedLogIdList.push(item.id);
          deletedLogsCount++;
        } else {
          logsToKeep.push(item);
        }
      }
      store.activity_logs = logsToKeep;
    }

    const allDeletedTaskIds = Array.from(deletedTaskIdSet);
    const deleteByIdChunks = async (conn: mysql.PoolConnection, table: string, column: string, ids: number[]) => {
      if (ids.length === 0) return;
      const chunkSize = 500;
      for (let i = 0; i < ids.length; i += chunkSize) {
        const chunk = ids.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => '?').join(',');
        await conn.query(`DELETE FROM \`${table}\` WHERE \`${column}\` IN (${placeholders})`, chunk);
      }
    };

    await runMySQLWrite(async (activePool) => {
      const conn = await activePool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query('SET FOREIGN_KEY_CHECKS = 0');

        if (deletedAppIdList.length > 0) {
          await deleteByIdChunks(conn, 'application_status_history', 'application_id', deletedAppIdList).catch(() => {});
          await deleteByIdChunks(conn, 'comments', 'application_id', deletedAppIdList).catch(() => {});
          await deleteByIdChunks(conn, 'tasks', 'application_id', deletedAppIdList).catch(() => {});
          await deleteByIdChunks(conn, 'visa_applications', 'id', deletedAppIdList).catch(() => {});
        }
        if (deletedBookingIdList.length > 0) {
          await deleteByIdChunks(conn, 'hotel_bookings', 'id', deletedBookingIdList).catch(() => {});
        }
        if (clearedFollowUpTaskIdList.length > 0) {
          const chunkSize = 500;
          for (let i = 0; i < clearedFollowUpTaskIdList.length; i += chunkSize) {
            const chunk = clearedFollowUpTaskIdList.slice(i, i + chunkSize);
            const placeholders = chunk.map(() => '?').join(',');
            await conn.query(`UPDATE follow_ups SET task_id = NULL WHERE id IN (${placeholders})`, chunk).catch(() => {});
          }
        }
        if (allDeletedTaskIds.length > 0) {
          await deleteByIdChunks(conn, 'tasks', 'id', allDeletedTaskIds).catch(() => {});
        }
        if (deletedFollowUpIdList.length > 0) {
          await deleteByIdChunks(conn, 'follow_ups', 'id', deletedFollowUpIdList).catch(() => {});
        }
        if (deletedHistoryIdList.length > 0) {
          await deleteByIdChunks(conn, 'application_status_history', 'id', deletedHistoryIdList).catch(() => {});
        }
        if (deletedLogIdList.length > 0) {
          await deleteByIdChunks(conn, 'activity_logs', 'id', deletedLogIdList).catch(() => {});
        }

        await conn.commit();
      } catch (err) {
        await conn.rollback().catch(() => {});
        throw err;
      } finally {
        await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
        conn.release();
      }
    }, { label: 'purgeData' });

    saveStore(store);

    const rangeDescription = startDate && endDate
      ? `from ${startDate} to ${endDate}`
      : startDate
      ? `since ${startDate}`
      : endDate
      ? `up to ${endDate}`
      : 'all historical records';

    const totalPurged = deletedAppsCount + deletedBookingsCount + deletedTasksCount + deletedFollowUpsCount + deletedHistoryCount + deletedLogsCount;

    this.logActivity(
      operatorId,
      'PURGE_DATA',
      'SYSTEM',
      operatorId,
      `Purged ${totalPurged} historical records ${rangeDescription}. Clients preserved: ${store.clients.length}.`
    );

    return {
      success: true,
      purged_counts: {
        applications: deletedAppsCount,
        hotel_bookings: deletedBookingsCount,
        tasks: deletedTasksCount,
        follow_ups: deletedFollowUpsCount,
        status_history: deletedHistoryCount,
        activity_logs: deletedLogsCount,
        total: totalPurged,
      },
      clients_preserved: store.clients.length,
      current_records: {
        clients: store.clients.length,
        applications: store.visa_applications.length,
        hotel_bookings: store.hotel_bookings.length,
        tasks: store.tasks.length,
        follow_ups: (store.follow_ups || []).length,
        status_history: store.application_status_history.length,
        activity_logs: store.activity_logs.length,
      },
    };
  },

  // --------------------------------------------------------------------------
  // System Settings & Secret Login Access URL Management
  // --------------------------------------------------------------------------
  getSettings(): Setting[] {
    if (!store.settings) {
      store.settings = [];
    }
    return store.settings;
  },

  getSetting(key: string, defaultValue = ''): string {
    if (!store.settings) {
      store.settings = [];
    }
    const item = store.settings.find(s => s.setting_key === key);
    return item ? item.setting_value : defaultValue;
  },

  async setSetting(key: string, value: string): Promise<void> {
    if (!store.settings) {
      store.settings = [];
    }
    const now = new Date().toISOString();
    const existing = store.settings.find(s => s.setting_key === key);
    if (existing) {
      existing.setting_value = value;
      existing.updated_at = now;
    } else {
      const id = nextEntityId('settings', store.settings);
      store.settings.push({
        id,
        setting_key: key,
        setting_value: value,
        updated_at: now,
      });
    }

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        'INSERT INTO `settings` (`setting_key`, `setting_value`, `updated_at`) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE `setting_value` = VALUES(`setting_value`), `updated_at` = NOW()',
        [key, value]
      );
    }, { label: 'setSetting' });

    saveStore(store);
  },

  getSecretLoginSettings(): { enabled: boolean; secretKey: string; loginPath: string } {
    const enabledVal = this.getSetting('secret_login_enabled', '1');
    const secretKeyVal = this.getSetting('secret_login_key', 'sn-secure-staff-2026');
    const enabled = enabledVal === '1' || enabledVal === 'true';
    const secretKey = secretKeyVal || 'sn-secure-staff-2026';
    return {
      enabled,
      secretKey,
      loginPath: `/access/${secretKey}`,
    };
  },

  async updateSecretLoginSettings(
    enabled: boolean,
    secretKey: string,
    operatorId: number = 1
  ): Promise<{ enabled: boolean; secretKey: string; loginPath: string }> {
    const cleanKey =
      secretKey
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-')
        .replace(/^-+|-+$/g, '') || 'sn-secure-staff-2026';

    await this.setSetting('secret_login_enabled', enabled ? '1' : '0');
    await this.setSetting('secret_login_key', cleanKey);

    this.logActivity(
      operatorId,
      'UPDATE_SECURITY',
      'SETTINGS',
      null,
      `Updated Secret Login URL configuration: Protection ${enabled ? 'Enabled' : 'Disabled'}, Access Key: "${cleanKey}"`
    );

    return {
      enabled,
      secretKey: cleanKey,
      loginPath: `/access/${cleanKey}`,
    };
  },

  // --------------------------------------------------------------------------
  // 1-Click Full SQL Database Backup & Restore Engine
  // --------------------------------------------------------------------------
  generateFullSqlDump(): string {
    const timestamp = new Date().toISOString();
    let sql = `-- ========================================================\n`;
    sql += `-- SN Travels Agency — Full Database Backup\n`;
    sql += `-- Generated: ${timestamp}\n`;
    sql += `-- Engine: MySQL / MariaDB (phpMyAdmin Compatible)\n`;
    sql += `-- Total Clients: ${store.clients.length} | Applications: ${store.visa_applications.length}\n`;
    sql += `-- ========================================================\n\n`;
    sql += `SET NAMES utf8mb4;\n`;
    sql += `SET FOREIGN_KEY_CHECKS = 0;\n\n`;

    const escapeSql = (val: any): string => {
      if (val === null || val === undefined) return 'NULL';
      if (typeof val === 'number') return String(val);
      if (typeof val === 'boolean') return val ? '1' : '0';
      const str = String(val)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\0/g, '\\0')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r');
      return `'${str}'`;
    };

    const TABLE_COLUMNS: Record<string, string[]> = {
      users: ['id', 'name', 'email', 'password_hash', 'role', 'is_active', 'last_login_at', 'created_at', 'updated_at'],
      countries: ['id', 'name', 'code', 'is_active', 'created_at'],
      client_custom_fields: ['id', 'field_name', 'field_label', 'field_type', 'field_options', 'is_required', 'is_active', 'display_order', 'created_at', 'updated_at'],
      client_email_templates: ['id', 'name', 'category', 'subject', 'body', 'is_active', 'display_order', 'created_at', 'updated_at'],
      clients: ['id', 'client_id', 'full_name', 'passport_number', 'country', 'phone', 'whatsapp', 'email', 'date_of_birth', 'address', 'occupation', 'notes', 'google_drive_url', 'photo_url', 'created_at', 'updated_at'],
      client_custom_field_values: ['id', 'client_id', 'field_id', 'value', 'updated_at'],
      visa_types: ['id', 'name', 'description', 'is_active', 'display_order', 'created_at', 'updated_at'],
      visa_applications: ['id', 'application_id', 'client_id', 'visa_type_id', 'status', 'delivery_date', 'notes', 'assigned_user_id', 'created_at', 'updated_at'],
      application_status_history: ['id', 'application_id', 'old_status', 'new_status', 'delivery_date', 'changed_by_user_id', 'notes', 'created_at'],
      tasks: ['id', 'title', 'description', 'client_id', 'application_id', 'assigned_user_id', 'due_date', 'priority', 'status', 'is_delivery_task', 'completed_at', 'created_at', 'updated_at'],
      comments: ['id', 'client_id', 'application_id', 'user_id', 'message', 'created_at'],
      activity_logs: ['id', 'user_id', 'action', 'entity_type', 'entity_id', 'description', 'created_at'],
      hotels: ['id', 'name', 'city', 'address', 'star_rating', 'phone', 'email', 'notes', 'is_active', 'created_at', 'updated_at'],
      hotel_rooms: ['id', 'hotel_id', 'name', 'price_per_night', 'currency', 'capacity', 'description', 'is_active', 'created_at', 'updated_at'],
      hotel_bookings: ['id', 'booking_reference', 'client_id', 'additional_client_ids', 'hotel_id', 'room_type_id', 'room_type_name', 'check_in_date', 'check_out_date', 'guest_count', 'room_count', 'status', 'comment', 'special_requests', 'total_price', 'price_details', 'stay_segments', 'currency', 'checkout_task_id', 'created_by_user_id', 'created_at', 'updated_at'],
      follow_ups: ['id', 'client_id', 'title', 'reason', 'channel', 'cadence', 'due_date', 'notes', 'message_template', 'priority', 'status', 'task_id', 'assigned_user_id', 'completed_at', 'completed_notes', 'created_at', 'updated_at'],
      invoice_settings: ['id', 'company_name', 'company_tagline', 'logo_url', 'phone', 'whatsapp', 'email', 'website', 'address', 'tax_number', 'bank_details', 'payment_notes', 'terms_and_conditions', 'signature_enabled', 'signature_name', 'signature_designation', 'signature_image_url', 'signature_style', 'default_currency', 'invoice_prefix', 'next_number', 'updated_at'],
      invoice_catalog_items: ['id', 'name', 'description', 'default_unit_price', 'category', 'is_active', 'display_order', 'created_at', 'updated_at'],
      invoices: ['id', 'invoice_number', 'client_id', 'issue_date', 'due_date', 'status', 'payment_method', 'currency', 'subtotal', 'discount', 'tax_rate', 'tax_amount', 'total_amount', 'paid_amount', 'balance_due', 'notes', 'created_by_user_id', 'created_at', 'updated_at'],
      invoice_items: ['id', 'invoice_id', 'catalog_item_id', 'description', 'quantity', 'unit_price', 'total'],
      settings: ['id', 'setting_key', 'setting_value', 'updated_at'],
    };

    const dumpTable = (tableName: string, rows: any[]) => {
      sql += `-- --------------------------------------------------------\n`;
      sql += `-- Table: \`${tableName}\` (${rows.length} rows)\n`;
      sql += `-- --------------------------------------------------------\n`;
      if (rows.length === 0) {
        sql += `-- (No rows)\n\n`;
        return;
      }
      const allowedCols = TABLE_COLUMNS[tableName];
      const keys = allowedCols ? allowedCols : Object.keys(rows[0]);
      const columns = keys.map(k => `\`${k}\``).join(', ');
      sql += `DELETE FROM \`${tableName}\`;\n`;
      sql += `INSERT INTO \`${tableName}\` (${columns}) VALUES\n`;
      const values = rows.map(r => {
        const rowVals = keys.map(k => escapeSql(r[k])).join(', ');
        return `(${rowVals})`;
      }).join(',\n');
      sql += `${values};\n\n`;
    };

    dumpTable('users', store.users);
    dumpTable('countries', store.countries);
    dumpTable('client_custom_fields', store.client_custom_fields);
    dumpTable('client_email_templates', store.client_email_templates || []);
    dumpTable('clients', store.clients);
    dumpTable('client_custom_field_values', store.client_custom_field_values);
    dumpTable('visa_types', store.visa_types);
    dumpTable('visa_applications', store.visa_applications);
    dumpTable('application_status_history', store.application_status_history);
    dumpTable('tasks', store.tasks);
    dumpTable('comments', store.comments);
    dumpTable('activity_logs', store.activity_logs);
    dumpTable('hotels', store.hotels);
    dumpTable('hotel_rooms', store.hotel_rooms);
    dumpTable('hotel_bookings', store.hotel_bookings);
    dumpTable('follow_ups', store.follow_ups || []);
    dumpTable('invoice_settings', store.invoice_settings ? [store.invoice_settings] : []);
    dumpTable('invoice_catalog_items', store.invoice_catalog_items || []);
    dumpTable('invoices', store.invoices || []);
    dumpTable('invoice_items', store.invoice_items || []);
    dumpTable('settings', store.settings || []);

    // Also append metadata JSON block for instant 100% faithful JSON parse restore (excluding ephemeral trusted device hashes)
    const { trusted_devices: _excludedTrustedDevices, ...snapshotStore } = store;
    sql += `-- ========================================================\n`;
    sql += `-- JSON_SNAPSHOT_START\n`;
    sql += `-- ${Buffer.from(JSON.stringify(snapshotStore)).toString('base64')}\n`;
    sql += `-- JSON_SNAPSHOT_END\n`;
    sql += `-- ========================================================\n\n`;
    sql += `SET FOREIGN_KEY_CHECKS = 1;\n`;
    sql += `-- Full Backup Dump Completed Successfully.\n`;

    return sql;
  },

  async restoreFromSqlDump(dumpContent: string, operatorId: number = 1): Promise<{
    success: boolean;
    restored: {
      clients: number;
      applications: number;
      hotel_bookings: number;
      tasks: number;
      follow_ups: number;
      users: number;
    };
  }> {
    if (!dumpContent || typeof dumpContent !== 'string') {
      throw new Error('Invalid SQL backup content provided');
    }

    const RESTORE_TABLES: Array<{ table: string; columns: string[]; getRows: () => any[] }> = [
      { table: 'users', columns: ['id', 'name', 'email', 'password_hash', 'role', 'is_active', 'last_login_at', 'created_at', 'updated_at'], getRows: () => store.users || [] },
      { table: 'countries', columns: ['id', 'name', 'code', 'is_active', 'created_at'], getRows: () => store.countries || [] },
      { table: 'client_custom_fields', columns: ['id', 'field_name', 'field_label', 'field_type', 'field_options', 'is_required', 'is_active', 'display_order', 'created_at', 'updated_at'], getRows: () => store.client_custom_fields || [] },
      { table: 'client_email_templates', columns: ['id', 'name', 'category', 'subject', 'body', 'is_active', 'display_order', 'created_at', 'updated_at'], getRows: () => store.client_email_templates || [] },
      { table: 'clients', columns: ['id', 'client_id', 'full_name', 'passport_number', 'country', 'phone', 'whatsapp', 'email', 'date_of_birth', 'address', 'occupation', 'notes', 'google_drive_url', 'photo_url', 'created_at', 'updated_at'], getRows: () => store.clients || [] },
      { table: 'client_custom_field_values', columns: ['id', 'client_id', 'field_id', 'value', 'updated_at'], getRows: () => store.client_custom_field_values || [] },
      { table: 'visa_types', columns: ['id', 'name', 'description', 'is_active', 'display_order', 'created_at', 'updated_at'], getRows: () => store.visa_types || [] },
      { table: 'visa_applications', columns: ['id', 'application_id', 'client_id', 'visa_type_id', 'status', 'delivery_date', 'notes', 'assigned_user_id', 'created_at', 'updated_at'], getRows: () => store.visa_applications || [] },
      { table: 'application_status_history', columns: ['id', 'application_id', 'old_status', 'new_status', 'delivery_date', 'changed_by_user_id', 'notes', 'created_at'], getRows: () => store.application_status_history || [] },
      { table: 'tasks', columns: ['id', 'title', 'description', 'client_id', 'application_id', 'assigned_user_id', 'due_date', 'priority', 'status', 'is_delivery_task', 'completed_at', 'created_at', 'updated_at'], getRows: () => store.tasks || [] },
      { table: 'comments', columns: ['id', 'client_id', 'application_id', 'user_id', 'message', 'created_at'], getRows: () => store.comments || [] },
      { table: 'activity_logs', columns: ['id', 'user_id', 'action', 'entity_type', 'entity_id', 'description', 'created_at'], getRows: () => store.activity_logs || [] },
      { table: 'hotels', columns: ['id', 'name', 'city', 'address', 'star_rating', 'phone', 'email', 'notes', 'is_active', 'created_at', 'updated_at'], getRows: () => store.hotels || [] },
      { table: 'hotel_rooms', columns: ['id', 'hotel_id', 'name', 'price_per_night', 'currency', 'capacity', 'description', 'is_active', 'created_at', 'updated_at'], getRows: () => store.hotel_rooms || [] },
      { table: 'hotel_bookings', columns: ['id', 'booking_reference', 'client_id', 'additional_client_ids', 'hotel_id', 'room_type_id', 'room_type_name', 'check_in_date', 'check_out_date', 'guest_count', 'room_count', 'status', 'comment', 'special_requests', 'total_price', 'price_details', 'stay_segments', 'currency', 'checkout_task_id', 'created_by_user_id', 'created_at', 'updated_at'], getRows: () => store.hotel_bookings || [] },
      { table: 'follow_ups', columns: ['id', 'client_id', 'title', 'reason', 'channel', 'cadence', 'due_date', 'notes', 'message_template', 'priority', 'status', 'task_id', 'assigned_user_id', 'completed_at', 'completed_notes', 'created_at', 'updated_at'], getRows: () => store.follow_ups || [] },
      { table: 'invoice_settings', columns: ['id', 'company_name', 'company_tagline', 'logo_url', 'phone', 'whatsapp', 'email', 'website', 'address', 'tax_number', 'bank_details', 'payment_notes', 'terms_and_conditions', 'signature_enabled', 'signature_name', 'signature_designation', 'signature_image_url', 'signature_style', 'default_currency', 'invoice_prefix', 'next_number', 'updated_at'], getRows: () => (store.invoice_settings ? [store.invoice_settings] : []) },
      { table: 'invoice_catalog_items', columns: ['id', 'name', 'description', 'default_unit_price', 'category', 'is_active', 'display_order', 'created_at', 'updated_at'], getRows: () => store.invoice_catalog_items || [] },
      { table: 'invoices', columns: ['id', 'invoice_number', 'client_id', 'issue_date', 'due_date', 'status', 'payment_method', 'currency', 'subtotal', 'discount', 'tax_rate', 'tax_amount', 'total_amount', 'paid_amount', 'balance_due', 'notes', 'created_by_user_id', 'created_at', 'updated_at'], getRows: () => store.invoices || [] },
      { table: 'invoice_items', columns: ['id', 'invoice_id', 'catalog_item_id', 'description', 'quantity', 'unit_price', 'total'], getRows: () => store.invoice_items || [] },
      { table: 'settings', columns: ['id', 'setting_key', 'setting_value', 'updated_at'], getRows: () => store.settings || [] },
    ];

    const normalizeMySQLVal = (col: string, val: any) => {
      if (val === undefined || val === null) return null;
      if ((col === 'stay_segments' || col === 'additional_client_ids') && typeof val === 'object') {
        return JSON.stringify(val);
      }
      if ((col.endsWith('_at') || col === 'last_login_at') && typeof val === 'string' && val.includes('T')) {
        const d = new Date(val);
        if (!isNaN(d.getTime())) return d;
      }
      if ((col.endsWith('_date') || col === 'date_of_birth') && typeof val === 'string') {
        return val.slice(0, 10) || null;
      }
      return val;
    };

    const persistRestoredStoreToMySQL = async () => {
      if (!pool || !isConnectedToMySQL) return;
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query('SET FOREIGN_KEY_CHECKS = 0');

        for (const { table, columns, getRows } of RESTORE_TABLES) {
          const rows = getRows();
          await conn.query(`DELETE FROM \`${table}\``);
          if (rows.length === 0) continue;

          // Intersect with actual columns present in MySQL table for forward/backward compatibility
          const [colMeta]: any = await conn.query(`SHOW COLUMNS FROM \`${table}\``);
          const dbColSet = new Set<string>(Array.isArray(colMeta) ? colMeta.map((c: any) => String(c.Field)) : columns);
          const activeCols = columns.filter(c => dbColSet.has(c));
          if (activeCols.length === 0) continue;

          const colSql = activeCols.map(c => `\`${c}\``).join(', ');
          const rowPlaceholder = `(${activeCols.map(() => '?').join(', ')})`;
          const chunkSize = 100;
          for (let i = 0; i < rows.length; i += chunkSize) {
            const chunk = rows.slice(i, i + chunkSize);
            const placeholders = chunk.map(() => rowPlaceholder).join(', ');
            const params = chunk.flatMap(r => activeCols.map(c => normalizeMySQLVal(c, r[c])));
            await conn.query(`INSERT INTO \`${table}\` (${colSql}) VALUES ${placeholders}`, params);
          }
        }

        await conn.commit();
        lastLocalMutationTime = Date.now();
        lastSyncTime = Date.now();
        console.log('[MySQL] Database restore persisted transactionally to MySQL.');
      } catch (err: any) {
        await conn.rollback().catch(() => {});
        console.error('[MySQL] Failed to persist database restore to MySQL:', err.message);
        throw new Error(`Restore failed while syncing to MySQL: ${err.message}`);
      } finally {
        await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
        conn.release();
      }
    };

    const applyValidatedSnapshot = async (parsed: any) => {
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.clients)) {
        return null;
      }

      if (Array.isArray(parsed.users) && parsed.users.length > 0) store.users = parsed.users;
      if (Array.isArray(parsed.countries)) store.countries = parsed.countries;
      if (Array.isArray(parsed.client_custom_fields)) store.client_custom_fields = parsed.client_custom_fields;
      if (Array.isArray(parsed.client_email_templates)) store.client_email_templates = parsed.client_email_templates;
      store.clients = parsed.clients;
      if (Array.isArray(parsed.client_custom_field_values)) store.client_custom_field_values = parsed.client_custom_field_values;
      if (Array.isArray(parsed.visa_types)) store.visa_types = parsed.visa_types;
      if (Array.isArray(parsed.visa_applications)) store.visa_applications = parsed.visa_applications;
      if (Array.isArray(parsed.application_status_history)) store.application_status_history = parsed.application_status_history;
      if (Array.isArray(parsed.tasks)) store.tasks = parsed.tasks;
      if (Array.isArray(parsed.follow_ups)) store.follow_ups = parsed.follow_ups;
      if (Array.isArray(parsed.comments)) store.comments = parsed.comments;
      if (Array.isArray(parsed.activity_logs)) store.activity_logs = parsed.activity_logs;
      if (Array.isArray(parsed.hotels)) store.hotels = parsed.hotels;
      if (Array.isArray(parsed.hotel_rooms)) store.hotel_rooms = parsed.hotel_rooms;
      if (Array.isArray(parsed.hotel_bookings)) store.hotel_bookings = parsed.hotel_bookings;
      if (parsed.invoice_settings && typeof parsed.invoice_settings === 'object' && !Array.isArray(parsed.invoice_settings)) {
        store.invoice_settings = { ...store.invoice_settings, ...parsed.invoice_settings };
      }
      if (Array.isArray(parsed.invoice_catalog_items)) store.invoice_catalog_items = parsed.invoice_catalog_items;
      if (Array.isArray(parsed.invoices)) store.invoices = parsed.invoices;
      if (Array.isArray(parsed.invoice_items)) store.invoice_items = parsed.invoice_items;
      if (Array.isArray(parsed.settings)) store.settings = parsed.settings;

      const maxIdOf = (arr?: any[]) =>
        Array.isArray(arr) ? arr.reduce((m, r) => Math.max(m, Number(r?.id) || 0), 0) + 1 : 1;

      store.nextIds = {
        users: maxIdOf(store.users),
        countries: maxIdOf(store.countries),
        clients: maxIdOf(store.clients),
        client_custom_fields: maxIdOf(store.client_custom_fields),
        client_custom_field_values: maxIdOf(store.client_custom_field_values),
        client_email_templates: maxIdOf(store.client_email_templates),
        visa_types: maxIdOf(store.visa_types),
        visa_applications: maxIdOf(store.visa_applications),
        application_status_history: maxIdOf(store.application_status_history),
        tasks: maxIdOf(store.tasks),
        comments: maxIdOf(store.comments),
        activity_logs: maxIdOf(store.activity_logs),
        hotels: maxIdOf(store.hotels),
        hotel_rooms: maxIdOf(store.hotel_rooms),
        hotel_bookings: maxIdOf(store.hotel_bookings),
        follow_ups: maxIdOf(store.follow_ups),
        settings: maxIdOf(store.settings),
        invoice_catalog_items: maxIdOf(store.invoice_catalog_items),
        invoices: maxIdOf(store.invoices),
        invoice_items: maxIdOf(store.invoice_items),
      };

      await persistRestoredStoreToMySQL();
      saveStore(store);

      this.logActivity(
        operatorId,
        'RESTORE_DATABASE',
        'SYSTEM',
        operatorId,
        `Restored full database from backup file. Clients: ${store.clients.length}, Applications: ${store.visa_applications.length}`
      );

      return {
        success: true,
        restored: {
          clients: store.clients.length,
          applications: store.visa_applications.length,
          hotel_bookings: store.hotel_bookings.length,
          tasks: store.tasks.length,
          follow_ups: (store.follow_ups || []).length,
          users: store.users.length,
        },
      };
    };

    // 1. Check for embedded JSON snapshot for perfect recovery
    const match = dumpContent.match(/-- JSON_SNAPSHOT_START\n-- ([A-Za-z0-9+/=]+)\n-- JSON_SNAPSHOT_END/);
    if (match && match[1]) {
      try {
        const jsonStr = Buffer.from(match[1], 'base64').toString('utf-8');
        const parsed = JSON.parse(jsonStr);
        const res = await applyValidatedSnapshot(parsed);
        if (res) return res;
      } catch (err: any) {
        if (err?.message?.startsWith('Restore failed while syncing to MySQL')) {
          throw err;
        }
        console.warn('[Restore] Failed to restore from JSON snapshot, attempting JSON fallback...', err);
      }
    }

    // 2. Direct JSON format restore if the user provided raw JSON export (strictly validated, no Object.assign)
    if (dumpContent.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(dumpContent);
        const res = await applyValidatedSnapshot(parsed);
        if (res) return res;
      } catch (err: any) {
        if (err?.message?.startsWith('Restore failed while syncing to MySQL')) {
          throw err;
        }
        // Continue to error
      }
    }

    throw new Error('Unrecognized SQL backup format. Please ensure you upload a valid SN Travels SQL backup file.');
  },

  // --------------------------------------------------------------------------
  // Invoice Settings & Configurable Catalog Management
  // --------------------------------------------------------------------------
  getInvoiceSettings(): InvoiceSettings {
    if (!store.invoice_settings) {
      store.invoice_settings = getInitialData().invoice_settings;
    }
    const prefix = store.invoice_settings.invoice_prefix || 'INV-2026-';
    let nextNum = Number(store.invoice_settings.next_number) || 1001;
    const existingNumbers = new Set((store.invoices || []).map(inv => (inv.invoice_number || '').trim().toUpperCase()));
    while (existingNumbers.has(`${prefix}${nextNum}`.toUpperCase())) {
      nextNum++;
    }
    if (nextNum !== store.invoice_settings.next_number) {
      store.invoice_settings.next_number = nextNum;
      saveStore(store);
    }
    return { ...store.invoice_settings };
  },

  async updateInvoiceSettings(data: Partial<InvoiceSettings>, operatorId?: number): Promise<InvoiceSettings> {
    if (!store.invoice_settings) {
      store.invoice_settings = getInitialData().invoice_settings;
    }
    const updated: InvoiceSettings = {
      ...store.invoice_settings,
      ...data,
      updated_at: new Date().toISOString(),
    };
    store.invoice_settings = updated;

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO invoice_settings (
           id, company_name, company_tagline, logo_url, phone, whatsapp, email, website,
           address, tax_number, bank_details, payment_notes, terms_and_conditions,
           signature_enabled, signature_name, signature_designation, signature_image_url, signature_style,
           default_currency, invoice_prefix, next_number
         )
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           company_name = VALUES(company_name),
           company_tagline = VALUES(company_tagline),
           logo_url = VALUES(logo_url),
           phone = VALUES(phone),
           whatsapp = VALUES(whatsapp),
           email = VALUES(email),
           website = VALUES(website),
           address = VALUES(address),
           tax_number = VALUES(tax_number),
           bank_details = VALUES(bank_details),
           payment_notes = VALUES(payment_notes),
           terms_and_conditions = VALUES(terms_and_conditions),
           signature_enabled = VALUES(signature_enabled),
           signature_name = VALUES(signature_name),
           signature_designation = VALUES(signature_designation),
           signature_image_url = VALUES(signature_image_url),
           signature_style = VALUES(signature_style),
           default_currency = VALUES(default_currency),
           invoice_prefix = VALUES(invoice_prefix),
           next_number = VALUES(next_number)`,
        [
          updated.company_name || 'SN Travels Agency',
          updated.company_tagline || '',
          updated.logo_url || null,
          updated.phone || '',
          updated.whatsapp || '',
          updated.email || '',
          updated.website || '',
          updated.address || '',
          updated.tax_number || null,
          updated.bank_details || '',
          updated.payment_notes || '',
          updated.terms_and_conditions || '',
          updated.signature_enabled !== undefined ? Number(updated.signature_enabled) : 1,
          updated.signature_name ?? 'Sarah Nadeem',
          updated.signature_designation ?? 'Managing Director',
          updated.signature_image_url || null,
          updated.signature_style || 'script',
          updated.default_currency || 'MYR',
          updated.invoice_prefix || 'INV-2026-',
          updated.next_number || 1001,
        ]
      );
    }, { label: 'updateInvoiceSettings' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'UPDATE_SETTINGS',
        'SYSTEM',
        1,
        'Updated company invoice branding and billing configuration'
      );
    }

    return updated;
  },

  getInvoiceCatalogItems(activeOnly = false): InvoiceCatalogItem[] {
    if (!store.invoice_catalog_items) {
      store.invoice_catalog_items = getInitialData().invoice_catalog_items;
    }
    let list = [...store.invoice_catalog_items];
    if (activeOnly) {
      list = list.filter(item => item.is_active === 1);
    }
    return list.sort((a, b) => (a.display_order || 999) - (b.display_order || 999) || a.id - b.id);
  },

  getInvoiceCatalog(activeOnly = false): InvoiceCatalogItem[] {
    return this.getInvoiceCatalogItems(activeOnly);
  },

  async createInvoiceCatalogItem(data: Omit<InvoiceCatalogItem, 'id' | 'created_at' | 'updated_at'>, operatorId?: number): Promise<InvoiceCatalogItem> {
    if (!store.invoice_catalog_items) {
      store.invoice_catalog_items = getInitialData().invoice_catalog_items;
    }
    const now = new Date().toISOString();
    const id = nextEntityId('invoice_catalog_items', store.invoice_catalog_items);
    const maxOrder = store.invoice_catalog_items.reduce((max, it) => Math.max(max, Number(it.display_order) || 0), 0);
    const desiredOrder =
      data.display_order !== undefined && Number(data.display_order) > 0
        ? Number(data.display_order)
        : maxOrder + 1;

    const newItem: InvoiceCatalogItem = {
      id,
      name: data.name,
      description: data.description || null,
      default_unit_price: Number(data.default_unit_price) || 0,
      category: data.category || 'Visa Services',
      is_active: data.is_active ?? 1,
      display_order: desiredOrder,
      created_at: now,
      updated_at: now,
    };

    store.invoice_catalog_items.push(newItem);
    // Normalize display_order sequence
    const sorted = [...store.invoice_catalog_items].sort((a, b) => {
      if (a.id === newItem.id && b.display_order >= desiredOrder) return -1;
      if (b.id === newItem.id && a.display_order >= desiredOrder) return 1;
      return (a.display_order || 999) - (b.display_order || 999) || a.id - b.id;
    });
    sorted.forEach((it, idx) => {
      it.display_order = idx + 1;
    });

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO invoice_catalog_items (id, name, description, default_unit_price, category, is_active, display_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name), description = VALUES(description),
           default_unit_price = VALUES(default_unit_price), category = VALUES(category),
           is_active = VALUES(is_active), display_order = VALUES(display_order)`,
        [
          newItem.id,
          newItem.name,
          newItem.description,
          newItem.default_unit_price,
          newItem.category,
          newItem.is_active,
          newItem.display_order,
        ]
      );
      if (sorted.length > 0) {
        const cases = sorted.map(() => 'WHEN ? THEN ?').join(' ');
        const ids = sorted.map(it => it.id);
        const params: number[] = [];
        for (const it of sorted) params.push(it.id, it.display_order);
        params.push(...ids);
        await activePool.query(
          `UPDATE invoice_catalog_items SET display_order = CASE id ${cases} END WHERE id IN (${ids.map(() => '?').join(',')})`,
          params
        );
      }
    }, { label: 'createInvoiceCatalogItem' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'CREATE',
        'SYSTEM',
        newItem.id,
        `Created new invoice field/service preset: "${newItem.name}"`
      );
    }

    return newItem;
  },

  async reorderInvoiceCatalogItems(orderedIds: number[], operatorId?: number): Promise<InvoiceCatalogItem[]> {
    if (!store.invoice_catalog_items) {
      store.invoice_catalog_items = getInitialData().invoice_catalog_items;
    }

    const idRank = new Map<number, number>();
    orderedIds.forEach((id, idx) => {
      idRank.set(Number(id), idx + 1);
    });

    const sorted = [...store.invoice_catalog_items].sort((a, b) => {
      const rankA = idRank.get(a.id) ?? (a.display_order || 999) + 1000;
      const rankB = idRank.get(b.id) ?? (b.display_order || 999) + 1000;
      return rankA - rankB || a.id - b.id;
    });

    const now = new Date().toISOString();
    sorted.forEach((it, idx) => {
      it.display_order = idx + 1;
      it.updated_at = now;
    });

    store.invoice_catalog_items = sorted;

    await runMySQLWrite(async (activePool) => {
      if (sorted.length > 0) {
        const cases = sorted.map(() => 'WHEN ? THEN ?').join(' ');
        const ids = sorted.map(it => it.id);
        const params: number[] = [];
        for (const it of sorted) params.push(it.id, it.display_order);
        params.push(...ids);
        await activePool.query(
          `UPDATE invoice_catalog_items SET display_order = CASE id ${cases} END WHERE id IN (${ids.map(() => '?').join(',')})`,
          params
        );
      }
    }, { label: 'reorderInvoiceCatalogItems' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'UPDATE',
        'SYSTEM',
        1,
        'Reordered invoice quick-add service items'
      );
    }

    return this.getInvoiceCatalogItems(false);
  },

  async updateInvoiceCatalogItem(id: number, data: Partial<InvoiceCatalogItem>, operatorId?: number): Promise<InvoiceCatalogItem | null> {
    if (!store.invoice_catalog_items) store.invoice_catalog_items = [];
    const item = store.invoice_catalog_items.find(i => i.id === id);
    if (!item) return null;

    if (data.name !== undefined) item.name = data.name;
    if (data.description !== undefined) item.description = data.description;
    if (data.default_unit_price !== undefined) item.default_unit_price = Number(data.default_unit_price) || 0;
    if (data.category !== undefined) item.category = data.category;
    if (data.is_active !== undefined) item.is_active = data.is_active;
    if (data.display_order !== undefined) item.display_order = Number(data.display_order) || item.display_order;
    item.updated_at = new Date().toISOString();

    await runMySQLWrite(async (activePool) => {
      await activePool.query(
        `INSERT INTO invoice_catalog_items (id, name, description, default_unit_price, category, is_active, display_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           description = VALUES(description),
           default_unit_price = VALUES(default_unit_price),
           category = VALUES(category),
           is_active = VALUES(is_active),
           display_order = VALUES(display_order)`,
        [
          item.id,
          item.name,
          item.description,
          item.default_unit_price,
          item.category,
          item.is_active,
          item.display_order,
        ]
      );
    }, { label: 'updateInvoiceCatalogItem' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'UPDATE',
        'SYSTEM',
        item.id,
        `Updated invoice preset field: "${item.name}"`
      );
    }

    return item;
  },

  async deleteInvoiceCatalogItem(id: number, operatorId?: number): Promise<boolean> {
    if (!store.invoice_catalog_items) return false;
    const index = store.invoice_catalog_items.findIndex(i => i.id === id);
    if (index === -1) return false;

    const [deleted] = store.invoice_catalog_items.splice(index, 1);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM invoice_catalog_items WHERE id = ?', [id]);
    }, { label: 'deleteInvoiceCatalogItem' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'DELETE',
        'SYSTEM',
        id,
        `Deleted invoice field preset: "${deleted.name}"`
      );
    }

    return true;
  },

  // --------------------------------------------------------------------------
  // Customer Invoices & Items Management
  // --------------------------------------------------------------------------
  getInvoices(filters?: { clientId?: number; status?: string; search?: string }) {
    if (!store.invoices) store.invoices = [];
    if (!store.invoice_items) store.invoice_items = [];

    const clientById = new Map<number, Client>();
    for (const c of store.clients) clientById.set(c.id, c);

    const userById = new Map<number, User>();
    for (const u of store.users) userById.set(u.id, u);

    const itemsByInvoiceId = new Map<number, InvoiceItem[]>();
    for (const it of store.invoice_items) {
      let arr = itemsByInvoiceId.get(it.invoice_id);
      if (!arr) {
        arr = [];
        itemsByInvoiceId.set(it.invoice_id, arr);
      }
      arr.push(it);
    }

    let list = store.invoices.map(inv => {
      const client = clientById.get(inv.client_id);
      const items = itemsByInvoiceId.get(inv.id) || [];
      const user = inv.created_by_user_id ? userById.get(inv.created_by_user_id) : null;

      return {
        ...inv,
        client_name: client?.full_name || 'Unknown Client',
        client_photo_url: client?.photo_url || null,
        client_passport: client?.passport_number || '',
        client_phone: client?.phone || client?.whatsapp || '',
        client_email: client?.email || '',
        client_address: client?.address || '',
        client_country: client?.country || '',
        client_code: client?.client_id || '',
        created_by_user_name: user?.name || null,
        items,
      };
    });

    if (filters?.clientId) {
      list = list.filter(inv => inv.client_id === filters.clientId);
    }
    if (filters?.status && filters.status !== 'all') {
      list = list.filter(inv => inv.status.toLowerCase() === filters.status!.toLowerCase());
    }
    if (filters?.search) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(inv =>
        inv.invoice_number.toLowerCase().includes(q) ||
        (inv.client_name && inv.client_name.toLowerCase().includes(q)) ||
        (inv.client_passport && inv.client_passport.toLowerCase().includes(q)) ||
        (inv.client_code && inv.client_code.toLowerCase().includes(q)) ||
        (inv.notes && inv.notes.toLowerCase().includes(q))
      );
    }

    return list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  getInvoiceById(id: number) {
    if (!store.invoices) return null;
    const inv = store.invoices.find(i => i.id === id);
    if (!inv) return null;

    const client = store.clients.find(c => c.id === inv.client_id);
    const items = (store.invoice_items || []).filter(it => it.invoice_id === inv.id);
    const user = inv.created_by_user_id ? store.users.find(u => u.id === inv.created_by_user_id) : null;

    return {
      ...inv,
      client_name: client?.full_name || 'Unknown Client',
      client_photo_url: client?.photo_url || null,
      client_passport: client?.passport_number || '',
      client_phone: client?.phone || client?.whatsapp || '',
      client_email: client?.email || '',
      client_address: client?.address || '',
      client_country: client?.country || '',
      client_code: client?.client_id || '',
      created_by_user_name: user?.name || null,
      items,
    };
  },

  async createInvoice(data: any, operatorId?: number): Promise<any> {
    if (!store.invoices) store.invoices = [];
    if (!store.invoice_items) store.invoice_items = [];
    if (!store.invoice_settings) store.invoice_settings = getInitialData().invoice_settings;

    const now = new Date().toISOString();
    const id = nextEntityId('invoices', store.invoices);

    // Generate or validate unique Invoice Number and advance next_number
    const prefix = store.invoice_settings.invoice_prefix || 'INV-2026-';
    let nextNum = Number(store.invoice_settings.next_number) || 1001;
    const existingNumbers = new Set((store.invoices || []).map(inv => (inv.invoice_number || '').trim().toUpperCase()));

    let invoiceNumber = typeof data.invoice_number === 'string' ? data.invoice_number.trim() : '';
    if (!invoiceNumber || existingNumbers.has(invoiceNumber.toUpperCase())) {
      while (existingNumbers.has(`${prefix}${nextNum}`.toUpperCase())) {
        nextNum++;
      }
      invoiceNumber = `${prefix}${nextNum}`;
      store.invoice_settings.next_number = nextNum + 1;
    } else {
      const trailingDigitsMatch = invoiceNumber.match(/(\d+)$/);
      if (trailingDigitsMatch) {
        const usedNum = parseInt(trailingDigitsMatch[1], 10);
        if (!isNaN(usedNum) && usedNum >= nextNum) {
          store.invoice_settings.next_number = usedNum + 1;
        }
      }
    }

    const itemsInput: any[] = Array.isArray(data.items) ? data.items : [];
    const maxItemId = store.invoice_items.reduce((max, it) => Math.max(max, Number(it.id) || 0), 0);
    let nextItemId = Math.max(Number(store.nextIds.invoice_items) || 1, maxItemId + 1);

    let calculatedSubtotal = 0;
    const preparedItems: InvoiceItem[] = itemsInput.map((it) => {
      const itemId = nextItemId++;
      const qty = Math.max(1, Number(it.quantity) || 1);
      const unitPrice = Math.max(0, Number(it.unit_price) || 0);
      const lineTotal = Number((qty * unitPrice).toFixed(2));
      calculatedSubtotal += lineTotal;

      return {
        id: itemId,
        invoice_id: id,
        catalog_item_id: it.catalog_item_id ? Number(it.catalog_item_id) : null,
        description: it.description || 'Service Fee',
        quantity: qty,
        unit_price: unitPrice,
        total: lineTotal,
      };
    });
    store.nextIds.invoice_items = nextItemId;

    const subtotal = data.subtotal !== undefined ? Number(data.subtotal) : Number(calculatedSubtotal.toFixed(2));
    const discount = Math.max(0, Number(data.discount) || 0);
    const taxRate = Math.max(0, Number(data.tax_rate) || 0);
    const afterDiscount = Math.max(0, subtotal - discount);
    const taxAmount = Number(((afterDiscount * taxRate) / 100).toFixed(2));
    const totalAmount = Number((afterDiscount + taxAmount).toFixed(2));

    let status = data.status || 'Pending';
    let paidAmount = Math.max(0, Number(data.paid_amount) || 0);

    if (status === 'Paid') {
      paidAmount = totalAmount;
    } else if (status === 'Pending' || status === 'Cancelled') {
      if (data.status === 'Pending' || data.status === 'Cancelled') {
        paidAmount = 0;
      }
    }

    if (status !== 'Cancelled') {
      if (paidAmount >= totalAmount && totalAmount > 0) {
        status = 'Paid';
        paidAmount = totalAmount;
      } else if (paidAmount > 0 && paidAmount < totalAmount) {
        status = 'Partial';
      }
    }

    const balanceDue = status === 'Cancelled' ? 0 : Math.max(0, Number((totalAmount - paidAmount).toFixed(2)));
    const validCreatorId = resolveValidUserId(operatorId || data.created_by_user_id);

    const newInvoice: Invoice = {
      id,
      invoice_number: invoiceNumber,
      client_id: Number(data.client_id),
      issue_date: data.issue_date || now.split('T')[0],
      due_date: data.due_date || null,
      status,
      payment_method: data.payment_method || null,
      currency: data.currency || store.invoice_settings.default_currency || 'MYR',
      subtotal,
      discount,
      tax_rate: taxRate,
      tax_amount: taxAmount,
      total_amount: totalAmount,
      paid_amount: paidAmount,
      balance_due: balanceDue,
      notes: data.notes || null,
      created_by_user_id: validCreatorId,
      created_at: now,
      updated_at: now,
    };

    store.invoices.unshift(newInvoice);
    preparedItems.forEach(it => store.invoice_items.push(it));

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, newInvoice.client_id, null);
      await activePool.query(
        `INSERT INTO invoices (id, invoice_number, client_id, issue_date, due_date, status, payment_method, currency, subtotal, discount, tax_rate, tax_amount, total_amount, paid_amount, balance_due, notes, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           invoice_number = VALUES(invoice_number), status = VALUES(status),
           total_amount = VALUES(total_amount), paid_amount = VALUES(paid_amount),
           balance_due = VALUES(balance_due)`,
        [
          newInvoice.id,
          newInvoice.invoice_number,
          newInvoice.client_id,
          newInvoice.issue_date,
          newInvoice.due_date,
          newInvoice.status,
          newInvoice.payment_method,
          newInvoice.currency,
          newInvoice.subtotal,
          newInvoice.discount,
          newInvoice.tax_rate,
          newInvoice.tax_amount,
          newInvoice.total_amount,
          newInvoice.paid_amount,
          newInvoice.balance_due,
          newInvoice.notes,
          validCreatorId,
        ]
      );

      if (preparedItems.length > 0) {
        const validCatalogIds = new Set((store.invoice_catalog_items || []).map(c => Number(c.id)));
        const placeholders = preparedItems.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
        const flatParams = preparedItems.flatMap(it => [
          it.id,
          it.invoice_id,
          it.catalog_item_id && validCatalogIds.has(Number(it.catalog_item_id)) ? it.catalog_item_id : null,
          it.description,
          it.quantity,
          it.unit_price,
          it.total,
        ]);
        await activePool.query(
          `INSERT INTO invoice_items (id, invoice_id, catalog_item_id, description, quantity, unit_price, total)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE description = VALUES(description), quantity = VALUES(quantity), unit_price = VALUES(unit_price), total = VALUES(total)`,
          flatParams
        );
      }

      await activePool.query(
        'UPDATE invoice_settings SET next_number = ? WHERE id = 1',
        [store.invoice_settings.next_number]
      ).catch(() => {});
    }, { label: 'createInvoice' });

    saveStore(store);

    const client = store.clients.find(c => c.id === newInvoice.client_id);
    if (operatorId) {
      this.logActivity(
        operatorId,
        'CREATE',
        'CLIENT',
        newInvoice.client_id,
        `Created invoice ${newInvoice.invoice_number} for ${client?.full_name || 'Client'} (${newInvoice.currency} ${newInvoice.total_amount.toFixed(2)})`
      );
    }

    return this.getInvoiceById(id);
  },

  async updateInvoice(id: number, data: any, operatorId?: number): Promise<any> {
    if (!store.invoices) return null;
    const inv = store.invoices.find(i => i.id === id);
    if (!inv) return null;

    const now = new Date().toISOString();

    if (data.invoice_number !== undefined) inv.invoice_number = data.invoice_number;
    if (data.client_id !== undefined) inv.client_id = Number(data.client_id);
    if (data.issue_date !== undefined) inv.issue_date = data.issue_date;
    if (data.due_date !== undefined) inv.due_date = data.due_date;
    if (data.payment_method !== undefined) inv.payment_method = data.payment_method;
    if (data.currency !== undefined) inv.currency = data.currency;
    if (data.notes !== undefined) inv.notes = data.notes;

    // Handle line items if updated
    if (Array.isArray(data.items)) {
      store.invoice_items = (store.invoice_items || []).filter(it => it.invoice_id !== id);

      const maxItemId = store.invoice_items.reduce((max, it) => Math.max(max, Number(it.id) || 0), 0);
      let nextItemId = Math.max(Number(store.nextIds.invoice_items) || 1, maxItemId + 1);
      let calculatedSubtotal = 0;
      const newItems: InvoiceItem[] = data.items.map((it: any) => {
        const itemId = nextItemId++;
        const qty = Math.max(1, Number(it.quantity) || 1);
        const unitPrice = Math.max(0, Number(it.unit_price) || 0);
        const lineTotal = Number((qty * unitPrice).toFixed(2));
        calculatedSubtotal += lineTotal;

        return {
          id: itemId,
          invoice_id: id,
          catalog_item_id: it.catalog_item_id ? Number(it.catalog_item_id) : null,
          description: it.description || 'Service Fee',
          quantity: qty,
          unit_price: unitPrice,
          total: lineTotal,
        };
      });
      store.nextIds.invoice_items = nextItemId;

      newItems.forEach(it => store.invoice_items.push(it));
      inv.subtotal = Number(calculatedSubtotal.toFixed(2));
    } else if (data.subtotal !== undefined) {
      inv.subtotal = Number(data.subtotal);
    }

    if (data.discount !== undefined) inv.discount = Number(data.discount) || 0;
    if (data.tax_rate !== undefined) inv.tax_rate = Number(data.tax_rate) || 0;

    const afterDiscount = Math.max(0, inv.subtotal - inv.discount);
    inv.tax_amount = Number(((afterDiscount * inv.tax_rate) / 100).toFixed(2));
    inv.total_amount = Number((afterDiscount + inv.tax_amount).toFixed(2));

    if (data.paid_amount !== undefined) inv.paid_amount = Math.max(0, Number(data.paid_amount) || 0);

    if (data.status) {
      inv.status = data.status;
      if (data.status === 'Paid') {
        inv.paid_amount = inv.total_amount;
      } else if (data.status === 'Pending' || data.status === 'Cancelled') {
        inv.paid_amount = 0;
      }
    } else {
      if (inv.paid_amount >= inv.total_amount && inv.total_amount > 0) {
        inv.status = 'Paid';
        inv.paid_amount = inv.total_amount;
      } else if (inv.paid_amount > 0 && inv.paid_amount < inv.total_amount) {
        inv.status = 'Partial';
      } else {
        inv.status = 'Pending';
      }
    }

    if (inv.status !== 'Cancelled') {
      if (inv.paid_amount >= inv.total_amount && inv.total_amount > 0) {
        inv.status = 'Paid';
        inv.paid_amount = inv.total_amount;
      } else if (inv.paid_amount > 0 && inv.paid_amount < inv.total_amount && data.status !== 'Paid') {
        inv.status = 'Partial';
      }
    }

    inv.balance_due = inv.status === 'Cancelled' ? 0 : Math.max(0, Number((inv.total_amount - inv.paid_amount).toFixed(2)));

    inv.updated_at = now;

    const currentItemsSnapshot = Array.isArray(data.items)
      ? store.invoice_items.filter(it => it.invoice_id === id)
      : null;

    await runMySQLWrite(async (activePool) => {
      await ensureClientAndAppInMySQL(activePool, inv.client_id, null);
      const validCreatorId = resolveValidUserId(inv.created_by_user_id);
      const conn = await activePool.getConnection();
      try {
        await conn.beginTransaction();
        const [res]: any = await conn.query(
          `UPDATE invoices SET
             invoice_number = ?, client_id = ?, issue_date = ?, due_date = ?, status = ?,
             payment_method = ?, currency = ?, subtotal = ?, discount = ?, tax_rate = ?,
             tax_amount = ?, total_amount = ?, paid_amount = ?, balance_due = ?, notes = ?
           WHERE id = ?`,
          [
            inv.invoice_number,
            inv.client_id,
            inv.issue_date,
            inv.due_date,
            inv.status,
            inv.payment_method,
            inv.currency,
            inv.subtotal,
            inv.discount,
            inv.tax_rate,
            inv.tax_amount,
            inv.total_amount,
            inv.paid_amount,
            inv.balance_due,
            inv.notes,
            inv.id,
          ]
        );
        if (!res || res.affectedRows === 0) {
          await conn.query(
            `INSERT INTO invoices (id, invoice_number, client_id, issue_date, due_date, status, payment_method, currency, subtotal, discount, tax_rate, tax_amount, total_amount, paid_amount, balance_due, notes, created_by_user_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               invoice_number = VALUES(invoice_number), client_id = VALUES(client_id), issue_date = VALUES(issue_date),
               due_date = VALUES(due_date), status = VALUES(status), payment_method = VALUES(payment_method),
               currency = VALUES(currency), subtotal = VALUES(subtotal), discount = VALUES(discount),
               tax_rate = VALUES(tax_rate), tax_amount = VALUES(tax_amount), total_amount = VALUES(total_amount),
               paid_amount = VALUES(paid_amount), balance_due = VALUES(balance_due), notes = VALUES(notes)`,
            [
              inv.id,
              inv.invoice_number,
              inv.client_id,
              inv.issue_date,
              inv.due_date,
              inv.status,
              inv.payment_method,
              inv.currency,
              inv.subtotal,
              inv.discount,
              inv.tax_rate,
              inv.tax_amount,
              inv.total_amount,
              inv.paid_amount,
              inv.balance_due,
              inv.notes,
              validCreatorId,
            ]
          );
        }

        if (currentItemsSnapshot) {
          const validCatalogIds = new Set((store.invoice_catalog_items || []).map(c => Number(c.id)));
          await conn.query('DELETE FROM invoice_items WHERE invoice_id = ?', [id]);
          if (currentItemsSnapshot.length > 0) {
            const placeholders = currentItemsSnapshot.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
            const flatParams = currentItemsSnapshot.flatMap(it => [
              it.id,
              it.invoice_id,
              it.catalog_item_id && validCatalogIds.has(Number(it.catalog_item_id)) ? it.catalog_item_id : null,
              it.description,
              it.quantity,
              it.unit_price,
              it.total,
            ]);
            await conn.query(
              `INSERT INTO invoice_items (id, invoice_id, catalog_item_id, description, quantity, unit_price, total)
               VALUES ${placeholders}`,
              flatParams
            );
          }
        }
        await conn.commit();
      } catch (err) {
        await conn.rollback().catch(() => {});
        throw err;
      } finally {
        conn.release();
      }
    }, { label: 'updateInvoice' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'UPDATE',
        'CLIENT',
        inv.client_id,
        `Updated invoice ${inv.invoice_number} (Status: ${inv.status}, Total: ${inv.currency} ${inv.total_amount.toFixed(2)})`
      );
    }

    return this.getInvoiceById(id);
  },

  async deleteInvoice(id: number, operatorId?: number): Promise<boolean> {
    if (!store.invoices) return false;
    const index = store.invoices.findIndex(i => i.id === id);
    if (index === -1) return false;

    const [deleted] = store.invoices.splice(index, 1);
    store.invoice_items = (store.invoice_items || []).filter(it => it.invoice_id !== id);

    await runMySQLWrite(async (activePool) => {
      await activePool.query('DELETE FROM invoice_items WHERE invoice_id = ?', [id]);
      await activePool.query('DELETE FROM invoices WHERE id = ?', [id]);
    }, { label: 'deleteInvoice' });

    saveStore(store);

    if (operatorId) {
      this.logActivity(
        operatorId,
        'DELETE',
        'CLIENT',
        deleted.client_id,
        `Deleted invoice ${deleted.invoice_number} (${deleted.currency} ${deleted.total_amount.toFixed(2)})`
      );
    }

    return true;
  },
};

export function getMySQLPool() {
  return { pool, isConnected: isConnectedToMySQL };
}


