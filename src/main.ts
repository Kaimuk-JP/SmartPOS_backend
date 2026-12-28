import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { UPLOAD_DIR } from './uploads/uploads.controller';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // รูปที่อัปโหลด: nginx บนมือถือส่ง /api/ มาที่ backend อยู่แล้ว จึงเสิร์ฟจากที่นี่ได้เลย
  app.useStaticAssets(UPLOAD_DIR, {
    prefix: '/api/uploads/',
    maxAge: '30d',
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  });

  // อยู่หลัง nginx บนเครื่องเดียวกัน: เชื่อ X-Forwarded-For จาก loopback เท่านั้น เพื่อให้ req.ip เป็น IP จริงของผู้ใช้
  // (ไม่งั้นทุกคนมี IP เป็น 127.0.0.1 และใช้โควตา Throttler ร่วมกัน)
  app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');

  // Enable CORS
  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps or curl)
      if (!origin) return callback(null, true);

      const allowedOrigins = [
        'http://localhost:3000',
        'http://localhost:3001',
        'http://127.0.0.1:3000',
        'https://smart-pos-frontend-gamma.vercel.app',
        // เพิ่มโดเมนอื่นได้จาก env เช่น CORS_ORIGINS=http://192.168.110.13:8000,https://pos.example.com
        ...(process.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
      ];

      // ห้ามเปิดทั้ง *.vercel.app: ใครก็ deploy หน้าเว็บที่นั่นแล้วเรียก API ด้วย cookie ของพนักงานได้
      const isAllowed = allowedOrigins.includes(origin) ||
        /^http:\/\/localhost:\d+$/.test(origin);

      if (isAllowed) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders: 'Content-Type, Accept, Authorization, X-Member-Token',
  });

  // Global prefix
  app.setGlobalPrefix('api', { exclude: ['/'] });

  // Cookie Parser
  // Note: We need to import cookie-parser. Using require to avoid import errors if types are missing initially.
  app.use(require('cookie-parser')());

  // Global Filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // Global Validation Pipe
  app.useGlobalPipes(new ValidationPipe({
    transform: true,
    whitelist: true,
  }));

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  console.log(`🚀 Backend is running on: http://localhost:${port}/api`);
}

bootstrap();
