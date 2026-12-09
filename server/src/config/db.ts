// ============================================
// SIEGE Server — Database Connection
// ============================================
// MongoDB connection via Mongoose with retry
// logic and graceful shutdown handling.
// ============================================

import mongoose from 'mongoose';
import { env } from './env.js';

let mongod: any = null;

/**
 * Connect to MongoDB with retry logic.
 * Retries up to 5 times with 5-second delays.
 */
export async function connectDB(uri: string = env.MONGODB_URI): Promise<void> {
  const MAX_RETRIES = 5;
  const RETRY_DELAY_MS = 5000;

  if (uri === 'memory') {
    await startMemoryServer();
    return;
  }

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
      console.log(`✅ MongoDB connected successfully`);
      console.log(`   Database: ${mongoose.connection.name}`);
      return;
    } catch (error) {
      console.error(`❌ MongoDB connection attempt ${attempt}/${MAX_RETRIES} failed:`);
      console.error(`   ${(error as Error).message}`);

      // Fallback to in-memory MongoDB in development if localhost fails
      if (
        attempt === 1 &&
        !env.IS_PRODUCTION &&
        (uri.includes('localhost') || uri.includes('127.0.0.1'))
      ) {
        console.log(`ℹ️ Local MongoDB not detected. Falling back to in-memory MongoDB...`);
        try {
          await startMemoryServer();
          return;
        } catch (memError) {
          console.error(`❌ Failed to start in-memory MongoDB:`, (memError as Error).message);
        }
      }

      if (attempt === MAX_RETRIES) {
        console.error(`\n💀 All ${MAX_RETRIES} connection attempts failed.`);
        throw new Error(`Failed to connect to MongoDB after ${MAX_RETRIES} attempts`);
      }

      console.log(`   Retrying in ${RETRY_DELAY_MS / 1000}s...`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}

/**
 * Start an in-process MongoDB (mongodb-memory-server). Data lives only as
 * long as the process. Used for `npm run dev`, demos and tests.
 */
async function startMemoryServer(): Promise<void> {
  if (env.IS_PRODUCTION) throw new Error('In-memory MongoDB is not allowed in production');
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await mongoose.connect(uri);
  console.log(`🚀 In-memory MongoDB started (${uri}); data is not persisted.`);
}

/** Close the connection and any in-memory server (tests, shutdown). */
export async function disconnectDB(): Promise<void> {
  await mongoose.connection.close();
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

// --- Connection Event Logging ---

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️  MongoDB disconnected');
});

mongoose.connection.on('error', (err) => {
  console.error('❌ MongoDB connection error:', err.message);
});

// --- Graceful Shutdown ---

async function gracefulShutdown(signal: string): Promise<void> {
  console.log(`\n🛑 Received ${signal}. Closing MongoDB connection...`);
  await mongoose.connection.close();
  console.log('   MongoDB connection closed.');
  if (mongod) {
    await mongod.stop();
    console.log('   In-memory MongoDB stopped.');
  }
  process.exit(0);
}

export function registerShutdownHandlers(): void {
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}
