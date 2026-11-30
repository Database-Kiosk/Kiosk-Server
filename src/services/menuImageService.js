import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { httpError } from '../utils/httpError.js';

export const MENU_IMAGE_DIRECTORY = fileURLToPath(
  new URL('../../public/images/menus/', import.meta.url),
);

function invalidImage() {
  return httpError(400, '정상적인 JPG, PNG, WebP 사진을 선택해 주세요.');
}

export async function saveMenuImage(file) {
  if (!file) return null;

  let imageBuffer;

  try {
    const image = sharp(file.buffer, {
      limitInputPixels: 25000000,
      animated: false,
    });

    const metadata = await image.metadata();

    if (!['jpeg', 'png', 'webp'].includes(metadata.format)) {
      throw invalidImage();
    }

    imageBuffer = await image
      .rotate()
      .resize({
        width: 1600,
        height: 1600,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw invalidImage();
  }

  await mkdir(MENU_IMAGE_DIRECTORY, { recursive: true });

  const filename = `${randomUUID()}.webp`;
  const filePath = path.join(MENU_IMAGE_DIRECTORY, filename);

  try {
    await writeFile(filePath, imageBuffer, { flag: 'wx' });
  } catch (error) {
    // 쓰기 도중 실패해 남은 파일도 정리
    if (error.code !== 'EEXIST') {
      await unlink(filePath).catch(() => {});
    }

    throw error;
  }

  return {
    filePath,
    imageUrl: `/images/menus/${filename}`,
  };
}

// Only files this server saved are ever deleted: "/images/menus/{UUID}.webp" (saveMenuImage).
// Any other value (external URL, other folder, sample data path) → null, so it is left alone.
const SAVED_IMAGE_URL = /^\/images\/menus\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp)$/i;

export function savedImagePath(imageUrl) {
  const match = typeof imageUrl === 'string' ? SAVED_IMAGE_URL.exec(imageUrl) : null;
  return match ? path.join(MENU_IMAGE_DIRECTORY, match[1]) : null;
}

export async function removeMenuImage(filePath) {
  try {
    await unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}