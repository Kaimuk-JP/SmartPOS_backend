import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// ตั้งโฟลเดอร์ทดสอบก่อนโหลดโมดูล เพราะ UPLOAD_DIR อ่านค่าตอนโหลด
const dir = mkdtempSync(join(tmpdir(), 'pos-uploads-'));
process.env.UPLOAD_DIR = dir;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ProductsService } = require('./products.service');

// ฐานข้อมูลปลอม: URL ใน stillUsed ยังมีสินค้าหรือรูปอ้างอยู่
function serviceWith(stillUsed: string[]) {
  const query = () => {
    const q: any = {
      select: () => q,
      eq: (_col: string, value: string) => Promise.resolve({ count: stillUsed.includes(value) ? 1 : 0, error: null }),
    };
    return q;
  };
  const supabase = { getClient: () => ({ from: () => query() }) };
  return new ProductsService(supabase, {});
}

const file = (name: string) => {
  writeFileSync(join(dir, name), 'x');
  return name;
};

describe('ProductsService.deleteLocalUploads', () => {
  it('ลบไฟล์ที่ไม่มีใครอ้างแล้ว แต่เก็บไฟล์ที่ยังใช้เป็นรูปหลักอยู่', async () => {
    const gone = file('aaaa-1111.jpg');
    const kept = file('bbbb-2222.png');
    await serviceWith([`/api/uploads/${kept}`]).deleteLocalUploads([`/api/uploads/${gone}`, `/api/uploads/${kept}`]);
    expect(existsSync(join(dir, gone))).toBe(false);
    expect(existsSync(join(dir, kept))).toBe(true);
  });

  it('ไม่แตะไฟล์ที่ชื่อไม่ใช่แบบที่ backend ตั้ง หรือ URL ที่ไม่ใช่ของเครื่องนี้', async () => {
    const other = file('notes.txt');
    await serviceWith([]).deleteLocalUploads([
      `/api/uploads/../${other}`,
      `/api/uploads/${other}`,
      'https://x.supabase.co/storage/v1/object/public/images/products/1.jpg',
    ]);
    expect(existsSync(join(dir, other))).toBe(true);
  });
});
