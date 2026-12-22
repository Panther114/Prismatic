import type {ResolutionPreset, RenderSettings} from "../types";

export const RESOLUTIONS: Record<ResolutionPreset, {width: number; height: number}> = {
  "720p": {width: 1280, height: 720},
  "1080p": {width: 1920, height: 1080},
  "4k": {width: 3840, height: 2160},
  square: {width: 1080, height: 1080},
  portrait: {width: 1080, height: 1920},
};

export function buildRenderSettings(
  resolution: ResolutionPreset,
  audioBitrate: RenderSettings["audioBitrate"],
): RenderSettings {
  return {
    resolution,
    ...RESOLUTIONS[resolution],
    audioBitrate,
  };
}

/** File name for an export; every script is kept, only reserved characters are replaced. */
export function visualsFileName(title: string, fallback = "Track") {
  const base = [...title.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim()]
    .slice(0, 80).join("").replace(/[. ]+$/, "") || fallback;
  return `${base} - Visuals.webm`;
}
