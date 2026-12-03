import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '../../..');
const dbDir = path.join(root, 'database', 'migrations');
const supaDir = path.join(root, 'supabase', 'migrations');
const schemaPath = path.join(root, 'database', 'schema.sql');

const dbFiles = fs.readdirSync(dbDir).filter((f) => f.endsWith('.sql')).sort();
const supaFiles = fs.readdirSync(supaDir).filter((f) => f.endsWith('.sql')).sort();

const failures: string[] = [];

if (JSON.stringify(dbFiles) !== JSON.stringify(supaFiles)) {
  failures.push(
    `Migration file list mismatch:\n  database/migrations: ${dbFiles.join(', ')}\n  supabase/migrations: ${supaFiles.join(', ')}`
  );
}

const schemaSql = fs.readFileSync(schemaPath, 'utf8').replace(/\r\n/g, '\n').trim();

for (const file of dbFiles) {
  const dbSql = fs.readFileSync(path.join(dbDir, file), 'utf8').replace(/\r\n/g, '\n').trim();
  const supaPath = path.join(supaDir, file);
  if (fs.existsSync(supaPath)) {
    const supaSql = fs.readFileSync(supaPath, 'utf8').replace(/\r\n/g, '\n').trim();
    if (dbSql !== supaSql) {
      failures.push(`Content mismatch between database/migrations/${file} and supabase/migrations/${file}`);
    }
  }
  if (!schemaSql.includes(dbSql)) {
    failures.push(`database/schema.sql is missing exact contents of database/migrations/${file}`);
  }
}

if (failures.length > 0) {
  console.error('Migration sync check FAILED:\n' + failures.join('\n'));
  process.exit(1);
}

console.log(`Migration sync OK (${dbFiles.length} files identical across database/migrations, supabase/migrations, and database/schema.sql).`);
