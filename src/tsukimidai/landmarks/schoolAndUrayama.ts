import { LANDMARKS } from '../config';

/**
 * Analytical terrain height on Urayama (Back Mountain) dome hill.
 */
export function getUrayamaHeight(
  x: number,
  z: number,
  centerX = LANDMARKS.urayama.x,
  centerZ = LANDMARKS.urayama.z
): number {
  const u = LANDMARKS.urayama;
  const dist = Math.hypot(x - centerX, z - centerZ);
  if (dist >= u.hillRadius) return 0;
  const t = dist / u.hillRadius;
  const c = Math.cos(t * Math.PI * 0.5);
  return u.hillHeight * Math.pow(c, 1.35);
}
