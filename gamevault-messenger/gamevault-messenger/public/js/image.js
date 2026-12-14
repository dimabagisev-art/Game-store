// Подготовка аватара: уменьшение и сжатие в браузере до размера, который принимает сервер (≤ 120 КБ).
export async function prepareAvatar(file, max = 256, maxBytes = 110 * 1024) {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('Не удалось прочитать изображение.'); });
  const side = Math.min(bmp.width, bmp.height);
  const size = Math.min(max, side);
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  cv.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  for (let q = 0.9; q > 0.3; q -= 0.1) {
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= maxBytes) return new Uint8Array(await blob.arrayBuffer());
  }
  throw new Error('Изображение слишком сложное для аватара.');
}
