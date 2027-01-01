/**
 * The HybridAPI media models OpenPromo offers, with what each accepts and roughly what it costs.
 *
 * HybridAPI has no media-model list endpoint and its queue does not reject options a model does not
 * support (the job fails later instead), so this table is the schema we check requests against.
 * Prices are estimates for budgets and reservations; the real charge is the job's `costUsd`.
 * Source: HybridAPI docs, live calls and a side-by-side test of 18 image, 17 video and 16 voice models
 * on the same prompts (2026-10-26); prices checked against the docs again on 2026-12-31. The defaults are the winners on quality for the price.
 */

export type MediaKind = 'image' | 'video' | 'speech' | 'music';

export interface MediaModel {
  id: string;
  kind: MediaKind;
  label: string;
  /** Short note for pickers. */
  note: string;
  /** Allowed `aspectRatio` values; empty when the model takes none. */
  aspectRatios: readonly string[];
  /** Takes a reference image (edit, or first frame for video). */
  acceptsImage: boolean;
  /** Video: allowed `duration` values in seconds. */
  durations?: readonly number[];
  resolutions?: readonly string[];
  /** Speech: the default voice. */
  defaultVoice?: string;
  /**
   * Video: USD per second by resolution, with sound and (where `generateAudio: false` is taken and
   * cheaper) without. Models add sound unless told not to, so a muted clip should say so.
   */
  perSecond?: Readonly<Record<string, { sound: number; silent?: number }>>;
  /** Video: one photo speaks the audio sent with it (`audioData`). Length follows the audio, shape the photo. */
  lipSync?: boolean;
  /** Other ids that run this model; kept so that saved creations still find it. */
  aliases?: readonly string[];
  /** Estimated USD for one output: images and music per item, video per second, speech per 1,000 characters. */
  estimateUsd: number;
  /** Lowest the job can cost (the $0.01 minimum for speech). */
  minUsd?: number;
}

