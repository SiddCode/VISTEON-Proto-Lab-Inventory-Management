require('dotenv').config();
const { connectDB, closeDB } = require('../config/db');
const { initializeMssqlSchema } = require('../db/initSchema');
const seedDatabase = require('./seedData');

const run = async () => {
  try {
    const forceReset = process.argv.includes('--reset');
    await initializeMssqlSchema({ createDbIfMissing: true });
    await connectDB();
    await seedDatabase({ forceReset });
    console.log(`[Seed CLI] Seeding completed (forceReset: ${forceReset}).`);
    await closeDB();
    process.exit(0);
  } catch (err) {
    console.error('[Seed CLI] Seeding failed:', err);
    await closeDB().catch(() => {});
    process.exit(1);
  }
};

run();
