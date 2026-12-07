/* Minimal RIFF/WAVE helpers (16-bit PCM) for the evaluation harness.
 * Kept dependency-free so the corpus can be generated on CI with plain Node. */
import { readFileSync, writeFileSync } from 'node:fs';

export function writeWav16(path, channels, sampleRate, interleaved) {
  const frames = Math.floor(interleaved.length / channels);
  const dataBytes = frames * channels * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  for (let i = 0; i < frames * channels; i += 1) {
    let value = interleaved[i];
    if (!Number.isFinite(value)) value = 0;
    if (value > 1) value = 1;
    else if (value < -1) value = -1;
    buffer.writeInt16LE(Math.round(value * 32767), offset);
    offset += 2;
  }
  writeFileSync(path, buffer);
}

export function readWav(path) {
  const buffer = readFileSync(path);
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAVE file: ' + path);
  }
  let offset = 12;
  let sampleRate = 48000;
  let channels = 2;
  let bits = 16;
  let dataOffset = -1;
  let dataBytes = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      const audioFormat = buffer.readUInt16LE(body);
      if (audioFormat !== 1) throw new Error('unsupported WAVE format ' + audioFormat);
      channels = buffer.readUInt16LE(body + 2);
      sampleRate = buffer.readUInt32LE(body + 4);
      bits = buffer.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataOffset = body;
      dataBytes = size;
    }
    offset = body + size + (size % 2);
  }
  if (dataOffset < 0 || bits !== 16) throw new Error('unsupported WAVE data in ' + path);
  const frames = Math.floor(dataBytes / (channels * 2));
  const samples = new Float32Array(frames * channels);
  for (let i = 0; i < frames * channels; i += 1) {
    samples[i] = buffer.readInt16LE(dataOffset + i * 2) / 32768;
  }
  return { sampleRate, channels, frames, samples };
}
