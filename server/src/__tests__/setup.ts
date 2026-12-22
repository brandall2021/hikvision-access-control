process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://u:p@localhost:5432/db?schema=public";
process.env.APP_SECRET = process.env.APP_SECRET || "test-app-secret-123456";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-123456";
process.env.PORT = process.env.PORT || "3001";
process.env.POLL_INTERVAL_MS = process.env.POLL_INTERVAL_MS || "60000";
process.env.ADMIN_INITIAL_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD || "admin123";
