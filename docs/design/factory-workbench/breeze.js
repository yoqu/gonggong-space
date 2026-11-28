/**
 * Ventilation: fresh air comes in through the open north windows (−Z) and drifts south (+Z).
 * Gust fronts travel down the room, so neighbouring plants lean together a beat apart instead of
 * each wobbling on its own clock.
 */

let vent = 1

/** 0 = windows shut (a faint HVAC trickle), 1 = office-hours airflow. */
export function setVentilation(v) {
  vent = v
}

export function ventilation() {
  return vent
}

/**
 * Air at a floor point: `x`,`z` lean offset in metres for a ~1.5 m plant, `flutter` a small fast
 * leaf tremble in radians. Optional `phaseLag` (seconds) lets foliage canopies and tips trail branches.
 */
export function airAt(x, z, t, phaseLag = 0) {
  const tt = t - phaseLag
  const front = z * 0.42 - tt * 1.05 + Math.sin(x * 0.27 + tt * 0.13) * 1.4
  const swell = 0.5 + 0.5 * Math.sin(z * 0.19 - tt * 0.47 + x * 0.11)
  const gust = (0.5 + 0.5 * Math.sin(front)) ** 3 * (0.72 + 0.28 * swell)
  const s = vent * (0.32 + 0.68 * gust)
  return {
    x: (Math.sin(tt * 0.41 + z * 0.23 + x * 0.11) * 0.75 + Math.cos(tt * 0.89 + x * 0.31) * 0.25) * 0.009 * s,
    z: 0.044 * s,
    flutter: (Math.sin(tt * 6.1 + x * 3.7 + z * 2.3) * 0.6 + Math.sin(tt * 9.3 + x * 1.3 - z * 1.1) * 0.4) * 0.078 * s,
    gust: gust * vent,
  }
}
