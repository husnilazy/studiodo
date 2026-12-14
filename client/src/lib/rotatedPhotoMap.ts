/** Which photo each frame slot shows on tick `k`: every photo moves through the slots, so the picture is never still. */
export function rotatedPhotoMap(slotCount: number, photoCount: number, k: number): Record<number, number> {
  const map: Record<number, number> = {};
  for (let slot = 0; slot < slotCount; slot++) map[slot] = (slot + k) % photoCount;
  return map;
}
