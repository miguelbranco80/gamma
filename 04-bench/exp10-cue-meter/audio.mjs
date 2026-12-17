import { open, stat } from "node:fs/promises";

// A take is an immutable raw 8 kHz mono file, signed 16-bit little-endian.
const unreadable = { tag: "Unreadable" };

export const Audio = {
  async length({ take }) {
    try {
      const file = await stat(take);
      if (!file.isFile() || file.size % 2 || file.size > 2 * 8000 * 86400) return unreadable;
      return { tag: "Known", value: file.size / 2 };
    } catch {
      return unreadable;
    }
  },

  async peak({ take, window: { first, count } }) {
    if (count < 1 || count > 8000) return unreadable;
    try {
      const file = await open(take, "r");
      try {
        const pcm = Buffer.alloc(2 * count);
        for (let offset = 0; offset < pcm.length;) {
          const { bytesRead } = await file.read(pcm, offset, pcm.length - offset, 2 * first + offset);
          if (bytesRead === 0) return unreadable;
          offset += bytesRead;
        }
        let peak = 0;
        for (let i = 0; i < pcm.length; i += 2) {
          const sample = pcm.readInt16LE(i);
          peak = Math.max(peak, Math.abs(sample));
        }
        return { tag: "Measured", value: peak };
      } finally {
        await file.close();
      }
    } catch {
      return unreadable;
    }
  },
};
