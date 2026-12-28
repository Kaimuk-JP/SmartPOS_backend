import { BadRequestException, Controller, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

// รูปต้องอยู่นอกโฟลเดอร์ release ของ backend เพราะ deploy แต่ละครั้งสร้างโฟลเดอร์ใหม่และลบของเก่า
export const UPLOAD_DIR = process.env.UPLOAD_DIR || join(homedir(), 'pos', 'uploads');

// นามสกุลไฟล์มาจากตารางนี้ ไม่ใช่จากชื่อที่ผู้ใช้ส่ง ไฟล์ที่เสิร์ฟจึงเป็นรูปเท่านั้น
export const IMAGE_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

@Controller('uploads')
export class UploadsController {
  @Post()
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
      fileFilter: (_req, file, cb) => cb(null, file.mimetype in IMAGE_EXT),
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          mkdirSync(UPLOAD_DIR, { recursive: true });
          cb(null, UPLOAD_DIR);
        },
        filename: (_req, file, cb) => cb(null, randomUUID() + IMAGE_EXT[file.mimetype]),
      }),
    }),
  )
  upload(@UploadedFile() file?: { filename: string }) {
    if (!file) throw new BadRequestException('ส่งได้เฉพาะไฟล์รูป jpg, png, webp, gif ไม่เกิน 5 MB');
    return { url: `/api/uploads/${file.filename}` };
  }
}
