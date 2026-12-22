import type {QualityGrade, Track, TrackQuality} from "../types";

export const GRADE_LABEL: Record<QualityGrade, string> = {
  excellent: "Excellent",
  high: "High",
  good: "Good",
  fair: "Fair",
  low: "Low",
};

/** Typical MP3 bitrate whose encoder low-pass sits at this frequency. */
export function equivalentBitrate(cutoffHz: number): string {
  if (cutoffHz >= 19_900) return "320 kbps";
  if (cutoffHz >= 19_200) return "256 kbps";
  if (cutoffHz >= 18_300) return "192 kbps";
  if (cutoffHz >= 16_900) return "160 kbps";
  if (cutoffHz >= 15_500) return "128 kbps";
  return "below 128 kbps";
}

/** One-line explanation shown on hover. */
export function qualityDescription(quality: TrackQuality): string {
  const head = `${GRADE_LABEL[quality.grade]} quality · ${quality.score}/100`;
  if (!quality.cutoffHz) {
    return `${head}\nNo encoder cut-off: the audio keeps its full frequency range.`;
  }
  const khz = (quality.cutoffHz / 1000).toFixed(1);
  return `${head}\nAudio stops at ${khz} kHz, as in a ${equivalentBitrate(quality.cutoffHz)} source.`;
}

/** Sort key for the quality column; unmeasured tracks sort last. */
export function qualityScore(track: Track): number | null {
  return track.quality ? track.quality.score : null;
}
