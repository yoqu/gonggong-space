function ease(t: number) {
  const x = Math.min(1, Math.max(0, t))
  return x * x * (3 - 2 * x)
}

export function vault(t: number, width: number, height: number) {
  const load = ease(t / 0.12) * (1 - ease((t - 0.12) / 0.15))
  const sweep = ease((t - 0.12) / 0.6)
  const arch = ease((t - 0.12) / 0.26) * (1 - ease((t - 0.38) / 0.41))
  const drop = ease((t - 0.44) / 0.35)
  return {
    x: width * sweep - load * 12 + arch * 13,
    y: height * drop + load * 8 - arch * 54,
    scale: 1 - 0.24 * sweep + 0.06 * arch,
  }
}
