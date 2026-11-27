// Minimal EXIF (date taken, software, size) so saved photos sort correctly in Photos.
export function addExif(jpeg, w, h, date = new Date()) {
  const ds = `${date.getFullYear()}:${String(date.getMonth() + 1).padStart(2, '0')}:${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}\0`;
  const sw = 'Vantage\0';
  const enc = (s) => Array.from(s, (c) => c.charCodeAt(0) & 255);
  // TIFF (big-endian): header 8, IFD0 at 8 with 4 entries, ExifIFD after, then data
  const ifd0N = 4, exifN = 3;
  const ifd0Size = 2 + ifd0N * 12 + 4, exifSize = 2 + exifN * 12 + 4;
  const exifOff = 8 + ifd0Size, dataOff = exifOff + exifSize;
  const swOff = dataOff, dtOff = swOff + sw.length, dtoOff = dtOff + ds.length;
  const total = dtoOff + ds.length;
  const b = new Uint8Array(total), v = new DataView(b.buffer);
  b.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8]);
  let p = 8;
  const entry = (tag, type, count, val, isShort) => { v.setUint16(p, tag); v.setUint16(p + 2, type); v.setUint32(p + 4, count); if (isShort) v.setUint16(p + 8, val); else v.setUint32(p + 8, val); p += 12; };
  v.setUint16(p, ifd0N); p += 2;
  entry(0x0112, 3, 1, 1, true);            // Orientation = normal
  entry(0x0131, 2, sw.length, swOff);      // Software
  entry(0x0132, 2, ds.length, dtOff);      // DateTime
  entry(0x8769, 4, 1, exifOff);            // Exif IFD pointer
  v.setUint32(p, 0); p += 4;
  v.setUint16(p, exifN); p += 2;
  entry(0x9003, 2, ds.length, dtoOff);     // DateTimeOriginal
  entry(0xa002, 4, 1, w);                  // PixelXDimension
  entry(0xa003, 4, 1, h);                  // PixelYDimension
  v.setUint32(p, 0); p += 4;
  b.set(enc(sw), swOff); b.set(enc(ds), dtOff); b.set(enc(ds), dtoOff);
  const app1Len = 2 + 6 + total;
  const app1 = new Uint8Array(2 + app1Len);
  app1.set([0xff, 0xe1, app1Len >> 8, app1Len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]); app1.set(b, 10);
  // insert right after SOI (skip an existing APP0/JFIF is fine to keep)
  let at = 2; // after SOI, and after an APP0/JFIF segment if there is one
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4] << 8) | jpeg[5]);
  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, at)); out.set(app1, at); out.set(jpeg.subarray(at), at + app1.length);
  return out;
}
export function dataURLBytes(url) { const s = atob(url.slice(url.indexOf(',') + 1)), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }
// read the 35 mm-equivalent focal length (tag 0xA405) from a JPEG, if present
export function readFocal35(bytes) {
  try {
    let p = 2;
    while (p + 4 < bytes.length && bytes[p] === 0xff) {
      const marker = bytes[p + 1], len = (bytes[p + 2] << 8) | bytes[p + 3];
      if (marker === 0xe1 && bytes[p + 4] === 0x45 && bytes[p + 5] === 0x78) {
        const t = p + 10, le = bytes[t] === 0x49;
        const v = new DataView(bytes.buffer, bytes.byteOffset + t);
        const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
        const scan = (off, want) => { const n = u16(off); for (let i = 0; i < n; i++) { const e = off + 2 + i * 12; if (u16(e) === want) return e; } return -1; };
        const ifd0 = u32(4), ex = scan(ifd0, 0x8769);
        if (ex < 0) return null;
        const exOff = u32(ex + 8), f = scan(exOff, 0xa405);
        return f < 0 ? null : u16(f + 8) || null;
      }
      if (marker === 0xda) break;
      p += 2 + len;
    }
  } catch (e) {}
  return null;
}
