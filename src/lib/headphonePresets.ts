/**
 * Headphone frequency-response corrections toward the Harman target.
 * Parametric EQ data from the AutoEQ project (github.com/jaakkopasanen/AutoEq, MIT licence);
 * measurement source noted per model.
 */

import type {EqFilter} from "./equalizer";

export type HeadphonePreset = {
  id: string;
  name: string;
  measuredBy: string;
  /** Recognizes the headphones in the name of the system playback device. */
  device: RegExp;
  /** Advice shown when the headphones run their own processing. */
  note?: string;
  filters: EqFilter[];
};

const SONY_NOTE = "In the Sony Sound Connect app, set Equalizer to Off so that two equalizers do not stack, and choose \"Priority on Sound Quality\" as the Bluetooth connection mode.";

export const HEADPHONE_PRESETS: HeadphonePreset[] = [
  {
    id: "sony-wh-1000xm5",
    name: "Sony WH-1000XM5",
    measuredBy: "oratory1990",
    device: /WH-?1000XM5/i,
    note: SONY_NOTE,
    filters: [
      {type: "lowshelf", freq: 105, gain: -3.2, q: 0.7},
      {type: "peaking", freq: 2448, gain: 6.9, q: 2.46},
      {type: "peaking", freq: 173, gain: -5.6, q: 0.96},
      {type: "peaking", freq: 3028, gain: -5.4, q: 2.03},
      {type: "peaking", freq: 1327, gain: 3.3, q: 0.58},
      {type: "highshelf", freq: 10000, gain: 4.9, q: 0.7},
      {type: "peaking", freq: 6110, gain: -2.3, q: 5.81},
      {type: "peaking", freq: 875, gain: -1.2, q: 4.07},
      {type: "peaking", freq: 1197, gain: 1, q: 3.28},
      {type: "peaking", freq: 63, gain: 0.4, q: 2.13},
    ],
  },
  {
    id: "sony-wh-1000xm4",
    name: "Sony WH-1000XM4",
    measuredBy: "oratory1990",
    device: /WH-?1000XM4/i,
    note: SONY_NOTE,
    filters: [
      {type: "lowshelf", freq: 105, gain: -4.2, q: 0.7},
      {type: "peaking", freq: 143, gain: -5.2, q: 1.1},
      {type: "peaking", freq: 2289, gain: 6.1, q: 1.57},
      {type: "peaking", freq: 56, gain: 1.2, q: 1.19},
      {type: "peaking", freq: 5144, gain: -3.2, q: 6},
      {type: "highshelf", freq: 10000, gain: -1, q: 0.7},
      {type: "peaking", freq: 407, gain: 1.7, q: 3.14},
      {type: "peaking", freq: 6715, gain: 3, q: 5.99},
      {type: "peaking", freq: 1007, gain: 1, q: 3.41},
      {type: "peaking", freq: 576, gain: -1.2, q: 3.55},
    ],
  },
  {
    id: "sony-wf-1000xm5",
    name: "Sony WF-1000XM5",
    measuredBy: "oratory1990",
    device: /WF-?1000XM5/i,
    note: SONY_NOTE,
    filters: [
      {type: "lowshelf", freq: 105, gain: 5.4, q: 0.7},
      {type: "peaking", freq: 68, gain: -4.8, q: 0.27},
      {type: "peaking", freq: 1377, gain: 2.6, q: 0.31},
      {type: "peaking", freq: 1806, gain: -3.5, q: 1.16},
      {type: "peaking", freq: 6875, gain: 1.8, q: 3.49},
      {type: "highshelf", freq: 10000, gain: 2.3, q: 0.7},
      {type: "peaking", freq: 3757, gain: 0.3, q: 2.56},
      {type: "peaking", freq: 5057, gain: -0.7, q: 5.7},
      {type: "peaking", freq: 449, gain: 0.3, q: 4.15},
      {type: "peaking", freq: 677, gain: -0.2, q: 2.75},
    ],
  },
  {
    id: "apple-airpods-max",
    name: "Apple AirPods Max",
    measuredBy: "oratory1990",
    device: /AirPods Max/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: -3, q: 0.7},
      {type: "peaking", freq: 7273, gain: 3.6, q: 2.41},
      {type: "peaking", freq: 218, gain: -2.9, q: 1.41},
      {type: "peaking", freq: 1031, gain: -3.2, q: 0.99},
      {type: "peaking", freq: 3185, gain: 3.1, q: 0.56},
      {type: "highshelf", freq: 10000, gain: -5.5, q: 0.7},
      {type: "peaking", freq: 9508, gain: 2.7, q: 2.2},
      {type: "peaking", freq: 66, gain: 0.6, q: 1.65},
      {type: "peaking", freq: 4045, gain: 2.1, q: 5.82},
      {type: "peaking", freq: 4834, gain: -1.8, q: 6},
    ],
  },
  {
    id: "apple-airpods-pro-2",
    name: "Apple AirPods Pro 2 (ANC)",
    measuredBy: "crinacle",
    device: /AirPods Pro/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: 0.5, q: 0.7},
      {type: "peaking", freq: 427, gain: -2.6, q: 0.8},
      {type: "peaking", freq: 3647, gain: 2.3, q: 0.77},
      {type: "peaking", freq: 9516, gain: 2.8, q: 3.44},
      {type: "peaking", freq: 76, gain: 1.9, q: 1.34},
      {type: "highshelf", freq: 10000, gain: -1.8, q: 0.7},
      {type: "peaking", freq: 5938, gain: 2.6, q: 1.27},
      {type: "peaking", freq: 6486, gain: -6.3, q: 5.92},
      {type: "peaking", freq: 1172, gain: 1.1, q: 5.05},
      {type: "peaking", freq: 3326, gain: -1.9, q: 4.4},
    ],
  },
  {
    id: "bose-qc-ultra",
    name: "Bose QuietComfort Ultra Headphones",
    measuredBy: "Rtings",
    device: /(QC|QuietComfort) Ultra(?! Earbuds)/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: -3, q: 0.7},
      {type: "peaking", freq: 5032, gain: 2.8, q: 3.69},
      {type: "peaking", freq: 156, gain: 1.5, q: 1.61},
      {type: "peaking", freq: 94, gain: -2.4, q: 2.32},
      {type: "peaking", freq: 2373, gain: -2.8, q: 5.58},
      {type: "highshelf", freq: 10000, gain: 2.7, q: 0.7},
      {type: "peaking", freq: 1633, gain: 2.6, q: 3.51},
      {type: "peaking", freq: 491, gain: -1.1, q: 2.5},
      {type: "peaking", freq: 2194, gain: -1, q: 3.76},
      {type: "peaking", freq: 36, gain: -0.5, q: 2.83},
    ],
  },
  {
    id: "sennheiser-momentum-4",
    name: "Sennheiser Momentum 4 Wireless",
    measuredBy: "oratory1990",
    device: /MOMENTUM 4/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: -7.4, q: 0.7},
      {type: "peaking", freq: 195, gain: -3.6, q: 1.22},
      {type: "peaking", freq: 2393, gain: 6.1, q: 1.81},
      {type: "peaking", freq: 1726, gain: 1.6, q: 1.71},
      {type: "peaking", freq: 2893, gain: -3.2, q: 5.94},
      {type: "highshelf", freq: 10000, gain: 0.5, q: 0.7},
      {type: "peaking", freq: 63, gain: 1.7, q: 2.86},
      {type: "peaking", freq: 652, gain: 1.2, q: 2.25},
      {type: "peaking", freq: 952, gain: -1, q: 3.69},
      {type: "peaking", freq: 316, gain: -0.9, q: 3.46},
    ],
  },
  {
    id: "sennheiser-hd-600",
    name: "Sennheiser HD 600",
    measuredBy: "oratory1990",
    device: /HD ?600/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: 6.5, q: 0.7},
      {type: "peaking", freq: 125, gain: -2.7, q: 0.55},
      {type: "peaking", freq: 8445, gain: 3.3, q: 1.61},
      {type: "peaking", freq: 522, gain: 0.7, q: 1.02},
      {type: "peaking", freq: 1298, gain: -1.2, q: 2.14},
      {type: "highshelf", freq: 10000, gain: -3.1, q: 0.7},
      {type: "peaking", freq: 3158, gain: -1.8, q: 3.67},
      {type: "peaking", freq: 2166, gain: 0.9, q: 3.32},
      {type: "peaking", freq: 6639, gain: 2.2, q: 5.82},
      {type: "peaking", freq: 5433, gain: -1.2, q: 5.7},
    ],
  },
  {
    id: "sennheiser-hd-650",
    name: "Sennheiser HD 650",
    measuredBy: "oratory1990",
    device: /HD ?650/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: 6.4, q: 0.7},
      {type: "peaking", freq: 8800, gain: 5.1, q: 1.42},
      {type: "peaking", freq: 118, gain: -3.1, q: 0.5},
      {type: "peaking", freq: 37, gain: 0.7, q: 3.96},
      {type: "peaking", freq: 3169, gain: -1.7, q: 3.89},
      {type: "highshelf", freq: 10000, gain: -2.1, q: 0.7},
      {type: "peaking", freq: 1227, gain: -1.2, q: 2.53},
      {type: "peaking", freq: 2055, gain: 1.2, q: 3.23},
      {type: "peaking", freq: 587, gain: 0.4, q: 1.19},
      {type: "peaking", freq: 5332, gain: -1.1, q: 5.75},
    ],
  },
  {
    id: "ath-m50x",
    name: "Audio-Technica ATH-M50x",
    measuredBy: "oratory1990",
    device: /ATH-M50x/i,
    filters: [
      {type: "lowshelf", freq: 105, gain: 0.6, q: 0.7},
      {type: "peaking", freq: 156, gain: -5.2, q: 0.73},
      {type: "peaking", freq: 326, gain: 5.3, q: 1.59},
      {type: "peaking", freq: 7077, gain: 2.8, q: 2.22},
      {type: "peaking", freq: 3483, gain: 2.1, q: 5.82},
      {type: "highshelf", freq: 10000, gain: -4.1, q: 0.7},
      {type: "peaking", freq: 45, gain: -1.1, q: 1.9},
      {type: "peaking", freq: 66, gain: 1.4, q: 3.59},
      {type: "peaking", freq: 787, gain: -0.5, q: 1.79},
      {type: "peaking", freq: 1640, gain: 0.9, q: 3.41},
    ],
  },
];

export function headphonePreset(id: string | null | undefined): HeadphonePreset | undefined {
  return HEADPHONE_PRESETS.find((preset) => preset.id === id);
}

/** The preset whose headphones are the current playback device. */
export function presetForDevice(deviceName: string | null | undefined): HeadphonePreset | undefined {
  return deviceName ? HEADPHONE_PRESETS.find((preset) => preset.device.test(deviceName)) : undefined;
}
