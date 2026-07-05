import type { CarParams } from './params';

export const PRESETS: Record<string, CarParams> = {
  Sedan: {
    length: 4.6, width: 1.82, rideF: 0.15, rideR: 0.16,
    noseTopH: 0.58, hoodH: 0.92, deckH: 0.94, tailH: 0.88,
    noseLift: 0.10, bodyP: 2.7,
    cabinStart: 0.33, cabinEnd: 0.80, windshieldLen: 0.15, rearWindowLen: 0.17,
    roofH: 1.42, cabinWidth: 0.84,
    diffStart: 0.94, diffAngleDeg: 3, splitterLen: 0,
    wingOn: 0, wingChord: 0.25, wingSpan: 1.4, wingAoaDeg: 6, wingHeight: 1.0, wingCamber: 0.05,
    wheelR: 0.33, wheelW: 0.24, frontAxle: 0.82, wheelbase: 2.85, trackHalf: 0.78,
  },
  'GT / Sports': {
    length: 4.5, width: 1.95, rideF: 0.10, rideR: 0.12,
    noseTopH: 0.50, hoodH: 0.80, deckH: 0.96, tailH: 0.94,
    noseLift: 0.08, bodyP: 2.4,
    cabinStart: 0.36, cabinEnd: 0.74, windshieldLen: 0.17, rearWindowLen: 0.20,
    roofH: 1.20, cabinWidth: 0.80,
    diffStart: 0.86, diffAngleDeg: 8, splitterLen: 0.09,
    wingOn: 1, wingChord: 0.28, wingSpan: 1.55, wingAoaDeg: 8, wingHeight: 1.08, wingCamber: 0.06,
    wheelR: 0.34, wheelW: 0.28, frontAxle: 0.85, wheelbase: 2.65, trackHalf: 0.82,
  },
  'Open-wheeler': {
    length: 5.0, width: 1.05, rideF: 0.06, rideR: 0.09,
    noseTopH: 0.30, hoodH: 0.55, deckH: 0.75, tailH: 0.55,
    noseLift: 0.05, bodyP: 2.0,
    cabinStart: 0.42, cabinEnd: 0.66, windshieldLen: 0.08, rearWindowLen: 0.10,
    roofH: 0.95, cabinWidth: 0.65,
    diffStart: 0.80, diffAngleDeg: 11, splitterLen: 0.30,
    wingOn: 1, wingChord: 0.38, wingSpan: 1.5, wingAoaDeg: 13, wingHeight: 0.90, wingCamber: 0.08,
    wheelR: 0.36, wheelW: 0.36, frontAxle: 1.05, wheelbase: 3.2, trackHalf: 0.75,
  },
};

export const DEFAULT_PRESET = 'Sedan';
