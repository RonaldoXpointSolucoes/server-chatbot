import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function loadCustomerProfileMigrationSql() {
  const sqlPath = path.join(__dirname, 'customerProfileMigration.sql');
  return fs.readFileSync(sqlPath, 'utf8');
}
