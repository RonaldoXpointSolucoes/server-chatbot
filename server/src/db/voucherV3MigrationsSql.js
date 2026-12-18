import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function loadVoucherV3MigrationSql() {
  const sqlPath = path.join(__dirname, 'voucherV3Migration.sql');
  return fs.readFileSync(sqlPath, 'utf8');
}
