/** The length of a WAV file given as base64, from its header; undefined when it is not one. */
export function wavSeconds(base64: unknown): number | undefined {
  if (typeof base64 !== 'string') return undefined;
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < 44 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') return undefined;
  let perSecond = 0;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const name = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (name === 'fmt ' && at + 20 <= bytes.length) perSecond = bytes.readUInt32LE(at + 16);
    if (name === 'data') return perSecond ? Math.min(size, bytes.length - at - 8) / perSecond : undefined;
    at += 8 + size + (size % 2);
  }
  return undefined;
}
