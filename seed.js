'use strict';
/**
 * Optional demo data loader: `npm run seed`
 * Creates the teacher account (if missing) plus a few sample students, fees,
 * attendance and schedule entries so you can try the app before entering real data.
 * It refuses to touch a database that already has students.
 *
 * The teacher password is stored only as an Argon2id hash (see password.js) —
 * the plaintext is never written to db.json.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { hashPassword } = require('./password.js');

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const USERNAME = process.env.SEED_USER || 'teacher';
const PASSWORD = process.env.SEED_PASSWORD || 'tuition1234';

const nowIso = () => new Date().toISOString();
const uid = (p) => p + crypto.randomBytes(9).toString('hex');
const today = new Date();
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const month = (offset = 0) => {
  const d = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

async function main() {
  let db;
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } else {
    console.log('No database yet — start the app once (npm start) so it creates data/db.json, or run seed again after setup.');
    process.exit(1);
  }

  if ((db.students || []).length > 0) {
    console.log('Database already has students — seed skipped so nothing is overwritten.');
    process.exit(0);
  }

  if (!db.users || db.users.length === 0) {
    const passwordHash = await hashPassword(PASSWORD);
    db.users = [{ id: uid('u_'), name: 'Sukdeb Karan', username: USERNAME, passwordHash, createdAt: nowIso() }];
    db.settings.teacherName = 'Sukdeb Karan';
    console.log(`Created teacher account → username: ${USERNAME}  password: ${PASSWORD}`);
  }

  const demo = [
    { name: 'Ananya Roy', parentName: 'Subir Roy', parentPhone: '+919830112233', monthlyFee: 1500, classSubject: 'Class 10 — Maths', enrollmentDate: '2026-04-01', notes: 'Evening batch, board exam in March.' },
    { name: 'Rahul Das', parentName: 'Mina Das', parentPhone: '+919830445566', monthlyFee: 1200, classSubject: 'Class 8 — Science', enrollmentDate: '2026-06-15', notes: '' },
    { name: 'Priya Sen', parentName: 'Amit Sen', parentPhone: '+919876500011', monthlyFee: 2000, classSubject: 'Class 12 — Physics', enrollmentDate: '2026-07-01', notes: 'Sundays extra revision class.' },
    { name: 'Imran Khan', parentName: 'Nasreen Khan', parentPhone: '+919748223344', monthlyFee: 1000, classSubject: 'Class 6 — All subjects', enrollmentDate: '2026-09-10', notes: 'Needs help with English.' },
  ];

  for (const s of demo) {
    const student = { id: uid('s_'), archived: false, createdAt: nowIso(), updatedAt: nowIso(), ...s };
    db.students.push(student);
    // fees for last month, this month and next month
    for (const m of [month(-2), month(-1), month(0)]) {
      const paid = m !== month(0) || Math.random() > 0.5;
      db.fees.push({
        id: uid('f_'), studentId: student.id, month: m, amount: student.monthlyFee,
        paidAt: paid ? iso(new Date(today.getFullYear(), Number(m.slice(5, 7)) - 1, 5)) : null,
        method: paid ? ['Cash', 'UPI', 'Bank transfer'][Math.floor(Math.random() * 3)] : '',
        note: '', createdAt: nowIso(), updatedAt: nowIso(), sms: null,
      });
    }
    // a few attendance marks
    for (let i = 1; i <= 5; i += 1) {
      const d = new Date(today.getTime() - i * 86400000);
      db.attendance.push({ id: uid('a_'), date: iso(d), studentId: student.id, status: i === 3 ? 'absent' : 'present', note: '', updatedAt: nowIso() });
    }
  }

  db.schedule.push(
    { id: uid('c_'), title: 'Class 10 Maths', dayOfWeek: 1, time: '17:00', studentId: '', note: 'Algebra + geometry', createdAt: nowIso() },
    { id: uid('c_'), title: 'Class 12 Physics', dayOfWeek: 3, time: '18:30', studentId: '', note: 'Past papers', createdAt: nowIso() },
    { id: uid('c_'), title: 'Class 8 Science', dayOfWeek: 6, time: '10:00', studentId: '', note: 'Practical revision', createdAt: nowIso() },
  );

  db.notes.push({ id: uid('n_'), studentId: db.students[0].id, text: 'Improved a lot in algebra this month.', createdAt: nowIso() });

  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), { mode: 0o600 });
  console.log(`Seeded ${demo.length} students with fee, attendance and schedule records.`);
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
