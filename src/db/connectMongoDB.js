import mongoose from 'mongoose';

export const connectMongoDB = async () => {
  try {
    if (!process.env.MONGO_URL) {
      throw new Error('MONGO_URL environment variable is required');
    }
    await mongoose.connect(process.env.MONGO_URL, {
      serverSelectionTimeoutMS: 10000,
    });
    console.log('✅ MongoDB connection established successfully');
  } catch (error) {
    // Connection errors may contain credentials, so log only their type.
    console.error(
      `MongoDB connection failed (${error.name}). Check MONGO_URL and database access.`,
    );
    process.exit(1);
  }
};
