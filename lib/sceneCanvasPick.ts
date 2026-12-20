/**
 * U1 finding 17: the gloss auto-adjust sampler used
 * document.querySelector('canvas') — the FIRST canvas in the document,
 * which is not necessarily the 3D scene. Pick the canvas with the
 * largest drawing area instead (the scene canvas fills the stage; UI
 * canvases are small). Ties keep the earlier element; zero-area canvases
 * are never picked. Pure over {width,height}.
 */
export function pickSceneCanvas<T extends { width: number; height: number }>(canvases: ArrayLike<T>): T | null {
  let best: T | null = null;
  let bestArea = 0;
  for (let i = 0; i < canvases.length; i += 1) {
    const c = canvases[i];
    const area = (c.width > 0 && c.height > 0) ? c.width * c.height : 0;
    if (area > bestArea) {
      best = c;
      bestArea = area;
    }
  }
  return best;
}
