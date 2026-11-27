import mongoose from 'mongoose';

export const connectMongoDB = async () => {
  if (!process.env.MONGO_URL) {
    throw new Error('MONGO_URL environment variable is required');
  }
  await mongoose.connect(process.env.MONGO_URL, {
    serverSelectionTimeoutMS: 10000,
  });
  console.log('✅ MongoDB connection established successfully');
};
