import { describe, expect, it } from 'vitest';
import { estimateCost } from './pricing';
import { wavSeconds } from './wav';

/** Two seconds of 24 kHz mono, with the extra chunk ffmpeg writes before the sound. */
function wav(seconds: number): string {
  const data = Buffer.alloc(48_000 * seconds);
  const head = Buffer.alloc(12 + 24 + 14 + 8);
  head.write('RIFF', 0, 'latin1');
  head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt32LE(48_000, 28);
  head.write('LIST', 36, 'latin1');
  head.writeUInt32LE(5, 40); // Odd, so padded to six bytes.
  head.write('data', 50, 'latin1');
  head.writeUInt32LE(data.length, 54);
  return Buffer.concat([head, data]).toString('base64');
}

describe('speech for a lip-synced clip', () => {
  it('reads its length from the header', () => {
    expect(wavSeconds(wav(2))).toBe(2);
    expect(wavSeconds(Buffer.from('ID3 an mp3').toString('base64'))).toBeUndefined();
    expect(wavSeconds(undefined)).toBeUndefined();
  });

  it('prices the clip by it, and as the longest one when it is unknown', () => {
    const price = (model: string, audio?: string) => estimateCost('/v1/media/queue', { model, prompt: 'Speaks', options: { resolution: '1080p' }, audioData: audio ? { mimeType: 'audio/wav', base64: audio } : undefined }).max;
    expect(price('heygen/heygen-avatar-6-turbo', wav(20))).toBeCloseTo(2.12);
    expect(price('heygen/heygen-avatar-6', wav(10))).toBeCloseTo(2.11);
    expect(price('heygen/heygen-avatar-6-turbo')).toBeCloseTo(6.36);
  });
});
