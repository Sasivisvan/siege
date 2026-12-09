// ============================================
// SIEGE Server — Entry Point
// ============================================

import app from './app.js';
import { env } from './config/env.js';
import { connectDB, registerShutdownHandlers } from './config/db.js';
import { startHeartbeatMonitor } from './services/heartbeat.js';

async function startServer(): Promise<void> {
  try {
    await connectDB();
    registerShutdownHandlers();

    if (process.env.SEED_ON_START === 'true') {
      const { seedDemoData } = await import('./scripts/seed.js');
      await seedDemoData({ log: true });
    }

    startHeartbeatMonitor();

    app.listen(env.PORT, () => {
      console.log('\n🛡️  SIEGE Server Started');
      console.log(`   Environment: ${env.NODE_ENV}`);
      console.log(`   Port:        ${env.PORT}`);
      console.log(`   Public URL:  ${env.PUBLIC_BASE_URL}`);
      console.log(`   Health:      http://localhost:${env.PORT}/api/health`);
      console.log('');
    });
  } catch (error) {
    console.error('💀 Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
