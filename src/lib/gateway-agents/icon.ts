/** 在解码前读取受限尺寸头。PNG、JPEG SOF 和 WebP 三种编码统一限制到 4096² 以内。 */
function dimensions(b: DataView): [number, number] {
  if (b.byteLength < 26) throw new Error("文件不是有效图片");
  if (b.getUint32(0) === 0x89504e47) return [b.getUint32(16), b.getUint32(20)];
  if (b.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < b.byteLength && b.getUint8(i) === 255) {
      const marker = b.getUint8(i + 1);
      if ([192, 193, 194, 195].includes(marker)) return [b.getUint16(i + 7), b.getUint16(i + 5)];
      i += 2 + b.getUint16(i + 2);
    }
  }
  if (b.getUint32(0) === 0x52494646 && b.getUint32(8) === 0x57454250 && b.byteLength >= 30) {
    const kind = b.getUint32(12);
    if (kind === 0x56503858)
      return [1 + b.getUint16(24, true) + b.getUint8(26) * 65536, 1 + b.getUint16(27, true) + b.getUint8(29) * 65536];
    if (kind === 0x56503820) return [b.getUint16(26, true) & 16383, b.getUint16(28, true) & 16383];
    if (kind === 0x5650384c) return [(b.getUint32(21, true) & 16383) + 1, ((b.getUint32(21, true) >>> 14) & 16383) + 1];
  }
  throw new Error("无法识别图片尺寸，请选择静态 PNG、JPEG 或 WebP");
}

/** 只上传本地缩略图，不持久化文件名、EXIF、原始像素或临时 URL。 */
export async function agentIcon(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 1024 * 1024)
    throw new Error("请上传 1 MiB 以内的 PNG、JPEG 或 WebP");
  const [width, height] = dimensions(new DataView(await file.slice(0, 65536).arrayBuffer()));
  if (!width || !height || Math.max(width, height) > 4096) throw new Error("图片边长须在 1 至 4096 像素内");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器不支持图标缩放");
    const scale = 48 / Math.max(bitmap.width, bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    ctx.drawImage(bitmap, (48 - w) / 2, (48 - h) / 2, w, h);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close();
  }
}
