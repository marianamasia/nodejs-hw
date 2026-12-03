import multer from 'multer';
import createHttpError from 'http-errors';

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    if (!file.mimetype.startsWith('image/')) {
      return callback(createHttpError(400, 'Only images allowed'));
    }
    callback(null, true);
  },
});

export const handleUploadError = (error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    return next(
      createHttpError(
        error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
        error.code === 'LIMIT_FILE_SIZE'
          ? 'Image must not exceed 2MB'
          : error.message,
      ),
    );
  }
  next(error);
};