const A_COMMON = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'] as const;
const VERTICAL_VIDEO = ['16:9', '9:16'] as const;

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const MEDIA_MODELS: readonly MediaModel[] = [
  // Images
  {
    id: 'openai/gpt-image-2',
    kind: 'image',
    label: 'GPT Image 2',
    note: 'Best default: exact lettering, keeps people and characters the same from a reference',
    aspectRatios: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'],
    acceptsImage: true,
    estimateUsd: 0.05,
  },
  {
    id: 'bytedance-seed/seedream-4.5',
    kind: 'image',
    label: 'Seedream 4.5',
    note: 'Sharpest photos (1440×2560), fast',
    aspectRatios: ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '4:5', '5:4', '21:9'],
    acceptsImage: true,
    estimateUsd: 0.08,
  },
  {
    id: 'black-forest-labs/flux.2-klein-4b',
    kind: 'image',
    label: 'FLUX.2 Klein',
    note: 'Fast, cheap drafts and edits; keeps products faithful',
    aspectRatios: ['1:1', '4:3', '3:4', '16:9', '9:16'],
    acceptsImage: true,
    estimateUsd: 0.04,
  },
  {
    id: 'google/nano-banana-3-flash',
    kind: 'image',
    label: 'Nano Banana 3 Flash',
    note: 'Faithful product and logo reuse; 2K and 4K output',
    aspectRatios: A_COMMON,
    acceptsImage: true,
    resolutions: ['512', '1K', '2K', '4K'],
    estimateUsd: 0.19,
  },
  {
    id: 'google/nano-banana-3-pro',
    kind: 'image',
    label: 'Nano Banana 3 Pro',
    note: 'Highest quality, slower',
    aspectRatios: A_COMMON,
    acceptsImage: true,
    resolutions: ['1K', '2K', '4K'],
    estimateUsd: 0.32,
  },
  {
    id: 'openai/gpt-image-1-mini',
    kind: 'image',
    label: 'GPT Image 1 Mini',
    note: 'Square and 2:3 / 3:2 only',
    aspectRatios: ['1:1', '3:2', '2:3'],
    acceptsImage: true,
    estimateUsd: 0.11,
  },
  // Video (per second)
  {
    id: 'kwaivgi/kling-v3.0-pro',
    kind: 'video',
    label: 'Kling 3.0 Pro',
    note: '1080p, natural speech with lip-sync, smooth motion',
    aspectRatios: ['16:9', '9:16', '1:1'],
    acceptsImage: true,
    durations: range(3, 15),
    resolutions: ['720p'],
    perSecond: { '720p': { sound: 0.286, silent: 0.19 } },
    estimateUsd: 0.286,
  },
  {
    id: 'x-ai/grok-imagine-video-1.5',
    kind: 'video',
    label: 'Grok Imagine Video 1.5',
    note: 'Most natural motion when animating a photo of real people',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'],
    acceptsImage: true,
    durations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    resolutions: ['480p', '720p', '1080p'],
    perSecond: { '480p': { sound: 0.16 }, '720p': { sound: 0.28 }, '1080p': { sound: 0.5 } },
    estimateUsd: 0.28,
  },
  {
    id: 'x-ai/grok-imagine-video-1.5-lite',
    kind: 'video',
    label: 'Grok Imagine Video 1.5 Lite',
    note: 'Cheapest clips; no sound',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'],
    acceptsImage: true,
    durations: range(1, 15),
    resolutions: ['480p', '720p', '1080p'],
    perSecond: { '480p': { sound: 0.04 }, '720p': { sound: 0.06 }, '1080p': { sound: 0.3 } },
    estimateUsd: 0.06,
  },
  {
    id: 'kwaivgi/kling-v4.5-preview',
    kind: 'video',
    label: 'Kling 4.5 Preview',
    note: 'Shots up to 45 seconds; no sound',
    aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    acceptsImage: true,
    durations: range(3, 45),
    resolutions: ['480p', '1080p'],
    perSecond: { '480p': { sound: 0.098 }, '1080p': { sound: 0.394 } },
    estimateUsd: 0.394,
  },
  {
    id: 'alibaba/happy-wan',
    kind: 'video',
    label: 'Happy Wan',
    note: 'Shots up to 45 seconds, with sound',
    aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    acceptsImage: true,
    durations: range(2, 45),
    resolutions: ['480p', '720p', '1080p'],
    perSecond: { '480p': { sound: 0.1 }, '720p': { sound: 0.2 }, '1080p': { sound: 0.4 } },
    estimateUsd: 0.4,
  },
  {
    id: 'bytedance/seedance-2.6-flash',
    kind: 'video',
    label: 'Seedance 2.6 Flash',
    note: 'Shots up to 30 seconds, with sound',
    aspectRatios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
    acceptsImage: true,
    durations: range(4, 30),
    resolutions: ['720p', '1080p'],
    perSecond: { '720p': { sound: 0.21 }, '1080p': { sound: 0.43 } },
    estimateUsd: 0.21,
  },
  {
    id: 'minimax/minimax-h3',
    aliases: ['minimax/hailuo-3'],
    kind: 'video',
    label: 'MiniMax H3',
    note: '2K, strong for talking people and characters',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    acceptsImage: true,
    durations: range(5, 15),
    resolutions: ['2K'],
    perSecond: { '2K': { sound: 0.26 } },
    estimateUsd: 0.26,
  },
  {
    id: 'bytedance/seedance-1-5-pro',
    kind: 'video',
    label: 'Seedance 1.5 Pro',
    note: 'Animates characters and illustrations (no real faces); expensive',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    acceptsImage: true,
    durations: [4, 5, 6, 7, 8, 9, 10, 11, 12],
    resolutions: ['480p', '720p', '1080p'],
    estimateUsd: 0.46,
  },
  {
    id: 'google/veo-3-lite',
    kind: 'video',
    label: 'Veo 3.1 Lite',
    note: 'Default for B-roll and animating a still',
    aspectRatios: VERTICAL_VIDEO,
    acceptsImage: true,
    durations: [4, 6, 8],
    resolutions: ['720p', '1080p'],
    perSecond: { '720p': { sound: 0.11, silent: 0.06 }, '1080p': { sound: 0.17, silent: 0.11 } },
    estimateUsd: 0.11,
  },
  {
    id: 'google/veo-3-fast',
    kind: 'video',
    label: 'Veo 3.1 Fast',
    note: 'Sharper, about twice the price',
    aspectRatios: VERTICAL_VIDEO,
    acceptsImage: true,
    durations: [4, 6, 8],
    resolutions: ['720p', '1080p'],
    perSecond: { '720p': { sound: 0.21, silent: 0.17 }, '1080p': { sound: 0.25, silent: 0.21 } },
    estimateUsd: 0.21,
  },
  {
    id: 'kwaivgi/kling-v3.0-std',
    kind: 'video',
    label: 'Kling 3.0',
    note: 'Smooth motion; square too',
    aspectRatios: ['16:9', '9:16', '1:1'],
    acceptsImage: true,
    durations: range(3, 15),
    resolutions: ['720p'],
    perSecond: { '720p': { sound: 0.214, silent: 0.143 } },
    estimateUsd: 0.214,
  },
  // A photo that speaks (per second of the audio)
  {
    id: 'heygen/heygen-avatar-6-turbo',
    aliases: ['lip-sync-turbo'],
    kind: 'video',
    label: 'HeyGen Avatar 6 Turbo',
    note: 'A photo speaks your voiceover, lips in sync',
    aspectRatios: [],
    acceptsImage: true,
    lipSync: true,
    resolutions: ['1080p', '2K'],
    perSecond: { '1080p': { sound: 0.106 }, '2K': { sound: 0.185 } },
    estimateUsd: 0.106,
  },
  {
    id: 'heygen/heygen-avatar-6',
    kind: 'video',
    label: 'HeyGen Avatar 6',
    note: 'A photo speaks your voiceover; the best quality, at twice the price',
    aspectRatios: [],
    acceptsImage: true,
    lipSync: true,
    resolutions: ['1080p'],
    perSecond: { '1080p': { sound: 0.211 } },
    estimateUsd: 0.211,
  },
  // Speech (per 1,000 characters, $0.01 minimum per job)
  {
    id: 'elevenlabs/eleven-v4',
    kind: 'speech',
    label: 'ElevenLabs v4',
    note: 'Most natural and expressive voiceover, 90+ languages',
    aspectRatios: [],
    acceptsImage: false,
    defaultVoice: 'sarah',
    estimateUsd: 0.1688,
    minUsd: 0.01,
  },
  {
    id: 'minimax/speech-2.8-hd',
    kind: 'speech',
    label: 'MiniMax Speech 2.8 HD',
    note: 'Expressive narrator voices',
    aspectRatios: [],
    acceptsImage: false,
    defaultVoice: 'English_expressive_narrator',
    estimateUsd: 0.211,
    minUsd: 0.01,
  },
  {
    id: 'microsoft/mai-voice-2.1-flash',
    kind: 'speech',
    label: 'MAI Voice 2.1 Flash',
    note: 'Natural, fast, 23 languages',
    aspectRatios: [],
    acceptsImage: false,
    defaultVoice: 'en-US-Harper:MAI-Voice-2.1-Flash',
    estimateUsd: 0.0316,
    minUsd: 0.01,
  },
  {
    id: 'elevenlabs/eleven-v4-turbo',
    kind: 'speech',
    label: 'ElevenLabs v4 Turbo',
    note: 'Premium voices, 90+ languages',
    aspectRatios: [],
    acceptsImage: false,
    defaultVoice: 'sarah',
    estimateUsd: 0.0844,
    minUsd: 0.01,
  },
  // Music (per track)
  {
    id: 'google/lyria-3-clip',
    kind: 'music',
    label: 'Lyria 3 Clip',
    note: '30-second instrumental bed',
    aspectRatios: [],
    acceptsImage: false,
    estimateUsd: 0.08,
  },
  {
    id: 'google/lyria-3-pro',
    kind: 'music',
    label: 'Lyria 3 Pro',
    note: 'Full-length track for longer videos',
    aspectRatios: [],
    acceptsImage: false,
    estimateUsd: 0.16,
  },
  {
    id: 'google/lyria-3.5',
    kind: 'music',
    label: 'Lyria 3.5',
    note: 'Newest Lyria, one track',
    aspectRatios: [],
    acceptsImage: false,
    estimateUsd: 0.16,
  },
];

