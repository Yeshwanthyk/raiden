export const MAX_IMAGE_PIXELS = 4096 * 4096;

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  Array.from(text).every((char, index) => bytes[at + index] === char.charCodeAt(0));

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const png = (bytes: Uint8Array) =>
  bytes.length < 24 || !ascii(bytes, 1, "PNG\r\n")
    ? undefined
    : { type: "image/png", width: view(bytes).getUint32(16), height: view(bytes).getUint32(20) };

const gif = (bytes: Uint8Array) =>
  bytes.length < 10 || !ascii(bytes, 0, "GIF8")
    ? undefined
    : {
        type: "image/gif",
        width: view(bytes).getUint16(6, true),
        height: view(bytes).getUint16(8, true),
      };

const webpSize = (bytes: Uint8Array) => {
  const data = view(bytes);

  if (ascii(bytes, 12, "VP8 ")) {
    return {
      width: data.getUint16(26, true) & 0x3f_ff,
      height: data.getUint16(28, true) & 0x3f_ff,
    };
  }

  if (ascii(bytes, 12, "VP8L")) {
    const bits = data.getUint32(21, true);

    return { width: (bits & 0x3f_ff) + 1, height: ((bits >>> 14) & 0x3f_ff) + 1 };
  }

  const uint24 = (at: number) => data.getUint16(at, true) + (data.getUint8(at + 2) << 16);

  return ascii(bytes, 12, "VP8X") ? { width: uint24(24) + 1, height: uint24(27) + 1 } : undefined;
};

const webp = (bytes: Uint8Array) => {
  const size =
    bytes.length < 30 || !ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WEBP")
      ? undefined
      : webpSize(bytes);

  return size === undefined ? undefined : { type: "image/webp", ...size };
};

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

const jpeg = (bytes: Uint8Array) => {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }

  const data = view(bytes);

  let at = 2;

  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;

    if (SOF.has(marker)) {
      return { type: "image/jpeg", width: data.getUint16(at + 7), height: data.getUint16(at + 5) };
    }

    at = marker === 0xff ? at + 1 : at + 2 + data.getUint16(at + 2);
  }

  return undefined;
};

export const imageHeader = (bytes: Uint8Array) =>
  png(bytes) ?? gif(bytes) ?? webp(bytes) ?? jpeg(bytes);
