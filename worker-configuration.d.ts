interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  SETUP_SECRET: string;
  ENCRYPTION_KEY: string;
  BACKUP_KEY: string;
  TRUSTED_DEVICE_DAYS: string;
  SESSION_IDLE_DAYS: string;
  SESSION_ABSOLUTE_DAYS: string;
  MAX_ATTACHMENT_BYTES: string;
}