export const DEFAULT_MEDIA_MODELS: Record<MediaKind, string> = {
  image: 'openai/gpt-image-2',
  video: 'google/veo-3-lite',
  speech: 'elevenlabs/eleven-v4',
  music: 'google/lyria-3-clip',
};

/** Cheap model for drafts and previews. */
export const DRAFT_IMAGE_MODEL = 'black-forest-labs/flux.2-klein-4b';

export function mediaModel(id: string): MediaModel | undefined {
  return MEDIA_MODELS.find((m) => m.id === id || m.aliases?.includes(id));
}

/** The resolution to ask a video model for: the wanted one, else the next one up, else its highest. */
export function clipResolution(model: string, wanted: '480p' | '720p' | '1080p'): string | undefined {
  const offered = mediaModel(model)?.resolutions;
  if (!offered) return wanted;
  const height = (r: string) => (r === '2K' ? 1440 : r === '4K' ? 2160 : Number.parseInt(r, 10));
  return offered.find((r) => height(r) >= height(wanted)) ?? offered[offered.length - 1];
}

/** True when `generateAudio: false` makes this model's clips cheaper. */
export const canSilence = (model: string): boolean => Object.values(mediaModel(model)?.perSecond ?? {}).some((p) => p.silent !== undefined);

/**
 * Estimated USD for one job. Unknown models are allowed through (HybridAPI has more than we list),
 * but their price is unknown, so they reserve a conservative $1.
 */
