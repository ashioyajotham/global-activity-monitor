'use strict';

const Database = require('better-sqlite3');
function exportHistory(file, write) {
    const db = new Database(file,{ readonly:true, fileMustExist:true });
    try {
        const rows = db.prepare('SELECT * FROM history_segments ORDER BY first_at,id');
        write('[');
        let count = 0;
        for (const r of rows.iterate()) {
            if (count++) write(',\n');
            write(JSON.stringify({ channel:'local', version:r.version, at:r.first_at,
                observations:[{ ...JSON.parse(r.data), through:r.last_at, samples:r.samples }] }));
        }
        write(']\n');
    } finally { db.close(); }
}
if (require.main === module) {
    exportHistory(process.argv[2] || process.env.DB_PATH || 'monitor.db', chunk => require('node:fs').writeSync(1,chunk));
}
module.exports = { exportHistory };
