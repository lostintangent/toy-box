/** An image's width and height as displayed, read from the start of a PNG, GIF or JPEG file.
 *  A JPEG's EXIF orientation can turn it a quarter, as phone cameras record portrait shots. Any
 *  other file, or a header cut short, has no size. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (at: number, length: number) =>
    String.fromCharCode(...bytes.subarray(at, at + length));
  try {
    if (ascii(1, 3) === "PNG") return size(view.getUint32(16), view.getUint32(20));
    if (ascii(0, 3) === "GIF") return size(view.getUint16(6, true), view.getUint16(8, true));
    if (view.getUint16(0) === 0xffd8) return jpegSize(view, ascii);
  } catch {
    // A header cut short.
  }
  return undefined;
}

/** Walks a JPEG's segments to its frame header, noting the EXIF orientation it passes. */
function jpegSize(view: DataView, ascii: (at: number, length: number) => string) {
  let turned = false;
  for (let at = 2; ; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint8(at + 1);
    if (marker === 0xe1 && ascii(at + 4, 6) === "Exif\0\0") turned = orientation(view, at + 10) > 4;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [view.getUint16(at + 5), view.getUint16(at + 7)];
      return turned ? size(height, width) : size(width, height);
    }
  }
}

/** The orientation tag in a TIFF header's first directory, 1 when it has none. */
function orientation(view: DataView, tiff: number) {
  const little = view.getUint16(tiff) === 0x4949;
  const directory = tiff + view.getUint32(tiff + 4, little);
  for (let entry = 0; entry < view.getUint16(directory, little); entry++) {
    const at = directory + 2 + entry * 12;
    if (view.getUint16(at, little) === 0x0112) return view.getUint16(at + 8, little);
  }
  return 1;
}

const size = (width: number, height: number) => (width && height ? { width, height } : undefined);