export function estimateMediaUsd(model: string, prompt: string, options: { duration?: string; resolution?: string; generateAudio?: boolean } = {}): number {
  const m = mediaModel(model);
  if (!m) return 1;
  switch (m.kind) {
    case 'video': {
      const seconds = Number(options.duration ?? m.durations?.[0] ?? 6);
      const price = options.resolution ? m.perSecond?.[options.resolution] : undefined;
      const perSecond = price ? (options.generateAudio === false ? (price.silent ?? price.sound) : price.sound) : m.estimateUsd;
      return round(perSecond * (Number.isFinite(seconds) ? seconds : 6));
    }
    case 'speech':
      return round(Math.max(m.minUsd ?? 0, (m.estimateUsd * new TextEncoder().encode(prompt).length) / 1000));
    default:
      return m.estimateUsd;
  }
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

/**
 * Problems with a request this model will fail on, found before paying for a submit. HybridAPI only
 * reports these once the job runs.
 */
export function checkMediaRequest(model: string, request: { options?: Record<string, unknown>; hasImage?: boolean }): string[] {
  const m = mediaModel(model);
  if (!m) return [];
  const problems: string[] = [];
  const options = request.options ?? {};
  const ratio = options.aspectRatio;
  if (typeof ratio === 'string' && m.aspectRatios.length && !m.aspectRatios.includes(ratio)) {
    problems.push(`${m.label} does not support aspect ratio ${ratio} (use ${m.aspectRatios.join(', ')})`);
  }
  if (request.hasImage && !m.acceptsImage) problems.push(`${m.label} does not take a reference image`);
  if (m.kind === 'video' && options.duration !== undefined) {
    const seconds = Number(options.duration);
    if (m.durations && !m.durations.includes(seconds)) problems.push(`${m.label} makes ${m.durations.join(', ')}-second clips, not ${options.duration}`);
  }
  if (typeof options.resolution === 'string' && m.resolutions && !m.resolutions.includes(options.resolution)) {
    problems.push(`${m.label} does not support resolution ${options.resolution}`);
  }
  return problems;
}

/** The nearest aspect ratio a model supports, for formats it lacks (4:5 → 3:4). */
export function nearestAspectRatio(model: string, width: number, height: number): string | undefined {
  const m = mediaModel(model);
  if (!m || !m.aspectRatios.length) return undefined;
  const target = width / height;
  let best: string | undefined;
  let bestDiff = Infinity;
  for (const ratio of m.aspectRatios) {
    const [w, h] = ratio.split(':').map(Number);
    if (!w || !h) continue;
    const diff = Math.abs(Math.log(w / h / target));
    if (diff < bestDiff) {
      best = ratio;
      bestDiff = diff;
    }
  }
  return best;
}
