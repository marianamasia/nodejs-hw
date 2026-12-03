import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { errors } from 'celebrate';
import cookieParser from 'cookie-parser';
import { connectMongoDB } from './db/connectMongoDB.js';
import { logger } from './middleware/logger.js';
import { notFoundHandler } from './middleware/notFoundHandler.js';
import { errorHandler } from './middleware/errorHandler.js';
import notesRoutes from './routes/notesRoutes.js';
import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import { handleUploadError } from './middleware/multer.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(logger);
app.use(express.json());
app.use(cors());
app.use(cookieParser());
// Render must be able to check the server without an authenticated session.
app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));
app.use(authRoutes);
app.use(userRoutes);
app.use(notesRoutes);
app.use(notFoundHandler);
app.use(errors());
app.use(handleUploadError);
app.use(errorHandler);

async function startServer() {
  await connectMongoDB();
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running on port ${server.address().port}`);
  });
}

startServer().catch((error) => {
  // Connection errors may contain credentials; never print the connection URL.
  console.error(
    `Server startup failed (${error.name}). Check MONGO_URL and database access.`,
  );
  process.exitCode = 1;
});
