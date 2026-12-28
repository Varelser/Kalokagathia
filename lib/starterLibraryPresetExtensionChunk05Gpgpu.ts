import type { PresetRecord } from '../types';
import { combineLumaMaps } from './shapeBoolean';
import { createStarterPreset } from './starterLibraryCore';
import { SAMPLE_SVG_STAR } from './svgMorph';
import { SAMPLE_OBJ_SPHERE, SAMPLE_OBJ_TORUS_KNOT } from './objMorph';
import { SAMPLE_OBJ_CSG_CUBE_MINUS_SPHERE, SAMPLE_OBJ_CSG_EXTRUDE_TWIST_MINUS_SPHERE, SAMPLE_OBJ_CSG_HULL_BRIDGE, SAMPLE_OBJ_CSG_REFINE_DIFF, SAMPLE_OBJ_CSG_CUSTOM_STAR, SAMPLE_OBJ_CSG_MESH_TORUS } from './csgSampleObj';


// Phase U samples: tiny embedded images for the sprite / Layer Map
// starters. SPRITE_STAR is a white 5-point star on transparency
// (96x96 PNG, the sprite's luminance x alpha becomes the particle
// shape); MAP_BLOB is an opaque radial blob (white centre fading to
// black) used as the gradient-image source the Layer Map samples.
const SAMPLE_SPRITE_STAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAABEElEQVR42u3asRXCMBAEUfXftElICUh8q9s/Deg08wBZ5hwAAIB/eb4wIUCvfBEEEECAYfkiCEC+CAKQL4IAAggwLF8EAcgXQQDyRRBAAAGG5YsgAPkiCCCAAMPyRRCAfBFekFsZ6SmH2M2haAv4lNAX8hVFZcBvA60Bpyh6A46wNAc8P9Ad8PBGe8iTM/GuJNwXNUVwOUd+ZwTX1OR3RvAmjPi+CN4Jk98Zwb8jyBeAfBEEEEAAAcgXQQABBBCAfBEEEEAAAQT4IUmAQfkivBwgaa2qADesuTbAbeuukb9phqsCNMwSG6BtnpgA5hrapBkHN2fOoY2Zd2hD5h7ciNmHNrDlFHcAAAAAAAAA3M0HkhCpiU98DrEAAAAASUVORK5CYII=';

// Phase AD sample: a 4x1 flipbook sheet (128x32) — four discs of
// growing radius, so an age-driven particle visibly swells frame
// by frame over its life.
const SAMPLE_SPRITE_SHEET_GROW = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAAAgCAYAAADaInAlAAABP0lEQVR4nO2bOxYCMQwD9/6Xhvdo6MhaPwLRHMAayymWgusqpfwOjwXf9isGVkfvY/hj0OP3ERhJlM0evg9BTLJw9fEVTkeTLFx7co3T0aQL15xZ57MlqeXSpavyVD7bkVwwXbo6j/XZjuSCnso/O7kyEZftSC+prfqejysTcYFKogcOstxL0u0OfVx5qA9cEDwQyHItyeYhPu7MiQtdEDSUyFP7sHmIjztz4kIXBA0l8tQ+bB7i486cuNAFQUOJPLUPm4f4uDMnLnRB0FAiT+3D5iE+7syJC1USPBDIci3J5iE+7syJC1wUNWyY5V6Qbnbo48pDfbYjvaC25ns+rkzEZUuSC3oq7wOgSS6XLlydx/psTWqpdNmqPJVPOeRXSFmQLFt7bo1TOeAjtAxIFNzjlxc9fOlfw8qbHr1IeQK3TCsLcourFQAAAABJRU5ErkJggg==';
const SAMPLE_MAP_BLOB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAPi0lEQVR42u2dWahWVRTH1UobbLBZLUvTRrPMcqhsMoe0slFzSK3E0kwr50rTilRyoESTJtJKooKsEEqFtFCoQEIwoh4CXwKhl956WvHb8L+sb7vPN1y9nmOdhwXfPWfvtdf5/9f+r3XOvfd8rVq1amWl5WrFD7J169bNspKAwwR2mzZtmmVHCSnFAt0DeMwxxxxkxx57bFVLzcki5X9NQAr0FNDHHXfcQda2bdukpcamiCkYGfkAH4MeA+6BbdeuXZMdf/zxVc2PTZETExKT8Z8lIAV8CvQY6BNOOKHJTjzxxLrMz4mJySIjRyLyAT4G3QMuIE866aRg7du3b7KTTz65qvmxmu+J8YTEZORExJEH3kuLB90DLkBPOeWUYKeeemqw0047rappnOZ5YjwhIsNLVU5EtCz49QIv0AW2AO3QoUOw008/PdgZZ5xR1TRO8zwxIkRk1EtEC5Nw+MHPynoushboAluAnnnmmXbWWWc12dlnn13V/FjmemJESDUyvDSldkNhCaiW9T7jY+Bj0AW4AD3nnHPs3HPPDdaxY8dgnTp1SprOazxzPTEixJMRExHviCOwG1oO/FhqsoD3oAtwAd25c+dg5513np1//vlN1qVLlwrz5xireSLGEyIysoiIpamFSTi8khNnveQmBt5newy6wBa4F1xwgV144YXBunbtWtU0jjmeHHzGZPhdERMhWYp3QwtI0qGDX03rlfXobpzxAl6ZLtAFOIB269bNLrroIuvevXuwHj16NNnFF18czB/TOOYwV6SIENbQzoiJ0I4g1ng3VJOkXAjIAt9rvc96aXwMvLJdoHvABfIll1xil156abDLLrss2OWXX15hOq5xzBE5nhCR4XeFJ0I1It4NkqQWIOHwgu8lJ8569DcFvDJdoAtwAX3FFVdYz5497corrwzWq1evpOk8Y5kjYkSIyNDOSBFBjKnd4CXpMJNw6OB7vY8lx2c9+iupEfDKdrJVoHvAr7rqKrv66quD9e7d26655ppgffr0qTAdZ4zGM9cTIjJYS7vCE0FsxOh3Q0qSqhXnFiXAdzupzCdALzmprEeHJTUeeLI1Bl1AX3vttXbddddZ3759g/Xr1y9pOs9Y5oiYmAzW8kRImogtazdIkjwJficcQnfUvOxvBPw461PAIyEedAHev39/GzBggF1//fV2ww03BLvxxhuTpvOMZQ5zRYgng7VSRMS7oRESDmEXtBz4khyf9dJ45CAGnqz1oAvsm266yW6++Wa75ZZbgt16661J03nGMkekeDJYIyaCWFQj/G6QJLUwCY3rvm81VXBrgY/eKuvRY0lNDDzZK9AF9m233Wa33367DR48ONiQIUOCDR06NJh+1nnGMkekiAx8x0RImohJu4FYa5HguyO1qM2sB43rfgw+RSoGX3qvQsuF+aynWCILAp5MHThwYMhegBs0aFAT2MOGDbM77rjDhg8fbiNGjAh25513VpiOM4axzBEp+MInvlmDtUQEMRCL3w0igdhVF2ISfHckEppZDxqTHt/x+G4nlfnSey85ynp0mcKpjBfwZK9AF+B33XWX3X333TZy5Ei755577N57700a5xjDWOaIEJGBbxGhHUEMxKLd4CVJdSG1E3x3FHdGDe6CxqQn1n21mr7gxuBT7Njm6G6c9ciDMl7AC3QBft9999n9999vDz74YLBRo0bZ6NGjK4xjOs9Y5ogQkSEitCNYO94NxEisxJwiQYVZLWqqHjQoRbUJyJIe6T49swdfmp8FPkVRWY9WIxMeeIH+wAMPNIE9ZswYGzt2rI0bN87Gjx8f7OGHHw6mnznHGMaKFHyIDE8Ea7K2dgMxZZEQ1wSulWvOqgexFDWLgGpdT6z73LjQO9O++YLLVo7BZ9ujwxRHMpEiikyg42QrYJHFAh1QAXnChAk2adIke+SRR+zRRx8N9thjjwXTz5xjDGOZw1yRgU98swZrsSZrEwOxEBOxxST4msC1cY1cK9cc14NmdkW1s993PSnpUdGlh6aN8wU3Bb60XlmPZqPhZCtgkcVkNEACKiBPnjzZpkyZYo8//rg98cQTwaZOnRpMP3OOMYxlDnPxgS984ps1WIs1tRtUG1Ik+MLMtXGNvijHUhR3Rc0iIJX99UgPWkkvTTungpsCX5Ljsx65IFsBa+LEiQE8gQ6406ZNs+nTp9tTTz1lM2bMCDZz5sxg+plzjGEsc0QGvvCJb9ZgLb8bJEkpElSYuSauLa4HWVLUwC6oL/vjwpuSHhVdemraOjoLaX4KfHSZgqmsV8YDGtlMdgMo4D799NP27LPP2qxZs2z27Nk2Z86cCuMY5xjDWOYwFx/4EhGsod3A2sSQIkE1gWvgWrgmFeWUFMUFuYFdUJ/2++zXAzYyICU9aCe9Ne0dHQZFDp2V7Ah85OChhx4KWk2GIhtkrYAnuwEUcOfOnWvz58+3BQsW2HPPPWfPP/98hXGMc4xhLHOYiw8RgW/WYC3WZG1i8CQQI7ESM7FzDVyLrwdeirQLwMTvggZqQX2dT7XsV8sZSw89Nm0enQbFLgU+skDhVNY/+eSTIXsBj8yeN29eAPeFF16wRYsW2eLFi23JkiX20ksvVRjHOMcYxjKHufjAFz7xrd3AmqydIoFYiZnYuYZYitSaVtsFDXREBxOQ6vtT2q/sV9dD2+alBy2l16bdo+Og6KG7bP0YfDSbTEU+yF4Bv3DhwgAsIL/yyiv26quv2tKlS23ZsmW2fPnyYHzmGOcYw1jmMFdE4BPfrMFaMQnERGzESKzETOyqB5IirlFdUbwLfC1I3RfUJCB116viW2/20znwnEXSI92n7aPzoPihv0iAwEceKKDPPPNMyFikRMC//PLLAViAfu2112zlypW2atUqW716dYVxjHOMYSxzmCsi8Ilv1mAt1hQJxEJMxEaMxKp6ICnimtQV1bML4vuCKjKULT/+rld9v+98vPbH2Z+SHto/OhCKIDqszBf4aDcZi4yQxQJ+xYoVAeTXX3/d1qxZY2vXrrV169ZVGMc4xxjGMkdE4Auf+GYNkaCdQCzERGzEmJKi1C5QLYg7IrDyd8c1ZKi6/MTFV32/73xS2a+uh1t/SQ9aSxtIJ0IxRI+RBA/+iy++GDIXSSGbAfONN94IAK9fv97eeuste+edd+zdd9+tMI5xjjGMZQ5z8YEvfOLbk8DaxEAsxERsxCgpInZ1RVm7QB2Rvy9IFeMqMtQ8+aEX1vN9dT5e+8kcdT08ApD0oLm0g3QkFEV0GWkQ+Gg4mo6ckM0CHoDfe+8927Bhg33wwQf24YcfVhjHOMcYxooIfOALn/gWCazJ2sRALMREbJIiYlZXxLX4WqCOSL8/AItDkKFsArLkxxdf9f3qfLz2K/vpMHgU4KUHDaYzoTiiz0gEWSrwyWCk5e233w6gbty40T766CP7+OOP7ZNPPrFPP/3UPvvss2B85hjnGMNY5jAXH/gSCazBWqzJ2sSgeiApIlZi9rtAtUAdke4Lsoqxl6GGCMjqfuqRH3pmbmDoHqT9qeyX9NAe0qFQJNFppELgv/nmmyGT33///ZDhgAvYn3/+uX3xxRf25Zdf2ldffRWMzxzjHGMYyxzm4gNfIoE1WIs1WZsYJEVZu4Br4Zq4Nq6xERmKu6GqBNSj/5IfPXaI5YeCxY2MOp9Y+5X93CBJeuhUKJboNZJB1gIckrJp06aQ3YAL0Fu2bLGvv/7atm7datu2bQvGZ45xjjGMZQ5z8YEvfOKbNViLNSVFxKJdENcCdURcky/GXob0eAJsmlEHKgmIn/3E+q/nPr77qSU/dBe0etL+OPuRBToWiia6jXSQvQCIvGzevDmA+80339j27dvt22+/tZ07d9p3330XjM8c4xxjGMsc5uIDX/jEN2uwFmvGu0C1gFiJuZYM+W5Iz4ey6oC/Kz6IgKwC7O9+4/bT67+6H8kPNzGx/PB4mG6D1k/a77OfthGZoHii30gIWSzwyXRA/v7772337t32ww8/2I8//hiMzxzjHGMYKxLwgS984ps1WMvvAtUCYiNGYo1lSDdmXKO6obgO+HY06644UQeqE5AqwFn677sffi/LTQ13mF5+eFJJ90EryCMD9NhnP3JBEUXHkRKBv2PHDtu1a1cAfM+ePfbzzz/b3r17g/GZY5xjDGNFAj7whU98+13A2sRALMREbF6GiJ1r4Fp8N5RVB7IKcbMISHVAqQKsB29Z+q/uhztOLz88NKMboTWU9iv76WQopug5kkJWA+xPP/0UwN63b5/9+uuv9ttvvwXjM8c4xxjGMoe5+MAXPrULVAtYmxiIxcsQsaobyqoDekCXKsQNdkLZd8BZHVA9Bdi3n9J/Og3uQHlsTBso+aE74S6WGymKps9+dB1pIbsB+JdffrHff//d/vjjD9u/f38wPnOMc4xhLHOY63cBvlmDtVhTMkQsxERs6oaI2bej9RTiWp1Qxh1x/S2of/4jAvT4gaeGcQHWowdaO35lGOs/TzBpC3mOI/nhhgrdpq2ksyGT0XckhiwHaED/888/7cCBA8H4zDHOMYaxzGEuPvCFT3xLhliTtYkhrgPESsx6NBEXYq5VjyViAlKdUI1WtDECfAuq5z969OwJ0LMf9f+eAFo/nuGjwdwcocm0iTxSoGDSvSAdtJd0OBRZMhupIdsB/K+//rK///47GJ85xjnGMJY5zMUHvvCJb9ZgLdZkbWIgFmKKCSB2PRuKCeCa9VyoVivaIgT4B3AxATzO9QSoA/L9vwhQAfYEoNncYFFIaTORFIotek+mk/UA/88//wTjM8c4xxjGMoe5+MAXPmMCVIhFgO4HfCckArimLALAoiTg/0ZAKUE5SVBZhFu4CJdtaI5taHkjlvONWPkookCPIsqHcUfwYVz5ODrnx9HlL2QK8guZ8leSOf9KsvylfAF+KV/+WUpOf5ZS/mFWzn+YVf5pYkH+NLH849wc/zi3/PP0nP88vfwHjYL8g0b5L0o5/otS+U96Of+TXvlvqgX4N9XyH7Vz/kft8lUFBXhVQfmyjpxf1lG+rqYAr6spX9iU8wubyleWFeCVZeVL+3J+aV/52soCvLayfHFrAV7cWr66uACvLi5f3p3zy7vL19cX4PX15Rc4FOALHMqvMCnAV5iUX+JTgC/xKb/Gqvwit/KL3MqvMiy/zLP8Ms/y62zLL3Quv9C5/ErzghNQjYgsMrxUxcRkmR/rfaRAzxn4fAiIiUiRkSLEmwc2BbK3GPAU6DkBny8BtciICYmJybLUHO+zIKAXi4AsMlKkNGIpX0W73lYFDKguUuqxo+HaWh0lQf5n7V/j4O28WSsNMwAAAABJRU5ErkJggg==';

// Phase X sample: a 64x64 ring luminance map for the raster-mask
// starter, computed (not embedded) so the numeric mask map the
// bake consumes is exact — 1 inside the annulus, 0 elsewhere.
const SAMPLE_MASK_RING = (() => {
  const width = 64;
  const height = 64;
  const map = new Array<number>(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      const ny = ((y + 0.5) / height) * 2 - 1;
      const r = Math.sqrt(nx * nx + ny * ny);
      map[y * width + x] = r >= 0.38 && r <= 0.82 ? 1 : 0;
    }
  }
  return { map, width, height };
})();

// Phase BF sample: a disc luminance map used as the Boolean
// operand, and the crescent composed from the ring minus this
// disc with lib/shapeBoolean.ts at module load — so the
// crescent starter's mask map is the exact output of the same
// code the UI's combine button runs.
const SAMPLE_MASK_DISC = (() => {
  const width = 64;
  const height = 64;
  const map = new Array<number>(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      const ny = ((y + 0.5) / height) * 2 - 1;
      const dx = nx - 0.34;
      const dy = ny + 0.12;
      map[y * width + x] = dx * dx + dy * dy <= 0.52 * 0.52 ? 1 : 0;
    }
  }
  return { map, width, height };
})();

const SAMPLE_MASK_CRESCENT = (() => {
  const combined = combineLumaMaps(
    SAMPLE_MASK_RING.map, SAMPLE_MASK_RING.width, SAMPLE_MASK_RING.height,
    SAMPLE_MASK_DISC.map, SAMPLE_MASK_DISC.width, SAMPLE_MASK_DISC.height,
    'difference',
  );
  return {
    map: combined ? Array.from(combined) : SAMPLE_MASK_RING.map,
    width: SAMPLE_MASK_RING.width,
    height: SAMPLE_MASK_RING.height,
  };
})();

export const STARTER_PRESET_EXTENSION_CHUNK_05_GPGPU: PresetRecord[] = [
  createStarterPreset('starter-gpgpu-boids-flock-array', 'GPGPU Boids Flock Array', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'ring',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.82,
        gpgpuSpeed: 1.0,
        gpgpuBoidsEnabled: true,
        gpgpuBoidsSeparation: 1.15,
        gpgpuBoidsAlignment: 0.72,
        gpgpuBoidsCohesion: 0.46,
        gpgpuBoidsRadius: 36,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 9,
        gpgpuTrailFade: 0.72,
        gpgpuStreakEnabled: true,
        gpgpuStreakLength: 18,
        gpgpuStreakOpacity: 0.42,
        gpgpuVelColorEnabled: true,
        gpgpuVelColorHueMin: 185,
        gpgpuVelColorHueMax: 255,
        gpgpuWindEnabled: true,
        gpgpuWindStrength: 0.34,
        gpgpuWindX: 0.5,
        gpgpuWindY: 0.0,
        gpgpuWindZ: 0.25,
      }),
  createStarterPreset('starter-gpgpu-curl-vortex-ribbon', 'GPGPU Curl Vortex Ribbon', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 12288,
        gpgpuEmitShape: 'shell',
        gpgpuSize: 1.2,
        gpgpuOpacity: 0.72,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.28,
        gpgpuCurlScale: 0.01,
        gpgpuVortexEnabled: true,
        gpgpuVortexStrength: 1.15,
        gpgpuVortexTilt: 0.42,
        gpgpuRibbonEnabled: true,
        gpgpuRibbonWidth: 4.6,
        gpgpuRibbonTaper: 0.86,
        gpgpuRibbonOpacity: 0.46,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 10,
        gpgpuTrailFade: 0.7,
        gpgpuVelColorEnabled: true,
        gpgpuVelColorHueMin: 210,
        gpgpuVelColorHueMax: 320,
      }),
  createStarterPreset('starter-gpgpu-attractor-smooth-tube', 'GPGPU Attractor Smooth Tube', {
        renderQuality: 'balanced',
        cameraControlMode: 'auto',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 8192,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.05,
        gpgpuOpacity: 0.68,
        gpgpuAttractorEnabled: true,
        gpgpuAttractorType: 'lorenz',
        gpgpuAttractorStrength: 1.08,
        gpgpuAttractorScale: 8.2,
        gpgpuSmoothTubeEnabled: true,
        gpgpuSmoothTubeCount: 24,
        gpgpuSmoothTubeRadius: 2.2,
        gpgpuSmoothTubeHistory: 14,
        gpgpuSmoothTubeOpacity: 0.78,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 12,
        gpgpuTrailFade: 0.76,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 9.5,
        gpgpuAgeColorEnabled: true,
        gpgpuAgeSizeEnabled: true,
      }),
  createStarterPreset('starter-gpgpu-fluid-metaball', 'GPGPU Fluid Metaball Basin', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 8192,
        gpgpuEmitShape: 'disc',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.74,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.028,
        gpgpuFluidDecay: 0.012,
        gpgpuFluidStrength: 1.12,
        gpgpuFluidInfluence: 0.92,
        gpgpuFluidScale: 1.45,
        gpgpuSphEnabled: true,
        gpgpuSphPressure: 3.6,
        gpgpuSphViscosity: 0.68,
        gpgpuSphRadius: 42,
        gpgpuSphRestDensity: 2.1,
        gpgpuMetaballEnabled: true,
        gpgpuMetaballResolution: 30,
        gpgpuMetaballStrength: 1.3,
        gpgpuMetaballIsoLevel: 84,
        gpgpuMetaballStyle: 'glass',
        gpgpuMetaballOpacity: 0.82,
        gpgpuMetaballParticleLimit: 960,
      }),
  createStarterPreset('starter-gpgpu-volumetric-ion-cloud', 'GPGPU Volumetric Ion Cloud', {
        renderQuality: 'cinematic',
        cameraControlMode: 'auto',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.25,
        gpgpuOpacity: 0.64,
        gpgpuVolumetricEnabled: true,
        gpgpuVolumetricRadius: 13,
        gpgpuVolumetricDensity: 2.4,
        gpgpuVolumetricOpacity: 0.72,
        gpgpuVolumetricSteps: 10,
        gpgpuWindEnabled: true,
        gpgpuWindStrength: 0.42,
        gpgpuWindX: 0.18,
        gpgpuWindY: 0.36,
        gpgpuWindZ: -0.14,
        gpgpuWindGust: 0.44,
        gpgpuVFieldEnabled: true,
        gpgpuVFieldType: 'spiral',
        gpgpuVFieldStrength: 0.92,
        gpgpuVFieldScale: 0.006,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 8.4,
        gpgpuAgeColorEnabled: true,
        gpgpuVelColorEnabled: true,
      }),
  createStarterPreset('starter-gpgpu-webgpu-curl-field', 'GPGPU WebGPU Curl Field', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: true,
        layer2Type: 'surface_shell',
        layer2Source: 'sphere',
        layer2Count: 2800,
        layer2MaterialStyle: 'glass',
        layer2HullOpacity: 0.12,
        layer2HullPointBudget: 768,
        layer2HullFresnel: 0.8,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuWebGPUEnabled: true,
        gpgpuCount: 12288,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.1,
        gpgpuOpacity: 0.74,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.36,
        gpgpuCurlScale: 0.009,
        gpgpuWindEnabled: true,
        gpgpuWindStrength: 0.24,
        gpgpuWindX: 0.12,
        gpgpuWindY: 0.18,
        gpgpuWindZ: 0.0,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
        gpgpuSortEnabled: true,
      }),
  createStarterPreset('starter-gpgpu-morph-trefoil', 'GPGPU Morph Trefoil', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.82,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.15,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'trefoil',
        gpgpuMorphStrength: 3.2,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.1,
        gpgpuMorphOrbitSpeed: 0.35,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-morph-gyroid', 'GPGPU Morph Gyroid', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'shell',
        gpgpuSize: 1.2,
        gpgpuOpacity: 0.78,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'gyroid',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.05,
        gpgpuMorphJitter: 0.06,
        gpgpuMorphOrbitSpeed: 0.25,
        gpgpuStreakEnabled: true,
        gpgpuStreakLength: 14,
        gpgpuStreakOpacity: 0.4,
      }),
  createStarterPreset('starter-gpgpu-morph-galaxy', 'GPGPU Morph Galaxy', {
        renderQuality: 'balanced',
        cameraControlMode: 'auto',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'disc',
        gpgpuSize: 1.15,
        gpgpuOpacity: 0.8,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'galaxy',
        gpgpuMorphStrength: 2.6,
        gpgpuMorphScale: 1.1,
        gpgpuMorphJitter: 0.08,
        gpgpuMorphOrbitSpeed: 0.5,
        gpgpuVelColorEnabled: true,
        gpgpuVelColorHueMin: 195,
        gpgpuVelColorHueMax: 285,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 9,
        gpgpuTrailFade: 0.72,
      }),
  // Pro-2 logo reveal: particles start scattered on a sphere shell
  // and the morph spring gathers them onto the imported SVG outline
  // (bundled sample star). No new mechanism — the reveal is the stock
  // morph combination (emit spread + strength + trails); swapping the
  // SVG source turns it into a client-logo reveal.
  createStarterPreset('starter-gpgpu-morph-svg-logo', 'GPGPU Morph SVG Logo (Star)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'svg',
        gpgpuMorphSvgSource: SAMPLE_SVG_STAR,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase J OBJ samples: imported-mesh morph targets. The OBJ source
  // text rides inside the preset (gpgpuMorphObjSource), so applying
  // the preset rebuilds the same surface cloud deterministically.
  createStarterPreset('starter-gpgpu-morph-obj-sphere', 'GPGPU Morph OBJ Sphere (Mesh)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_SPHERE,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-morph-obj-knot', 'GPGPU Morph OBJ Torus Knot (Mesh)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_TORUS_KNOT,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase K replica grammar: the morph cloud is chained into offset
  // copies (cumulative translation / rotation / scale steps plus a
  // per-copy orbit phase offset — an Echospace-style chain). The
  // point budget is shared, so the copies cost no extra particles.
  createStarterPreset('starter-gpgpu-morph-replica-knot-chain', 'GPGPU Morph Replica Knot Chain', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'trefoil',
        gpgpuMorphStrength: 3.2,
        gpgpuMorphScale: 0.62,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.35,
        gpgpuMorphReplicaCount: 4,
        gpgpuMorphReplicaSpacing: 0.55,
        gpgpuMorphReplicaAxis: 'x',
        gpgpuMorphReplicaRotation: 24,
        gpgpuMorphReplicaScaleStep: 0.9,
        gpgpuMorphReplicaPhaseStep: 30,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-morph-replica-sphere-scale', 'GPGPU Morph Replica Sphere Scale', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'geodesic',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 0.5,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.3,
        gpgpuMorphReplicaCount: 5,
        gpgpuMorphReplicaSpacing: 0.8,
        gpgpuMorphReplicaAxis: 'x',
        gpgpuMorphReplicaRotation: 0,
        gpgpuMorphReplicaScaleStep: 0.8,
        gpgpuMorphReplicaPhaseStep: 45,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase L terrain: particles tile a seeded fBm height field; the
  // gradient 'height' driver shades valleys dark and peaks bright
  // (monochrome elevation shading, Mir-style).
  createStarterPreset('starter-gpgpu-morph-terrain-range', 'GPGPU Morph Terrain Range', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.12,
        gpgpuMorphTerrainAmplitude: 0.7,
        gpgpuMorphTerrainFrequency: 1.8,
        gpgpuMorphTerrainOctaves: 5,
        gpgpuMorphTerrainSeed: 3,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'height',
        gpgpuGradPreset: 'custom',
        gpgpuGradStart: '#14161c',
        gpgpuGradMid: '#6e7885',
        gpgpuGradEnd: '#f4f7fa',
        gpgpuGradSpatialScale: 0.011,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Valley mist: a gentler field with the height ramp inverted —
  // bright haze pools in the valleys, dark rock on the heights.
  createStarterPreset('starter-gpgpu-morph-terrain-valley-mist', 'GPGPU Morph Terrain Valley Mist', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.08,
        gpgpuMorphTerrainAmplitude: 0.42,
        gpgpuMorphTerrainFrequency: 1.15,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 11,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'height',
        gpgpuGradPreset: 'custom',
        gpgpuGradStart: '#c9d2da',
        gpgpuGradMid: '#5d666f',
        gpgpuGradEnd: '#23262c',
        gpgpuGradSpatialScale: 0.013,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase O OBJ modes: the sample sphere filled solid (volume mode)
  // and the same sphere emitting along its normals at placement.
  // Both monochrome (near-white grey on black).
  createStarterPreset('starter-gpgpu-morph-obj-volume-sphere', 'GPGPU Morph OBJ Volume Sphere (Solid)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_SPHERE,
        gpgpuMorphObjSampleMode: 'volume',
        gpgpuMorphObjNormalSpeed: 0,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-morph-obj-normal-burst', 'GPGPU Morph OBJ Normal Burst', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_SPHERE,
        gpgpuMorphObjSampleMode: 'surface',
        gpgpuMorphObjNormalSpeed: 42,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase P terrain mesh: the polygon Mir landscape sharing the
  // point terrain's height field (same seed/params — ridges line
  // up), and the tunnel wrap viewed from inside. Both monochrome.
  createStarterPreset('starter-terrain-mesh-range', 'Terrain Mesh Range (Oros)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphTerrainAmplitude: 0.55,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-terrain-mesh-tunnel', 'Terrain Mesh Tunnel (Oros)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: false,
        gpgpuMorphTerrainAmplitude: 0.38,
        gpgpuMorphTerrainFrequency: 1.9,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 21,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: true,
        gpgpuTerrainMeshTexture: 'grid',
        gpgpuTerrainMeshScale: 1.6,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.25,
      }),
  createStarterPreset('starter-gpgpu-symmetry-radial6', 'GPGPU Symmetry Radial6 Mandala', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.25,
        gpgpuOpacity: 0.8,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.6,
        gpgpuCurlScale: 0.012,
        gpgpuCurlSymmetry: 'radial6',
        gpgpuVortexEnabled: true,
        gpgpuVortexStrength: 0.4,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-shape-lightning', 'GPGPU Shape Lightning Filaments', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 2.4,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.35,
        gpgpuPointShape: 'lightning',
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.9,
        gpgpuCurlScale: 0.01,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 6,
        gpgpuTrailFade: 0.7,
      }),
  createStarterPreset('starter-gpgpu-geom-torus', 'GPGPU Geom Torus Crystal', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 4096,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.2,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.2,
        gpgpuGeomMode: 'torus',
        gpgpuGeomScale: 0.85,
        gpgpuGeomEnvReflect: 0.55,
        gpgpuGeomSpinSpeed: 0.5,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.7,
        gpgpuCurlScale: 0.009,
      }),
  createStarterPreset('starter-gpgpu-gradient-blackbody', 'GPGPU Kinetix Blackbody', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.35,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.85,
        gpgpuCurlScale: 0.01,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 7,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'blackbody',
        gpgpuGradPreset: 'inferno',
        gpgpuGradStart: '#fef08a',
        gpgpuGradMid: '#ef4444',
        gpgpuGradEnd: '#4c0519',
      }),
  createStarterPreset('starter-gpgpu-gradient-prism', 'GPGPU Kinetix Prism', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'ring',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.8,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.3,
        gpgpuVortexEnabled: true,
        gpgpuVortexStrength: 0.55,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 9,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.2,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'prism',
        gpgpuGradPreset: 'nebula',
        gpgpuGradStart: '#e0f2fe',
        gpgpuGradMid: '#38bdf8',
        gpgpuGradEnd: '#8b5cf6',
      }),
  createStarterPreset('starter-gpgpu-gradient-nebula-blur', 'GPGPU Kinetix Nebula Radial', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.3,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.8,
        gpgpuCurlScale: 0.011,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'spatial',
        gpgpuGradPreset: 'nebula',
        gpgpuGradStart: '#e0f2fe',
        gpgpuGradMid: '#38bdf8',
        gpgpuGradEnd: '#8b5cf6',
        gpgpuGradSpatialScale: 0.008,
        postRadialBlurEnabled: true,
        postRadialBlurStrength: 0.55,
      }),
  createStarterPreset('starter-gpgpu-aux-deathburst', 'GPGPU Aux Death Burst', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.05,
        gpgpuTurbulence: 0.3,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.8,
        gpgpuCurlScale: 0.01,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 4,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuAuxMode: 'deathBurst',
        gpgpuAuxCount: 8192,
        gpgpuAuxIntensity: 1.6,
        gpgpuAuxLife: 0.8,
        gpgpuAuxSpeed: 30,
        gpgpuAuxSize: 1.2,
      }),
  // Phase Q child emitters: children born from parent events that
  // live with their OWN physics and colour (Parent/Child). Both
  // monochrome. (a) death-born children rise against gravity while
  // the parents fall; (b) bounce-born children linger in a dragged
  // vortex instead of flying off like the parents.
  createStarterPreset('starter-gpgpu-aux-child-antigravity', 'GPGPU Child Antigravity Rise', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#7d868f',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.3,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.8,
        gpgpuCurlScale: 0.01,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 4,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuAuxMode: 'deathBurst',
        gpgpuAuxCount: 8192,
        gpgpuAuxIntensity: 1.6,
        gpgpuAuxLife: 1.1,
        gpgpuAuxSpeed: 30,
        gpgpuAuxSize: 1.2,
        gpgpuAuxGravityScale: -1.6,
        gpgpuAuxDrag: 0.4,
        gpgpuAuxCurl: 0,
        gpgpuAuxColor: '#e8edf2',
      }),
  createStarterPreset('starter-gpgpu-aux-child-vortex', 'GPGPU Child Vortex Linger', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#9aa3ab',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.25,
        gpgpuTurbulence: 0.25,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.7,
        gpgpuCurlScale: 0.01,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 5,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuAuxMode: 'bounceSplash',
        gpgpuAuxCount: 8192,
        gpgpuAuxIntensity: 1.6,
        gpgpuAuxLife: 1.6,
        gpgpuAuxSpeed: 30,
        gpgpuAuxSize: 1.2,
        gpgpuAuxGravityScale: 0.3,
        gpgpuAuxDrag: 3.2,
        gpgpuAuxCurl: 3.0,
        gpgpuAuxColor: '#dfe5ea',
      }),
  createStarterPreset('starter-gpgpu-quadra-wells', 'GPGPU Quadra Wells', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'shell',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.8,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.18,
        gpgpuWellEnabled: true,
        gpgpuWellStrength: 1.7,
        gpgpuWellSoftening: 14,
        gpgpuWellOrbit: 0.85,
        gpgpuWellCount: 4,
        gpgpuWellSpread: 78,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.72,
      }),
  // Phase S path samples: the SVG star placed BY PATH instead of by
  // random pick. (1) 'along' + taper: particles own the outline in
  // arc-length order and the band narrows linearly toward the path
  // end, so the star reads as a drawn ribbon of varying width.
  // (2) 'writeOn' 0-60%: only the first 60% of the outline is drawn,
  // a stroke caught mid-gesture. Both are monochrome, per house style.
  createStarterPreset('starter-gpgpu-morph-svg-path-along', 'GPGPU Morph SVG Path Along (Tapered Star)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'svg',
        gpgpuMorphSvgSource: SAMPLE_SVG_STAR,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuMorphPathMode: 'along',
        gpgpuMorphPathTaper: 0.8,
        gpgpuMorphPathTaperShape: 'linear',
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-morph-svg-path-writeon', 'GPGPU Morph SVG Path Write-On (60%)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'svg',
        gpgpuMorphSvgSource: SAMPLE_SVG_STAR,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuMorphPathMode: 'writeOn',
        gpgpuMorphPathWriteOnStart: 0,
        gpgpuMorphPathWriteOnEnd: 0.6,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
// Phase U samples: (1) sprite image — every particle wears the
  // embedded star as its face (large points, slow drift so the glyph
  // reads). (2) age curve — a mountain size curve over a 6s life:
  // particles are born small, swell mid-life, shrink before death.
  // (3) Layer Map — the radial blob drives size and opacity per
  // property: the centre of the field is big and bright, the rim
  // fades away. All monochrome, per house style.
  createStarterPreset('starter-gpgpu-sprite-image-star', 'GPGPU Sprite Image (Star Face)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 4096,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 7.0,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.55,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuSpriteImage: SAMPLE_SPRITE_STAR,
        gpgpuTrailEnabled: false,
      }),
  createStarterPreset('starter-gpgpu-age-curve-mountain', 'GPGPU Age Curve (Mountain Size)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'shell',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.16,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 6,
        gpgpuAgeFadeIn: 0.06,
        gpgpuAgeFadeOut: 0.18,
        gpgpuAgeCurveSizeEnabled: true,
        gpgpuAgeCurveSizePoints: [0.3, 1.2, 2.4, 1.2, 0.3],
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-layer-map-blob', 'GPGPU Layer Map (Radial Blob)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 2.0,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuGradImageSource: SAMPLE_MAP_BLOB,
        gpgpuMapSizeAmount: 0.9,
        gpgpuMapOpacityAmount: 0.75,
        gpgpuTrailEnabled: false,
      }),
  // Phase T samples: (1) point light — a volume cloud whose core
  // around the light burns brighter than its rim (lighting only;
  // the physics is untouched). (2) spotlight cone — a light above
  // the field aimed straight down, so only the beam's column is
  // lit. (3) Light emitter — particles are born at the light
  // position and keep respawning there (the light itself is off:
  // the emitter only borrows the position). All monochrome.
  createStarterPreset('starter-gpgpu-light-point-core', 'GPGPU Light (Point Core)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuLightEnabled: true,
        gpgpuLightPosX: 0,
        gpgpuLightPosY: 0,
        gpgpuLightPosZ: 0,
        gpgpuLightIntensity: 2.5,
        gpgpuLightRadius: 100,
        gpgpuTrailEnabled: false,
      }),
  createStarterPreset('starter-gpgpu-light-cone-beam', 'GPGPU Light (Cone Beam)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.6,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuLightEnabled: true,
        gpgpuLightPosX: 0,
        gpgpuLightPosY: 120,
        gpgpuLightPosZ: 0,
        gpgpuLightIntensity: 3,
        gpgpuLightRadius: 400,
        gpgpuLightConeEnabled: true,
        gpgpuLightConeAngleDeg: 25,
        gpgpuLightDirX: 0,
        gpgpuLightDirY: -1,
        gpgpuLightDirZ: 0,
        gpgpuTrailEnabled: false,
      }),
  createStarterPreset('starter-gpgpu-light-emitter', 'GPGPU Light Emitter (Source Point)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'light',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.35,
        gpgpuLightPosX: 80,
        gpgpuLightPosY: 40,
        gpgpuLightPosZ: 0,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 4,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuTrailEnabled: false,
      }),
  // Phase V OBJ mesh: the imported knot drawn as a wireframe mesh
  // grid (2x2x2 copies) with the morph point cloud gathered onto
  // the centre copy — mesh and cloud share one data source and one
  // footprint. Monochrome.
  createStarterPreset('starter-obj-mesh-knot-grid', 'OBJ Mesh Knot Grid (Oros)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_TORUS_KNOT,
        gpgpuMorphObjSampleMode: 'surface',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.04,
        gpgpuMorphOrbitSpeed: 0.1,
        gpgpuObjMeshEnabled: true,
        gpgpuObjMeshDisplay: 'wireframe',
        gpgpuObjMeshRepeat: 8,
        gpgpuObjMeshScale: 1.0,
        gpgpuObjMeshOpacity: 0.9,
        gpgpuTrailEnabled: false,
      }),
  // Phase V terrain texture: the survey grid repeated 4x with a
  // quarter-period phase offset over the shared Mir landscape.
  createStarterPreset('starter-terrain-texture-repeat', 'Terrain Texture Repeat (Oros)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: false,
        gpgpuMorphTerrainAmplitude: 0.5,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 11,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'grid',
        gpgpuTerrainTextureRepeat: 4,
        gpgpuTerrainTextureOffsetX: 0.25,
        gpgpuTerrainTextureOffsetY: 0,
        gpgpuTerrainMeshScale: 1.2,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.2,
      }),
  // Phase V tunnel cruise: the Phase P grid tunnel in forward
  // flight — the terrain phase scrolls at 24 world units/sec, the
  // camera stays put.
  createStarterPreset('starter-terrain-tunnel-cruise', 'Terrain Tunnel Cruise (Oros)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: false,
        gpgpuMorphTerrainAmplitude: 0.38,
        gpgpuMorphTerrainFrequency: 1.9,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 21,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: true,
        gpgpuTerrainMeshTexture: 'grid',
        gpgpuTunnelSpeed: 24,
        gpgpuTerrainMeshScale: 1.6,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.25,
      }),
  // Phase W1 aux chain samples: (1) two-stage death burst — parents
  // die into children, children die into grandchildren (pale, slow,
  // weightless drift apart from the burst point). (2) three-stage
  // chain — the same cascade one level deeper, with the level-2
  // settings re-applied to the great-grandchildren. Monochrome.
  createStarterPreset('starter-gpgpu-aux-chain-burst2', 'GPGPU Aux Chain (Two-Stage Burst)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#7d868f',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.3,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.8,
        gpgpuCurlScale: 0.01,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 4,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuAuxMode: 'deathBurst',
        gpgpuAuxCount: 8192,
        gpgpuAuxIntensity: 1.6,
        gpgpuAuxLife: 0.9,
        gpgpuAuxSpeed: 30,
        gpgpuAuxSize: 1.2,
        gpgpuAuxColor: '#c9d2da',
        gpgpuAuxDepth: 2,
        gpgpuAux2Mode: 'deathBurst',
        gpgpuAux2Intensity: 2.2,
        gpgpuAux2Life: 1.1,
        gpgpuAux2Speed: 20,
        gpgpuAux2Size: 0.9,
        gpgpuAux2GravityScale: 0,
        gpgpuAux2Color: '#f2f5f8',
      }),
  createStarterPreset('starter-gpgpu-aux-chain-burst3', 'GPGPU Aux Chain (Three-Stage Cascade)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#7d868f',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.3,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.8,
        gpgpuCurlScale: 0.01,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 3,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuAuxMode: 'deathBurst',
        gpgpuAuxCount: 8192,
        gpgpuAuxIntensity: 1.8,
        gpgpuAuxLife: 0.8,
        gpgpuAuxSpeed: 30,
        gpgpuAuxSize: 1.2,
        gpgpuAuxColor: '#c9d2da',
        gpgpuAuxDepth: 3,
        gpgpuAux2Mode: 'deathBurst',
        gpgpuAux2Intensity: 2.4,
        gpgpuAux2Life: 1.0,
        gpgpuAux2Speed: 22,
        gpgpuAux2Size: 0.9,
        gpgpuAux2GravityScale: 0.2,
        gpgpuAux2Drag: 0.6,
        gpgpuAux2Color: '#f2f5f8',
      }),
  // Phase W2 replica independent simulation: three trefoil copies
  // at the same anchor (no spacing / phase / scale steps), so the
  // only difference between them is the simulation itself — each
  // copy runs its own state and its own curl field realization at
  // full divergence and visibly drifts away from the others.
  createStarterPreset('starter-gpgpu-morph-replica-independent-curl', 'GPGPU Morph Replica Independent Curl', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#c9d2da',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.1,
        gpgpuTurbulence: 0.25,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.1,
        gpgpuCurlScale: 0.012,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'trefoil',
        gpgpuMorphStrength: 2.6,
        gpgpuMorphScale: 0.62,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.3,
        gpgpuMorphReplicaCount: 3,
        gpgpuMorphReplicaSpacing: 0,
        gpgpuMorphReplicaAxis: 'x',
        gpgpuMorphReplicaRotation: 0,
        gpgpuMorphReplicaScaleStep: 1,
        gpgpuMorphReplicaPhaseStep: 0,
        gpgpuMorphReplicaIndependent: true,
        gpgpuMorphReplicaDivergence: 1,
      }),
  // Phase W2: a gentler chain — four spaced copies at intermediate
  // divergence, so the copies stay recognisably related while each
  // one breathes on its own clock.
  createStarterPreset('starter-gpgpu-morph-replica-independent-drift', 'GPGPU Morph Replica Independent Drift', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#aab4be',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.15,
        gpgpuTurbulence: 0.2,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.7,
        gpgpuCurlScale: 0.01,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'trefoil',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 0.6,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.35,
        gpgpuMorphReplicaCount: 4,
        gpgpuMorphReplicaSpacing: 0.55,
        gpgpuMorphReplicaAxis: 'x',
        gpgpuMorphReplicaRotation: 15,
        gpgpuMorphReplicaScaleStep: 0.95,
        gpgpuMorphReplicaPhaseStep: 20,
        gpgpuMorphReplicaIndependent: true,
        gpgpuMorphReplicaDivergence: 0.45,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase X: per-property Layer Maps — size reads the radial blob
  // while opacity reads the star, so the two distributions visibly
  // disagree (impossible with the Phase U single shared map); a
  // gentle blob displacement is layered on top.
  createStarterPreset('starter-gpgpu-layer-maps-per-property', 'GPGPU Layer Maps (Per-Property)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 2.2,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuGradImageSource: SAMPLE_MAP_BLOB,
        gpgpuMapSizeSource: SAMPLE_MAP_BLOB,
        gpgpuMapSizeAmount: 0.9,
        gpgpuMapOpacitySource: SAMPLE_SPRITE_STAR,
        gpgpuMapOpacityAmount: 0.85,
        gpgpuMapDisplaceSource: SAMPLE_MAP_BLOB,
        gpgpuMapDisplaceAmount: 0.3,
        gpgpuTrailEnabled: false,
      }),
  // Phase X: raster mask shape — the morph target is a geodesic
  // shell, but placement is drawn from the ring mask itself
  // (seeded acceptance sampling over the numeric luma map below),
  // so the particles form the ring silhouette instead.
  createStarterPreset('starter-gpgpu-raster-mask-ring', 'GPGPU Raster Mask (Ring Shape)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'geodesic',
        gpgpuMorphStrength: 2.8,
        gpgpuMorphScale: 0.66,
        gpgpuMorphJitter: 0.04,
        gpgpuMorphOrbitSpeed: 0.25,
        gpgpuMaskMode: 'shape',
        gpgpuMaskThreshold: 0.5,
        gpgpuMaskInvert: false,
        gpgpuMaskMap: SAMPLE_MASK_RING.map,
        gpgpuMaskMapWidth: SAMPLE_MASK_RING.width,
        gpgpuMaskMapHeight: SAMPLE_MASK_RING.height,
        gpgpuTrailEnabled: false,
      }),
  // Phase BF: raster-mask Boolean — placement is drawn from a
  // crescent mask composed at module load (ring difference disc
  // via lib/shapeBoolean.ts, the same code the UI combine button
  // runs). The operand disc travels with the preset, so the
  // composition can be re-run or re-opped from the mask UI.
  createStarterPreset('starter-gpgpu-raster-mask-boolean-crescent', 'GPGPU Raster Mask (Boolean Crescent)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'geodesic',
        gpgpuMorphStrength: 2.8,
        gpgpuMorphScale: 0.66,
        gpgpuMorphJitter: 0.04,
        gpgpuMorphOrbitSpeed: 0.25,
        gpgpuMaskMode: 'shape',
        gpgpuMaskThreshold: 0.5,
        gpgpuMaskInvert: false,
        gpgpuMaskMap: SAMPLE_MASK_CRESCENT.map,
        gpgpuMaskMapWidth: SAMPLE_MASK_CRESCENT.width,
        gpgpuMaskMapHeight: SAMPLE_MASK_CRESCENT.height,
        gpgpuMaskBoolOp: 'difference',
        gpgpuMaskBoolOperandMap: SAMPLE_MASK_DISC.map,
        gpgpuMaskBoolOperandWidth: SAMPLE_MASK_DISC.width,
        gpgpuMaskBoolOperandHeight: SAMPLE_MASK_DISC.height,
        gpgpuTrailEnabled: false,
      }),
  // Phase Y: volumetric cone from the 3D light — the beam is
  // visible in empty space (Lux), pointing down from a light
  // above the cloud. Depth intersection is NOT performed; the
  // softness key fades the edges instead (see the UI note).
  createStarterPreset('starter-gpgpu-light-volume-cone', 'GPGPU Light Volume (Cone)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuLightEnabled: true,
        gpgpuLightPosX: 0,
        gpgpuLightPosY: 120,
        gpgpuLightPosZ: 0,
        gpgpuLightIntensity: 2.0,
        gpgpuLightRadius: 400,
        gpgpuLightConeEnabled: true,
        gpgpuLightConeAngleDeg: 28,
        gpgpuLightDirX: 0,
        gpgpuLightDirY: -1,
        gpgpuLightDirZ: 0,
        gpgpuLightVolumeEnabled: true,
        gpgpuLightVolumeShape: 'cone',
        gpgpuLightVolumeIntensity: 1.1,
        gpgpuLightVolumeLength: 260,
        gpgpuLightVolumeAngle: 28,
        gpgpuLightVolumeSteps: 16,
        gpgpuLightVolumeSoftness: 0.6,
        gpgpuTrailEnabled: false,
      }),
  // Phase Y: light trail ribbon — the light sits off-centre with
  // the trail enabled; moving the light position (sliders /
  // sequence / external control) draws its trajectory as a
  // fading ribbon (Tao). A soft sphere volume marks the head.
  createStarterPreset('starter-gpgpu-light-trail-ribbon', 'GPGPU Light Trail (Ribbon)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuLightEnabled: true,
        gpgpuLightPosX: 80,
        gpgpuLightPosY: 40,
        gpgpuLightPosZ: 0,
        gpgpuLightIntensity: 2.0,
        gpgpuLightRadius: 300,
        gpgpuLightVolumeEnabled: true,
        gpgpuLightVolumeShape: 'sphere',
        gpgpuLightVolumeIntensity: 0.9,
        gpgpuLightVolumeLength: 60,
        gpgpuLightVolumeSteps: 12,
        gpgpuLightVolumeSoftness: 0.7,
        gpgpuLightTrailEnabled: true,
        gpgpuLightTrailWidth: 10,
        gpgpuLightTrailFade: 1.5,
        gpgpuTrailEnabled: false,
      }),
  // Phase Z: occlusion-map shadow — a low side light rakes across
  // the terrain mesh so its ridges cast baked occlusion onto the
  // terrain itself and onto the particle sheet above it.
  createStarterPreset('starter-gpgpu-shadow-terrain', 'GPGPU Shadow (Terrain Occlusion)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuMorphTerrainAmplitude: 0.55,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuLightEnabled: true,
        gpgpuLightPosX: -140,
        gpgpuLightPosY: 60,
        gpgpuLightPosZ: 40,
        gpgpuLightIntensity: 2.0,
        gpgpuLightRadius: 420,
        gpgpuShadowEnabled: true,
        gpgpuShadowStrength: 0.85,
        gpgpuShadowSoftness: 0.4,
        gpgpuShadowSourceTerrain: true,
        gpgpuShadowSourceObj: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase Z: fog self-shadow — volumetric smoke spheres lit from
  // the side; the far side of each sphere sinks by the density
  // integrated toward the light.
  createStarterPreset('starter-gpgpu-fog-self-shadow', 'GPGPU Fog Self-Shadow', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 4096,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.4,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuVolumetricEnabled: true,
        gpgpuVolumetricRadius: 26,
        gpgpuVolumetricDensity: 2.2,
        gpgpuVolumetricOpacity: 0.85,
        gpgpuVolumetricSteps: 12,
        gpgpuLightEnabled: true,
        gpgpuLightPosX: -120,
        gpgpuLightPosY: 30,
        gpgpuLightPosZ: 60,
        gpgpuFogSelfShadow: 1.1,
        gpgpuFogShadowSteps: 6,
        gpgpuTrailEnabled: false,
      }),
  // Phase AA1: predator/prey behaviour — the cyclic chain makes
  // each species chase the next and flee the previous, gated by a
  // 140-degree vision cone, with a max-speed cap so the chase
  // stays readable instead of heating up.
  createStarterPreset('starter-gpgpu-life-predator-chase', 'GPGPU Life Predator Chase (Behaviour)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuParticleLifeEnabled: true,
        gpgpuParticleLifePreset: 'cells',
        gpgpuParticleLifeSpecies: 4,
        gpgpuParticleLifeStrength: 0.7,
        gpgpuParticleLifeRadius: 60,
        gpgpuParticleLifeFriction: 0.9,
        gpgpuParticleLifePursue: 1.4,
        gpgpuParticleLifeEvade: 1.1,
        gpgpuParticleLifeVisionRange: 90,
        gpgpuParticleLifeVisionAngle: 140,
        gpgpuParticleLifeMaxSpeed: 42,
        gpgpuTrailEnabled: false,
      }),
  // Phase AA1: Meander swarm — every particle wanders on its own
  // phase over a gentle community matrix, so the aggregate drifts
  // like a loose flock of individuals.
  createStarterPreset('starter-gpgpu-life-meander-swarm', 'GPGPU Life Meander Swarm (Behaviour)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.04,
        gpgpuParticleLifeEnabled: true,
        gpgpuParticleLifePreset: 'community',
        gpgpuParticleLifeSpecies: 3,
        gpgpuParticleLifeStrength: 0.8,
        gpgpuParticleLifeRadius: 55,
        gpgpuParticleLifeFriction: 0.92,
        gpgpuParticleLifeMeanderAmount: 1.3,
        gpgpuParticleLifeMeanderScale: 1.6,
        gpgpuTrailEnabled: false,
      }),
  // Phase AB: spawn-burst bloom — the pool starts almost empty
  // and the release gate meters particles in over ~20 s while the
  // Life System cycles them; Birth Burst aux marks every arrival.
  createStarterPreset('starter-gpgpu-spawn-burst-bloom', 'GPGPU Spawn Burst Bloom (Lifecycle)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.9,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 9,
        gpgpuSpawnBurst: 0.06,
        gpgpuSpawnRate: 0.05,
        gpgpuAuxMode: 'birthBurst',
        gpgpuAuxCount: 4096,
        gpgpuAuxIntensity: 1.4,
        gpgpuAuxLife: 0.7,
        gpgpuAuxSpeed: 20,
        gpgpuAuxSize: 1.1,
        gpgpuTrailEnabled: false,
      }),
  // Phase AB: avoid swarm — a Particle Life community flowing
  // around the central SDF sphere: avoidance bends the swarm
  // around the obstacle before contact (bounce alone would only
  // reflect it at the surface).
  createStarterPreset('starter-gpgpu-life-avoid-swarm', 'GPGPU Life Avoid Swarm (Behaviour)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuParticleLifeEnabled: true,
        gpgpuParticleLifePreset: 'community',
        gpgpuParticleLifeSpecies: 3,
        gpgpuParticleLifeStrength: 0.8,
        gpgpuParticleLifeRadius: 55,
        gpgpuParticleLifeFriction: 0.92,
        gpgpuParticleLifeVisionRange: 70,
        gpgpuParticleLifeAvoid: 1.8,
        gpgpuSdfEnabled: true,
        gpgpuSdfShape: 'sphere',
        gpgpuSdfX: 0,
        gpgpuSdfY: 0,
        gpgpuSdfZ: 0,
        gpgpuSdfSize: 45,
        gpgpuSdfBounce: 0.6,
        gpgpuTrailEnabled: false,
      }),
  // Phase AC: age-curve velocity — particles are born fast and
  // settle as they age (Velocity over Lifetime on the curl flow).
  createStarterPreset('starter-gpgpu-agecurve-velocity-fade', 'GPGPU AgeCurve Velocity Fade (Signal & Time)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.0,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 8,
        gpgpuAgeCurveVelocityEnabled: true,
        gpgpuAgeCurveVelocityPoints: [1.8, 1.4, 0.9, 0.5, 0.25],
        gpgpuTrailEnabled: false,
      }),
  // Phase AC: slow curl evolution — the field itself barely
  // changes over time (Curl Speed 0.15), so the swarm drifts
  // through a nearly frozen landscape of currents.
  createStarterPreset('starter-gpgpu-curl-slow-evolution', 'GPGPU Curl Slow Evolution (Signal & Time)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.04,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.2,
        gpgpuCurlSpeed: 0.15,
        gpgpuTrailEnabled: false,
      }),
  // Phase AA2: Twist form — a torus knot placement twisted around
  // Y in proportion to its height, with a light fractal roughening.
  createStarterPreset('starter-gpgpu-form-twist-knot', 'GPGPU Form Twist Knot (Form Deformation)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.88,
        gpgpuSpeed: 0.9,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'torusKnot',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.12,
        gpgpuMorphTwistAmount: 2.2,
        gpgpuMorphTwistAxis: 'y',
        gpgpuMorphFractalAmount: 0.35,
        gpgpuMorphFractalFrequency: 1.8,
        gpgpuMorphFractalEvolution: 0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AA3: stamp repetition — star shapes stamped at equal
  // arc-length intervals along the star outline itself, each
  // aligned to the path tangent.
  createStarterPreset('starter-gpgpu-morph-svg-stamp-star', 'GPGPU Morph SVG Stamp (Star Stamps)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'svg',
        gpgpuMorphSvgSource: SAMPLE_SVG_STAR,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.01,
        gpgpuMorphOrbitSpeed: 0.1,
        gpgpuMorphPathMode: 'stamp',
        gpgpuMorphStampShape: 'star',
        gpgpuMorphStampSpacing: 0.1,
        gpgpuMorphStampSize: 0.16,
        gpgpuMorphStampAlign: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase AA3: OBJ radial repetition — the knot mesh repeated on a
  // circle, each copy rotated by the chain step and shrinking by
  // the scale step, with the point cloud on the centre source.
  createStarterPreset('starter-obj-mesh-radial-chain', 'OBJ Mesh Radial Chain (Oros)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_TORUS_KNOT,
        gpgpuMorphObjSampleMode: 'surface',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.04,
        gpgpuMorphOrbitSpeed: 0.1,
        gpgpuObjMeshEnabled: true,
        gpgpuObjMeshDisplay: 'wireframe',
        gpgpuObjMeshRepeat: 6,
        gpgpuObjMeshRepeatMode: 'radial',
        gpgpuObjMeshRepeatRotation: 30,
        gpgpuObjMeshRepeatScaleStep: 0.92,
        gpgpuObjMeshScale: 0.55,
        gpgpuObjMeshOpacity: 0.9,
        gpgpuTrailEnabled: false,
      }),
  // Phase AD: flipbook — the embedded 4-frame sheet (growing
  // discs) is driven by particle age, so every particle swells
  // through its frames over a 6 s life on a slow curl drift.
  createStarterPreset('starter-gpgpu-flipbook-grow', 'GPGPU Flipbook Grow (Sprite Sheet)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 4096,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 6.0,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.55,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 6,
        gpgpuSpriteImage: SAMPLE_SPRITE_SHEET_GROW,
        gpgpuSpriteSheetCols: 4,
        gpgpuSpriteSheetRows: 1,
        gpgpuSpriteFrameMode: 'age',
        gpgpuSpriteLoop: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase AD: tone print — a soft sphere cloud finished with the
  // print-style post trio: posterize to 5 levels, a fine halftone
  // screen and a whisper of ordered dither. All monochrome.
  createStarterPreset('starter-post-tone-print', 'Post Tone Print (Posterize / Halftone)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: true,
        layer2Source: 'sphere',
        layer2Count: 6000,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: false,
        postPosterizeEnabled: true,
        postPosterizeLevels: 5,
        postHalftoneEnabled: true,
        postHalftoneCellSize: 6,
        postHalftoneAngle: 45,
        postDitherEnabled: true,
        postDitherStrength: 0.6,
      }),
  // Phase AE: slope flow — particles draped over the terrain by
  // the morph target are pushed downhill by the slope force, so
  // the cloud keeps draining along the derived gradient bake.
  createStarterPreset('starter-terrain-slope-flow', 'Terrain Slope Flow (Downhill Force)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphTerrainAmplitude: 0.8,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuSlopeForceEnabled: true,
        gpgpuSlopeForceStrength: 2.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AE: derived layer map — the slope bake feeds the Size
  // Map through the internal supply (no image file), so particle
  // size follows the slope pattern (sampled by particle position
  // under the Layer Maps XY convention), tracking the terrain
  // parameters live.
  createStarterPreset('starter-terrain-derived-layermap', 'Terrain Derived Layer Map (Slope Size)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphTerrainAmplitude: 0.8,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuMapSizeSource: 'terrain-derived:slope',
        gpgpuMapSizeAmount: 1.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AF: text mask — the current text (layer-2 TextMap
  // settings) is rasterised and supplied to the raster mask
  // through the internal supply, so the cloud survives only
  // inside the letters. The draw clip / kill resolve the live
  // text texture; the numeric bake map is captured when the
  // source is picked in the UI (the terrain-derived convention).
  createStarterPreset('starter-text-raster-mask', 'Text Raster Mask (Internal Supply)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        layer2TextMapText: 'VARELSER',
        gpgpuMaskSource: 'text-raster',
        gpgpuMaskMode: 'clip',
        gpgpuMaskThreshold: 0.5,
        gpgpuMaskInvert: false,
        gpgpuTrailEnabled: false,
      }),
  // Phase AF: edge mask — the post chain's edge field (the
  // letters' contours) is supplied to the raster mask, so
  // particles remain along the outlines. The edge DISPLAY stays
  // off: supply and display are independent, and the capture
  // reads the previous frame's field.
  createStarterPreset('starter-edge-output-mask', 'Edge Output Mask (Contour Supply)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.04,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        layer2TextMapText: 'VARELSER',
        gpgpuMaskSource: 'edge-output',
        // Phase CX (CQ ruling): 'clip' self-seals — the clipped
        // particles stop feeding the edge capture and the frame
        // decays to black (lit 0.08% -> 0.00%). 'shape' samples
        // positions by the field instead, which sustains the
        // contour supply (lit ~9%, stable at 20s, real GPU).
        gpgpuMaskMode: 'shape',
        gpgpuMaskThreshold: 0.5,
        gpgpuMaskInvert: false,
        postEdgeEnabled: false,
        gpgpuTrailEnabled: false,
      }),
  // Phase AF2: sweep section — the Smooth Tube's swept ring is a
  // five-point star instead of the legacy circle, so the trail
  // reads as a ribbed star prism following the attractor.
  createStarterPreset('starter-star-section-tube', 'Star Section Tube (Sweep Profile)', {
        renderQuality: 'balanced',
        cameraControlMode: 'auto',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 8192,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.05,
        gpgpuOpacity: 0.68,
        gpgpuAttractorEnabled: true,
        gpgpuAttractorType: 'lorenz',
        gpgpuAttractorStrength: 1.08,
        gpgpuAttractorScale: 4.5,
        gpgpuAttractorSpaceMode: 'spread',
        gpgpuSmoothTubeEnabled: true,
        gpgpuSmoothTubeCount: 24,
        gpgpuSmoothTubeRadius: 2.2,
        gpgpuSmoothTubeHistory: 14,
        gpgpuSmoothTubeOpacity: 0.78,
        gpgpuSmoothTubeSectionShape: 'star',
        gpgpuSmoothTubeSectionSides: 5,
        gpgpuSmoothTubeSectionInnerRatio: 0.55,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 12,
        gpgpuTrailFade: 0.76,
      }),
  // Phase AF2: text on path — the TextMap string is laid out
  // glyph by glyph along the star outline with a per-glyph
  // delay, so the letters stagger around the shape instead of
  // tiling it evenly.
  createStarterPreset('starter-text-on-path', 'Text on Path (Glyph Stagger)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'svg',
        gpgpuMorphSvgSource: SAMPLE_SVG_STAR,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.1,
        gpgpuMorphPathMode: 'along',
        gpgpuMorphTextOnPathEnabled: true,
        gpgpuMorphTextOnPathDelay: 0.6,
        gpgpuMorphTextOnPathSize: 1.1,
        layer2TextMapText: 'VARELSER',
        gpgpuTrailEnabled: false,
      }),
  // Phase AG: Voronoi fracture — a torus knot bake split into
  // seeded Voronoi cells and pulled apart, so the shape reads
  // as broken chunks. Same seed → same division, always.
  createStarterPreset('starter-voronoi-fracture', 'Voronoi Fracture (Seeded Cells)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.1,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'torusKnot',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.1,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 14,
        gpgpuMorphFractureSeed: 7,
        gpgpuMorphFractureGap: 0.45,
        gpgpuTrailEnabled: false,
      }),
  // Phase AG: custom L-system rules — the dragon curve written
  // in the opened rule grammar instead of a fixed preset, drawn
  // by layer 2's L-system sheet.
  createStarterPreset('starter-lsys-dragon-rules', 'L-System Dragon (Custom Rules)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: true,
        layer2Type: 'l-system',
        layer2LsysPreset: 'plant',
        layer2LsysCustomRules: 'axiom = FX; X = X+YF+; Y = -FX-Y',
        layer2LsysDepth: 8,
        layer2LsysAngle: 90,
        layer2LsysLengthDecay: 0.9,
        layer2LsysWind: 0,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: false,
      }),
  // Phase AH: periodic spawn bursts — the release clock only
  // advances during the first 30% of each 4-second cycle, so the
  // pool blooms in waves instead of a steady stream.
  createStarterPreset('starter-spawn-pulse-waves', 'Spawn Pulse Waves (Periodic Bursts)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 0.9,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 9,
        gpgpuSpawnBurst: 0.05,
        gpgpuSpawnRate: 0.08,
        gpgpuSpawnPulseInterval: 4,
        gpgpuSpawnPulseDuty: 0.3,
        gpgpuTrailEnabled: false,
      }),
  // Phase AH: five-stop gradient — the nebula ramp gains a warm
  // quarter stop and a deep three-quarter stop.
  createStarterPreset('starter-gradient-five-stop', 'Gradient Five Stop (Ramp Stops)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'life',
        gpgpuGradPreset: 'custom',
        gpgpuGradStart: '#e0f2fe',
        gpgpuGradQuarter: '#facc15',
        gpgpuGradMid: '#38bdf8',
        gpgpuGradThreeQuarter: '#312e81',
        gpgpuGradEnd: '#8b5cf6',
        gpgpuTrailEnabled: false,
      }),
  // Phase BE: arbitrary stop list — a six-stop spectrum ramp that
  // the legacy 3/5-point keys cannot express. While the list is set
  // it alone defines the ramp; the legacy colours below only mirror
  // its ends for coherence.
  createStarterPreset('starter-gradient-multi-stop', 'Gradient Multi Stop (Arbitrary Ramp Stops)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.5,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'life',
        gpgpuGradPreset: 'custom',
        gpgpuGradStart: '#0f172a',
        gpgpuGradMid: '#2dd4bf',
        gpgpuGradEnd: '#8b5cf6',
        gpgpuGradStopPositions: [0, 0.2, 0.4, 0.6, 0.8, 1],
        gpgpuGradStopColors: ['#0f172a', '#2563eb', '#2dd4bf', '#facc15', '#fb923c', '#8b5cf6'],
        gpgpuTrailEnabled: false,
      }),
  // Phase AI: terrain collider — particles rain onto the height
  // field and bounce / settle on its surface (the derived
  // collider bake), instead of falling through the mesh.
  createStarterPreset('starter-terrain-collider-bounce', 'Terrain Collider Bounce (Rain Settles)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.6,
        gpgpuGravity: 0.55,
        gpgpuTurbulence: 0.05,
        gpgpuMorphTerrainAmplitude: 0.8,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuTerrainColliderEnabled: true,
        gpgpuTerrainColliderBounce: 0.6,
        gpgpuTerrainColliderFriction: 0.2,
        gpgpuTrailEnabled: false,
      }),
  // Phase BY: the sample sphere OBJ baked into a signed distance
  // grid — rain falls onto the invisible mesh collider and
  // settles on its surface; the wireframe ObjMesh display at the
  // default position / scale shows the collider's shape (the
  // collider follows the morph placement, not the display
  // offset). Morph attraction stays off so the rain is free.
  createStarterPreset('starter-mesh-sdf-collider-sphere', 'Mesh SDF Collider Sphere (Rain Settles)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.6,
        gpgpuGravity: 0.55,
        gpgpuTurbulence: 0.05,
        gpgpuMorphObjSource: SAMPLE_OBJ_SPHERE,
        gpgpuObjMeshEnabled: true,
        gpgpuObjMeshDisplay: 'wireframe',
        gpgpuObjMeshScale: 1.0,
        gpgpuObjMeshOpacity: 0.9,
        gpgpuMeshSdfEnabled: true,
        gpgpuMeshSdfResolution: 64,
        gpgpuMeshSdfBounce: 0.35,
        gpgpuMeshSdfFriction: 0.45,
        gpgpuTrailEnabled: false,
      }),
  // Phase BZ: the bundled sample point cache (512 points on
  // nested orbits, 48 frames at 24 fps) plays back on the shared
  // sequence clock and drives the attribute cloud; the morph
  // 'data' target pulls the particles onto the moving points, so
  // pressing Play on the sequence sets the whole cloud in motion.
  createStarterPreset('starter-point-cache-orbit', 'Point Cache Orbit (Bundled Sample)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'data',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        pointCacheEnabled: true,
        pointCacheLoop: true,
        pointCacheBundledSample: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase CL: the bundled sample's colour attributes drive the
  // point colour directly — each blob point takes its own colour
  // (its offset direction as RGB, held RAW per frame), the ring
  // its constant steel grey; the scalar `heat` column rides in
  // slot 3 for the other drives. The colour drive occupies
  // three of the four attribute slots by design.
  createStarterPreset('starter-point-cache-color', 'Point Cache Color (Attribute Colour)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#ffffff',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'data',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuAttrNames: ['colorR', 'colorG', 'colorB', 'heat'],
        gpgpuAttrSources: ['data', 'data', 'data', 'data'],
        gpgpuAttrColorEnabled: true,
        pointCacheEnabled: true,
        pointCacheLoop: true,
        pointCacheBundledSample: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase AI: ridge scatter — the ridge recipe's particles are
  // scattered by the height-band / slope grammar, so the cloud
  // gathers on the mid-altitude slopes, aligned to the surface,
  // with the height driver colouring the bands.
  createStarterPreset('starter-ridge-scatter-terrain', 'Ridge Scatter Terrain (Band Habitat)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphTerrainAmplitude: 0.8,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuMorphTerrainKind: 'ridge',
        gpgpuMorphScatterEnabled: true,
        gpgpuMorphScatterDensity: 0.85,
        gpgpuMorphScatterHeightMin: 0.35,
        gpgpuMorphScatterHeightMax: 0.8,
        gpgpuMorphScatterSlopeMax: 0.7,
        gpgpuMorphScatterAlignNormal: 1.0,
        gpgpuMorphScatterSpecies: 3,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'height',
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuTrailEnabled: false,
      }),
  // Phase AJ: emission curve — the free curve holds rebirth shut
  // for the middle of each 6 s cycle, so the sphere breathes in
  // pulses instead of recycling uniformly.
  createStarterPreset('starter-emission-curve-pulse', 'Emission Curve Pulse (Rebirth Gate)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 3,
        gpgpuFreeCurvePoints: [0, 1, 0.35, 1, 0.45, 0, 0.75, 0, 0.85, 1, 1, 1],
        gpgpuEmissionCurveEnabled: true,
        gpgpuEmissionCurvePeriod: 6,
        gpgpuTrailEnabled: false,
      }),
  // Phase AJ: emission curve — a slow swell: rebirth rises and
  // falls over a 10 s cycle, so the cloud's renewal visibly ebbs.
  createStarterPreset('starter-emission-curve-swell', 'Emission Curve Swell (Slow Renewal)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 4,
        gpgpuFreeCurvePoints: [0, 0, 0.5, 1, 1, 0],
        gpgpuEmissionCurveEnabled: true,
        gpgpuEmissionCurvePeriod: 10,
        gpgpuTrailEnabled: false,
      }),
  // Phase AK: attributes — the species attribute (Life species
  // bands) drives point size, so each band reads at its own scale.
  createStarterPreset('starter-attr-species-size', 'Attribute Species Size (Bands by Species)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuParticleLifeEnabled: true,
        gpgpuParticleLifeSpecies: 5,
        gpgpuAttrSizeSlot: 1,
        gpgpuAttrSizeAmount: 1,
        gpgpuTrailEnabled: false,
      }),
  // Phase AK: attribute group — only the outer shell (radius
  // attribute at or above 0.6) feels gravity, so the core floats
  // while the rim slowly falls.
  createStarterPreset('starter-attr-radius-group-gravity', 'Attribute Group Gravity (Outer Shell Falls)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.05,
        gpgpuGroupEnabled: true,
        gpgpuGroupSlot: 2,
        gpgpuGroupMode: 'above',
        gpgpuGroupLow: 0.6,
        gpgpuGroupTarget: 'gravity',
        gpgpuTrailEnabled: false,
      }),
  // Phase BI: bake-time attribute arithmetic — slot a becomes
  // the product of the hash and radius attributes and drives
  // point size; slot b becomes the mean of species and radius
  // and drives brightness. The arithmetic runs once at bake
  // time; the drives read the computed values.
  createStarterPreset('starter-attr-expr-product-size', 'Attribute Product Size (Hash × Radius)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuAttrExprs: ['a * c', '(b + c) / 2', '', ''],
        gpgpuAttrSizeSlot: 0,
        gpgpuAttrSizeAmount: 1,
        gpgpuAttrBrightSlot: 1,
        gpgpuAttrBrightAmount: 1,
        gpgpuTrailEnabled: false,
      }),
  // Phase BI: bake-time attribute arithmetic feeding the group
  // gate — slot c becomes radius squared (x is the slot's own
  // source value), so the "above 0.36" gate selects roughly the
  // outer 40% shell and only that shell feels gravity.
  createStarterPreset('starter-attr-expr-group-gravity', 'Attribute Computed Group Gravity (Radius² Gate)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.05,
        gpgpuAttrExprs: ['', '', 'x * x', ''],
        gpgpuGroupEnabled: true,
        gpgpuGroupSlot: 2,
        gpgpuGroupMode: 'above',
        gpgpuGroupLow: 0.36,
        gpgpuGroupTarget: 'gravity',
        gpgpuTrailEnabled: false,
      }),
  // Phase BO: dynamic attribute re-evaluation (stage 2) —
  // slot a is re-evaluated every frame as a travelling sine of
  // the sim clock and its own bake value, so point size pulses
  // across the sphere in waves instead of staying baked.
  createStarterPreset('starter-attr-dyn-pulse', 'Attribute Dynamic Pulse (Time-Driven Size)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuAttrExprs: ['0.5 + 0.5 * sin(t * 2 + a * 6.2832)', '', '', ''],
        gpgpuAttrDynEnabled: true,
        gpgpuAttrSizeSlot: 0,
        gpgpuAttrSizeAmount: 1,
        gpgpuTrailEnabled: false,
      }),
  // Phase BO: dynamic attribute re-evaluation (stage 2) —
  // slot b wraps its species value forward with the sim clock
  // (fract keeps it in 0..1), so the brightness pattern flows
  // continuously instead of staying baked.
  createStarterPreset('starter-attr-dyn-flow', 'Attribute Dynamic Flow (Time-Driven Brightness)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuAttrExprs: ['', 'fract(b + t * 0.1)', '', ''],
        gpgpuAttrDynEnabled: true,
        gpgpuAttrBrightSlot: 1,
        gpgpuAttrBrightAmount: 1,
        gpgpuTrailEnabled: false,
      }),
  // Phase BV: attribute feedback — slot heat (radius source)
  // is a leaky integral p * 0.9 + drive * 0.1 toward slot drive
  // (species source), so particles are gradually "stained" by
  // their species value the longer the sim runs; slot glow just
  // reads heat by name in the same frame and drives the point
  // size, so the staining becomes visible as growth. At bake
  // time the p expression cannot compile (p is feedback-only),
  // so the bake keeps the plain radius source, as designed.
  createStarterPreset('starter-attr-feedback-accumulate', 'Attribute Feedback Accumulate (Dwell-Stained Size)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuAttrNames: ['heat', 'drive', 'glow', 'd'],
        gpgpuAttrSources: ['radius', 'species', 'hash', 'index'],
        gpgpuAttrExprs: ['p * 0.9 + drive * 0.1', '', 'heat', ''],
        gpgpuAttrFeedbackEnabled: true,
        gpgpuAttrSizeSlot: 2,
        gpgpuAttrSizeAmount: 1,
        gpgpuTrailEnabled: false,
      }),
  // Phase AL: escape-time fractal — a Julia field (c = -0.8 +
  // 0.156i) rendered by the post stage, mixed over a sparse,
  // slowly drifting particle sphere.
  createStarterPreset('starter-fractal-julia-field', 'Fractal Julia Field (Escape-Time Post)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.2,
        gpgpuOpacity: 0.7,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        postFractalEnabled: true,
        postFractalKind: 'julia',
        postFractalCenterX: 0,
        postFractalCenterY: 0,
        postFractalZoom: 1,
        postFractalIterations: 96,
        postFractalJuliaX: -0.8,
        postFractalJuliaY: 0.156,
        postFractalMix: 0.85,
        gpgpuTrailEnabled: false,
      }),
  // Phase AL: wind volume — a placed jet: only the particles
  // inside the offset sphere are blown sideways, the rest of the
  // cloud hangs still (global wind force itself stays off).
  createStarterPreset('starter-wind-volume-jet', 'Wind Volume Jet (Placed Wind)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.04,
        gpgpuWindStrength: 1.4,
        gpgpuWindX: 1,
        gpgpuWindY: 0.15,
        gpgpuWindZ: 0,
        gpgpuWindGust: 0.4,
        gpgpuWindVolumeEnabled: true,
        gpgpuWindVolumeX: 40,
        gpgpuWindVolumeY: 0,
        gpgpuWindVolumeZ: 0,
        gpgpuWindVolumeRadius: 85,
        gpgpuWindVolumeStrength: 2,
        gpgpuTrailEnabled: false,
      }),
  // Phase AM: contour target — the layer-2 TextMap raster's
  // outline, traced by marching squares and vectorised into
  // polylines the particles line up on (the text reads as its
  // outline, not a filled raster cloud).
  createStarterPreset('starter-contour-text-outline', 'Contour Text Outline (Vectorised Raster)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: true,
        layer3Enabled: false,
        ambientEnabled: false,
        layer2TextMapText: 'VARELSER',
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.4,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.02,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'contour',
        gpgpuMorphContourSource: 'text',
        gpgpuMorphContourThreshold: 0.3,
        gpgpuTrailEnabled: false,
      }),
  // Phase AM: cellular automaton — a Life field seeded from a
  // morph text cloud's luminance, evolving one generation per
  // frame over the frame (mix 0.9 keeps a trace of the seed
  // cloud under the automaton state).
  createStarterPreset('starter-cellular-life-field', 'Cellular Life Field (Seeded Automaton)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.8,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        postCellularEnabled: true,
        postCellularRule: 'life',
        postCellularCellSize: 6,
        postCellularSeedThreshold: 0.35,
        postCellularMix: 0.9,
        gpgpuTrailEnabled: false,
      }),
  // Phase AO: multi-touch interference — every simultaneous
  // pointer (up to 4) pulls the cloud at once. On a touch screen
  // each finger gathers its own swirl of particles; with a single
  // mouse it behaves like the classic attract brush.
  createStarterPreset('starter-multitouch-attract', 'Multi-Touch Attract (Simultaneous Pointers)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.05,
        gpgpuMouseEnabled: true,
        gpgpuMouseMode: 'attract',
        gpgpuMouseStrength: 2.5,
        gpgpuMouseRadius: 170,
        gpgpuMouseMultiTouch: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase AO: OBJ geometry mode — the imported torus knot OBJ is
  // not the morph target here but the shape of every particle
  // (840 triangles, inside the 4,096 budget).
  createStarterPreset('starter-obj-geom-knot-swarm', 'OBJ Geometry Knot Swarm (Imported Shape)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.6,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.06,
        gpgpuGeomMode: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_TORUS_KNOT,
        gpgpuGeomSpinSpeed: 0.4,
        gpgpuTrailEnabled: false,
      }),
  // Phase AP: hydraulic erosion — the droplet sim carves drainage
  // channels into the range at bake time; the height driver shades
  // the carved valleys dark against the surviving ridges.
  createStarterPreset('starter-terrain-eroded-canyon', 'Eroded Canyon Terrain (Hydraulic Erosion)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.1,
        gpgpuMorphTerrainAmplitude: 0.7,
        gpgpuMorphTerrainFrequency: 1.8,
        gpgpuMorphTerrainOctaves: 5,
        gpgpuMorphTerrainSeed: 3,
        gpgpuMorphTerrainErosionWater: 0.85,
        gpgpuMorphTerrainErosionDroplets: 1.5,
        gpgpuMorphTerrainErosionDeposit: 0.25,
        gpgpuMorphTerrainErosionThermal: 0.3,
        gpgpuMorphTerrainErosionTalus: 0.5,
        gpgpuMorphTerrainErosionThermalPasses: 24,
        gpgpuMorphTerrainErosionSeed: 5,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'height',
        gpgpuGradPreset: 'custom',
        gpgpuGradStart: '#14161c',
        gpgpuGradMid: '#6e7885',
        gpgpuGradEnd: '#f4f7fa',
        gpgpuGradSpatialScale: 0.011,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase AP: thermal erosion — talus relaxation settles the
  // ridge recipe's slopes on the polygon mesh (the mesh, the
  // points and the collider all read the same relaxed field).
  createStarterPreset('starter-terrain-talused-ridge', 'Talused Ridge Mesh (Thermal Erosion)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'terrain',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.03,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphTerrainAmplitude: 0.6,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuMorphTerrainKind: 'ridge',
        gpgpuMorphTerrainErosionWater: 0.35,
        gpgpuMorphTerrainErosionDroplets: 1,
        gpgpuMorphTerrainErosionDeposit: 0.3,
        gpgpuMorphTerrainErosionThermal: 0.9,
        gpgpuMorphTerrainErosionTalus: 0.35,
        gpgpuMorphTerrainErosionThermalPasses: 48,
        gpgpuMorphTerrainErosionSeed: 2,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase AQ: the grain pile — particles rain onto the floor and
  // the DEM contact / friction solver (not a static arrangement)
  // is what lets them stack into a mound and come to rest. The
  // mound's slope is the friction coefficient's emergent angle
  // of repose.
  createStarterPreset('starter-grains-pile', 'Grain Pile (DEM Contact Solver)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        // 'sphere' emit at the default bounce radius spawns
        // the pool at ~grain spacing (32k grains in r=150), so
        // the rain lands as a layer that stacks and settles —
        // the configuration the AQ gate measured live. A tight
        // 'light' ball at this count would spawn grains ~0.4
        // units apart against a diameter of 8 and burst.
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.02,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110.0,
        gpgpuFloorBounce: 0.15,
        gpgpuGrainsEnabled: true,
        gpgpuGrainsSize: 8.0,
        gpgpuGrainsStiffness: 2.0,
        gpgpuGrainsFriction: 0.85,
        gpgpuGrainsCohesion: 0,
        gpgpuGrainsRestitution: 0,
        gpgpuGrainsRestDamping: 0.7,
        gpgpuTrailEnabled: false,
      }),
  // Phase AQ: cohesive grains — with cohesion on, the falling
  // grains pull together in contact range and land as clumps
  // instead of a loose rain; the clumps hold edges a dry pile
  // would slump away.
  createStarterPreset('starter-grains-cohesive-clumps', 'Cohesive Grain Clumps (Wet Sand)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#cfd6dd',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.05,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110.0,
        gpgpuFloorBounce: 0.1,
        gpgpuGrainsEnabled: true,
        gpgpuGrainsSize: 8.0,
        gpgpuGrainsStiffness: 2.0,
        gpgpuGrainsFriction: 0.5,
        gpgpuGrainsCohesion: 2.5,
        gpgpuGrainsRestitution: 0,
        gpgpuGrainsRestDamping: 0.6,
        gpgpuTrailEnabled: false,
      }),
  // Phase AR: the Vellum silk cloth — the pool re-bakes as a
  // sheet grid, pinned along the top edge, hanging under gravity
  // and fluttering in the wind. The constraint projection is the
  // only thing holding it together; there is no morph or respawn
  // underneath (both are resolved off while the solver is on).
  createStarterPreset('starter-vellum-silk-cloth', 'Hypha Silk Cloth (Constraint Solver)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 65536,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dde3e8',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.02,
        gpgpuWindEnabled: true,
        gpgpuWindStrength: 0.7,
        gpgpuWindGust: 0.6,
        gpgpuVellumEnabled: true,
        gpgpuVellumMode: 'sheet',
        gpgpuVellumStiffness: 0.85,
        gpgpuVellumBend: 0.25,
        gpgpuVellumSubsteps: 3,
        gpgpuVellumPin: 'top',
        gpgpuVellumPressure: 0,
        gpgpuVellumTear: 0,
        gpgpuVellumDamping: 0.05,
        gpgpuTrailEnabled: false,
      }),
  // Phase AR: the Vellum balloon — a shell grid with no pins;
  // the normal-direction pressure force inflates it against the
  // distance constraints while a whisper of gravity keeps it
  // drifting instead of hanging mid-air.
  createStarterPreset('starter-vellum-balloon', 'Hypha Balloon (Pressure Shell)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 65536,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d3dbe2',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.04,
        gpgpuTurbulence: 0.02,
        gpgpuVellumEnabled: true,
        gpgpuVellumMode: 'shell',
        gpgpuVellumStiffness: 0.9,
        gpgpuVellumBend: 0.4,
        gpgpuVellumSubsteps: 3,
        gpgpuVellumPin: 'none',
        gpgpuVellumPressure: 1.6,
        gpgpuVellumTear: 0,
        gpgpuVellumDamping: 0.05,
        gpgpuTrailEnabled: false,
      }),
  // Phase AS: the Pyro smoke column — gravity stays positive
  // and downward; the column rises because each particle is born
  // at the emission temperature and its buoyancy (a separate
  // term in gravity units) out-lifts gravity while it is hot,
  // then fades as the temperature cools with age. The blackbody
  // gradient is age-driven, so it stays in sync with the
  // temperature by construction. This replaces the legacy
  // Kinetix starter's negative-gravity stand-in.
  createStarterPreset('starter-pyro-smoke-column', 'Phlox Smoke Column (Buoyancy Solver)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 2.6,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.9,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.05,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 6.0,
        gpgpuAgeFadeIn: 0.08,
        gpgpuAgeFadeOut: 0.25,
        gpgpuAgeSizeEnabled: true,
        gpgpuAgeSizeCurve: 'linear',
        gpgpuAgeSizeStart: 0.4,
        gpgpuAgeSizeEnd: 1.8,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'blackbody',
        gpgpuGradStart: '#fff7ed',
        gpgpuGradMid: '#fb923c',
        gpgpuGradEnd: '#1e293b',
        gpgpuGradPreset: 'custom',
        gpgpuPointShape: 'cloud',
        gpgpuPyroEnabled: true,
        gpgpuPyroTemperature: 1.2,
        gpgpuPyroBuoyancy: 1.6,
        gpgpuPyroCooling: 1.2,
        gpgpuPyroDisturbance: 0.8,
        gpgpuPyroDisturbanceHeat: 1.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AS: the stirred plume — a hotter, faster-cooling
  // burst whose disturbance terms (Pyro's own stirring plus the
  // temperature link into the curl block) churn the smoke while
  // it is hot; as it cools the churn dies down with the rise.
  createStarterPreset('starter-pyro-stirred-plume', 'Phlox Stirred Plume (Disturbance)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dde3e8',
        gpgpuSize: 2.2,
        gpgpuOpacity: 0.6,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.08,
        gpgpuCurlEnabled: true,
        gpgpuCurlStrength: 1.2,
        gpgpuCurlScale: 0.012,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 5.0,
        gpgpuAgeFadeIn: 0.06,
        gpgpuAgeFadeOut: 0.3,
        gpgpuAgeSizeEnabled: true,
        gpgpuAgeSizeCurve: 'linear',
        gpgpuAgeSizeStart: 0.3,
        gpgpuAgeSizeEnd: 1.6,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'blackbody',
        gpgpuGradStart: '#fff7ed',
        gpgpuGradMid: '#fb923c',
        gpgpuGradEnd: '#1e293b',
        gpgpuGradPreset: 'custom',
        gpgpuPointShape: 'cloud',
        gpgpuPyroEnabled: true,
        gpgpuPyroTemperature: 1.5,
        gpgpuPyroBuoyancy: 2.2,
        gpgpuPyroCooling: 0.7,
        gpgpuPyroDisturbance: 2.5,
        gpgpuPyroDisturbanceHeat: 2.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase CB: the 3D Pyro grid made visible — the grid solver
  // steps its density / temperature field, the volume-fog layer
  // renders that field as smoke, the particles are two-way
  // coupled to the rising plume (PIC/FLIP blend), vorticity
  // confinement keeps the curl alive, and combustion burns the
  // fuel channel at the source for extra heat.
  createStarterPreset('starter-pyro-grid-plume', 'Phlox Grid Plume (Grid Solver + Fog Feed)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: true,
        layer2Type: 'volume_fog',
        layer2Source: 'sphere',
        layer2Count: 7000,
        layer2FogOpacity: 0.3,
        layer2FogDensity: 0.4,
        layer2FogDepth: 0.8,
        layer2FogScale: 1.1,
        layer2FogSlices: 22,
        layer2PyroDensityAmount: 0.5,
        layer2PyroTempAmount: 0.6,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuColor: '#e8e2d6',
        gpgpuSize: 2.0,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.25,
        gpgpuTurbulence: 0.05,
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 5.0,
        gpgpuPyroEnabled: true,
        gpgpuPyroTemperature: 1.3,
        gpgpuPyroBuoyancy: 1.8,
        gpgpuPyroCooling: 0.8,
        gpgpuPyroDisturbance: 1.2,
        gpgpuPyroDisturbanceHeat: 1.0,
        gpgpuPyroGridEnabled: true,
        gpgpuPyroGridResolution: 0,
        gpgpuPyroGridJacobiIterations: 16,
        gpgpuPyroGridBlend: 0.85,
        gpgpuPyroGridTransfer: 0.9,
        gpgpuPyroVorticityEpsilon: 0.8,
        gpgpuPyroFuelRate: 0.8,
        gpgpuTrailEnabled: false,
      }),
  // Phase AT: a planar pool on the FLIP grid — a flat disc of
  // particles two-way coupled to the 64x64 field; the pressure
  // projection keeps the sheet's occupied area from collapsing
  // as the vortex stirs it (2D planar FLIP: the grid solves the
  // xz flow only, there is no surface and no y pressure).
  createStarterPreset('starter-flip-planar-pool', 'FLIP Planar Pool (2D Pressure Solver)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'disc',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 2.0,
        gpgpuOpacity: 0.6,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.15,
        gpgpuTurbulence: 0.03,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.02,
        gpgpuFluidDecay: 0.004,
        gpgpuFluidStrength: 1.4,
        gpgpuFluidInfluence: 1.0,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipBlend: 0.95,
        gpgpuFlipPressureIterations: 24,
        gpgpuFlipTransfer: 1.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AT: the ferry — particles released almost still over
  // a strong autonomous vortex field; the grid's motion is
  // transferred back into the particles (G2P), so the field
  // visibly carries the pool around while the projection keeps
  // the stream from compressing into the vortex core.
  createStarterPreset('starter-flip-vortex-ferry', 'FLIP Vortex Ferry (Grid Transports Particles)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'disc',
        gpgpuColor: '#e3e9ec',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.25,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.02,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.015,
        gpgpuFluidDecay: 0.002,
        gpgpuFluidStrength: 2.2,
        gpgpuFluidInfluence: 1.2,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipBlend: 0.6,
        gpgpuFlipPressureIterations: 16,
        gpgpuFlipTransfer: 0.9,
        gpgpuTrailEnabled: false,
      }),
  // Phase BC: whitewater — the ferry's vortex wears a foam
  // collar. The foam pool spawns where the projected field's
  // vorticity passes the (low) threshold: the vortex core and
  // its shear ring light up with short-lived white points that
  // the flow carries around. One-way only — the water does not
  // feel the foam.
  createStarterPreset('starter-whitewater-vortex-foam', 'Whitewater Vortex Foam (Foam Collars the FLIP Vortex)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'disc',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.25,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.02,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.015,
        gpgpuFluidDecay: 0.002,
        gpgpuFluidStrength: 2.2,
        gpgpuFluidInfluence: 1.2,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipBlend: 0.6,
        gpgpuFlipPressureIterations: 16,
        gpgpuFlipTransfer: 0.9,
        gpgpuWhitewaterEnabled: true,
        gpgpuWhitewaterAmount: 1.4,
        gpgpuWhitewaterThreshold: 0.15,
        gpgpuWhitewaterLife: 0.8,
        gpgpuWhitewaterSize: 1.8,
        gpgpuTrailEnabled: false,
      }),
  // Phase BC: whitewater on the planar pool — a churning disc
  // where the foam follows the turbulence: convergence zones
  // where the projected flow piles up shed foam alongside the
  // vortical patches, at the default life and a finer grain.
  createStarterPreset('starter-whitewater-pool-churn', 'Whitewater Pool Churn (Foam on the FLIP Pool)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'disc',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 2.0,
        gpgpuOpacity: 0.6,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.15,
        gpgpuTurbulence: 0.06,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.02,
        gpgpuFluidDecay: 0.004,
        gpgpuFluidStrength: 1.4,
        gpgpuFluidInfluence: 1.0,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipBlend: 0.95,
        gpgpuFlipPressureIterations: 24,
        gpgpuFlipTransfer: 1.0,
        gpgpuWhitewaterEnabled: true,
        gpgpuWhitewaterAmount: 1.0,
        gpgpuWhitewaterThreshold: 0.2,
        gpgpuWhitewaterLife: 0.6,
        gpgpuWhitewaterSize: 1.4,
        gpgpuTrailEnabled: false,
      }),
  // #489: whitewater groups — the three-group separation
  // (U4-5: Foam / Bubble / Spray, each in its own pool) on the
  // 3D FLIP path. The groups only exist in 3D mode on the
  // WebGL path; the #465 splash / mist separation stays off,
  // so the two systems are never folded into each other.
  // Foam alone: the sphere of liquid falls, breaks on the
  // floor and crowns itself with foam at a low threshold and
  // a long life, while the bubble and spray pools stay off.
  createStarterPreset('starter-whitewater-groups-foam', 'Whitewater Groups Foam (Foam Crowns the 3D FLIP Pool)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.4,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.04,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.015,
        gpgpuFluidDecay: 0.002,
        gpgpuFluidStrength: 2.2,
        gpgpuFluidInfluence: 1.2,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipMode: '3d',
        gpgpuFlipBlend: 0.6,
        gpgpuFlipPressureIterations: 16,
        gpgpuFlipTransfer: 0.9,
        gpgpuWhitewaterEnabled: true,
        gpgpuWhitewaterAmount: 1.6,
        gpgpuWhitewaterThreshold: 0.15,
        gpgpuWhitewaterLife: 0.9,
        gpgpuWhitewaterSize: 1.8,
        gpgpuWhitewaterGroupsEnabled: true,
        gpgpuWhitewaterBubbleEnabled: false,
        gpgpuWhitewaterSprayEnabled: false,
        gpgpuTrailEnabled: false,
      }),
  // #489: whitewater groups — bubble takes the lead. A
  // harder plunge entrains air on the surface band's deep
  // side; the bubble pool is generous and long-lived, so the
  // sphere visibly fizzes as the bubbles buoy back up and
  // die at the surface. Foam stays moderate, spray is off.
  createStarterPreset('starter-whitewater-groups-bubble', 'Whitewater Groups Bubble (Bubbles Rise Through the 3D FLIP Pool)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.3,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.03,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.02,
        gpgpuFluidDecay: 0.004,
        gpgpuFluidStrength: 1.4,
        gpgpuFluidInfluence: 1.0,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipMode: '3d',
        gpgpuFlipBlend: 0.95,
        gpgpuFlipPressureIterations: 24,
        gpgpuFlipTransfer: 1.0,
        gpgpuWhitewaterEnabled: true,
        gpgpuWhitewaterAmount: 0.7,
        gpgpuWhitewaterThreshold: 0.3,
        gpgpuWhitewaterLife: 0.7,
        gpgpuWhitewaterSize: 1.6,
        gpgpuWhitewaterGroupsEnabled: true,
        gpgpuWhitewaterBubbleEnabled: true,
        gpgpuWhitewaterBubbleAmount: 1.6,
        gpgpuWhitewaterBubbleThreshold: 0.5,
        gpgpuWhitewaterBubbleLife: 2.2,
        gpgpuWhitewaterBubbleSize: 0.9,
        gpgpuWhitewaterSprayEnabled: false,
        gpgpuTrailEnabled: false,
      }),
  // #489: whitewater groups — spray takes the lead. The
  // impact throws the band's air-side fraction clear of the
  // surface at a lowered threshold; the spray pool flies
  // ballistically with air drag while foam stays moderate
  // and the bubble pool is off.
  createStarterPreset('starter-whitewater-groups-spray', 'Whitewater Groups Spray (Spray Bursts off the 3D FLIP Pool)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.8,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.06,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.02,
        gpgpuFluidDecay: 0.004,
        gpgpuFluidStrength: 1.4,
        gpgpuFluidInfluence: 1.0,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipMode: '3d',
        gpgpuFlipBlend: 0.95,
        gpgpuFlipPressureIterations: 24,
        gpgpuFlipTransfer: 1.0,
        gpgpuWhitewaterEnabled: true,
        gpgpuWhitewaterAmount: 0.7,
        gpgpuWhitewaterThreshold: 0.3,
        gpgpuWhitewaterLife: 0.7,
        gpgpuWhitewaterSize: 1.6,
        gpgpuWhitewaterGroupsEnabled: true,
        gpgpuWhitewaterBubbleEnabled: false,
        gpgpuWhitewaterSprayEnabled: true,
        gpgpuWhitewaterSprayAmount: 1.6,
        gpgpuWhitewaterSprayThreshold: 1.0,
        gpgpuWhitewaterSprayLife: 1.1,
        gpgpuWhitewaterSpraySize: 1.1,
        gpgpuTrailEnabled: false,
      }),
  // #489: whitewater groups — the full trio at the U4-5
  // adopted defaults: foam crowns the churn, bubbles rise
  // back through the sphere and spray leaves the surface,
  // each in its own pool, all three readable at once.
  createStarterPreset('starter-whitewater-groups-trio', 'Whitewater Groups Trio (Foam, Bubble and Spray Together in 3D)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dbe7ee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.55,
        gpgpuSpeed: 0.6,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.05,
        gpgpuFluidEnabled: true,
        gpgpuFluidDiffuse: 0.02,
        gpgpuFluidDecay: 0.004,
        gpgpuFluidStrength: 1.4,
        gpgpuFluidInfluence: 1.0,
        gpgpuFluidScale: 1.5,
        gpgpuFluidExtForce: true,
        gpgpuFlipEnabled: true,
        gpgpuFlipMode: '3d',
        gpgpuFlipBlend: 0.75,
        gpgpuFlipPressureIterations: 20,
        gpgpuFlipTransfer: 1.0,
        gpgpuWhitewaterEnabled: true,
        gpgpuWhitewaterAmount: 1.2,
        gpgpuWhitewaterThreshold: 0.2,
        gpgpuWhitewaterLife: 0.8,
        gpgpuWhitewaterSize: 1.6,
        gpgpuWhitewaterGroupsEnabled: true,
        gpgpuWhitewaterBubbleEnabled: true,
        gpgpuWhitewaterBubbleAmount: 1.2,
        gpgpuWhitewaterBubbleThreshold: 0.9,
        gpgpuWhitewaterBubbleLife: 1.6,
        gpgpuWhitewaterBubbleSize: 0.9,
        gpgpuWhitewaterSprayEnabled: true,
        gpgpuWhitewaterSprayAmount: 1.2,
        gpgpuWhitewaterSprayThreshold: 1.6,
        gpgpuWhitewaterSprayLife: 0.9,
        gpgpuWhitewaterSpraySize: 1.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AU: rigid bodies — a fractured shell whose cells are
  // persistent rigid bodies (CPU solver, sphere-approximated
  // contacts). Strong glue holds the ball together through the
  // fall; it lands on the floor as one tumbling assembly and
  // settles to sleep.
  createStarterPreset('starter-rbd-glued-drop', 'Stereos Glued Drop (Rigid Bodies Land Intact)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.25,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'shell',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 12,
        gpgpuMorphFractureSeed: 3,
        gpgpuMorphFractureGap: 0.3,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.25,
        gpgpuRigidFriction: 0.6,
        gpgpuRigidGlueEnabled: true,
        gpgpuRigidGlueStrength: 160,
        gpgpuRigidStartSleeping: false,
        gpgpuTrailEnabled: false,
      }),
  // Phase AU: the same solver with weak glue — the knot falls,
  // the landing impact breaks the bonds, and the chunks pile up
  // as debris that collides, rolls and sleeps. Activation by
  // impact: still-sleeping chunks wake when debris hits them.
  createStarterPreset('starter-rbd-shatter-pile', 'Stereos Shatter Pile (Glue Breaks on Impact)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d8dee2',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'torusKnot',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 16,
        gpgpuMorphFractureSeed: 5,
        gpgpuMorphFractureGap: 0.35,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.15,
        gpgpuRigidFriction: 0.7,
        gpgpuRigidGlueEnabled: true,
        gpgpuRigidGlueStrength: 12,
        gpgpuRigidStartSleeping: false,
        gpgpuTrailEnabled: false,
      }),
  // Phase AU2 (#490): convex hull colliders (U3-2) — the same
  // rigid solver with the Convex key enumerated to 'hull', so
  // each fracture cell collides as the convex hull of its own
  // points instead of the fitted box or the sphere. The glued
  // knot's two cells are built as hulls and held by strong glue,
  // so the assembly falls and lands as a single hull-bodied
  // mass: it comes to rest on a flat hull face instead of
  // rolling on the sphere approximation.
  createStarterPreset('starter-rbd-hull-monolith', 'Stereos Hull Monolith (Single Convex Hull Assembly)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.25,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'torusKnot',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 2,
        gpgpuMorphFractureSeed: 3,
        gpgpuMorphFractureGap: 0.3,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidConvexEnabled: 'hull',
        gpgpuRigidRestitution: 0.25,
        gpgpuRigidFriction: 0.6,
        gpgpuRigidGlueEnabled: true,
        gpgpuRigidGlueStrength: 160,
        gpgpuRigidStartSleeping: false,
        gpgpuTrailEnabled: false,
      }),
  // Phase AU2 (#490): the shatter pile with hull chunks — weak
  // glue holds the knot together until the landing impact breaks
  // the bonds; the debris are convex hulls, so the pile stacks
  // face on face and edges catch, instead of every chunk
  // rolling like a ball on the sphere path.
  createStarterPreset('starter-rbd-hull-shatter-pile', 'Stereos Hull Shatter Pile (Convex Hull Chunks Pile Up)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d8dee2',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'torusKnot',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 16,
        gpgpuMorphFractureSeed: 5,
        gpgpuMorphFractureGap: 0.35,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidConvexEnabled: 'hull',
        gpgpuRigidRestitution: 0.15,
        gpgpuRigidFriction: 0.7,
        gpgpuRigidGlueEnabled: true,
        gpgpuRigidGlueStrength: 12,
        gpgpuRigidStartSleeping: false,
        gpgpuTrailEnabled: false,
      }),
  // Phase AU2 (#490): unglued hull chunks — a geodesic shell
  // fractured into twenty hull bodies with no glue at all. The
  // chunks drop together, strike each other in the air and on
  // the floor, and their flat faces and corners make every
  // hull-on-hull contact readable.
  createStarterPreset('starter-rbd-hull-collision-scatter', 'Stereos Hull Collision Scatter (Hull Chunks Strike Each Other)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e2e8ec',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'geodesic',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 20,
        gpgpuMorphFractureSeed: 11,
        gpgpuMorphFractureGap: 0.5,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidConvexEnabled: 'hull',
        gpgpuRigidRestitution: 0.35,
        gpgpuRigidFriction: 0.5,
        gpgpuRigidGlueEnabled: false,
        gpgpuRigidStartSleeping: false,
        gpgpuTrailEnabled: false,
      }),
  // Authored joints (#495): a chain of rigid bodies — neighbouring
  // links of the authored chain are bound by centre-distance
  // joints (the gpgpuRigidJointAuthored key), so the whole
  // strand falls, swings and piles as one linked chain. No
  // glue: the authored joints are the only bonds.
  createStarterPreset('starter-rbd-joint-chain', 'Stereos Joint Chain (Distance Joints Link Body to Body)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e2e8ec',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'dnaRibbon',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 10,
        gpgpuMorphFractureSeed: 7,
        gpgpuMorphFractureGap: 0.3,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.2,
        gpgpuRigidFriction: 0.6,
        gpgpuRigidGlueEnabled: false,
        gpgpuRigidStartSleeping: false,
        gpgpuRigidJointAuthored: '[{"a":{"i":4,"p":[-14.640460014343262,-96.25281524658203,31.519668579101562],"r":66.28349304199219},"b":{"i":7,"p":[-43.828548431396484,-42.78880310058594,15.057950019836426],"r":53.89020538330078},"form":"centre"},{"a":{"i":7,"p":[-43.828548431396484,-42.78880310058594,15.057950019836426],"r":53.89020538330078},"b":{"i":5,"p":[-39.5227165222168,-23.998151779174805,-32.16449737548828],"r":75.13695526123047},"form":"centre"},{"a":{"i":5,"p":[-39.5227165222168,-23.998151779174805,-32.16449737548828],"r":75.13695526123047},"b":{"i":1,"p":[29.724882125854492,-35.34304428100586,-35.64237594604492],"r":64.55662536621094},"form":"centre"},{"a":{"i":1,"p":[29.724882125854492,-35.34304428100586,-35.64237594604492],"r":64.55662536621094},"b":{"i":0,"p":[31.057031631469727,-51.81871795654297,33.47922897338867],"r":48.70151138305664},"form":"centre"},{"a":{"i":0,"p":[31.057031631469727,-51.81871795654297,33.47922897338867],"r":48.70151138305664},"b":{"i":2,"p":[42.0692024230957,21.605119705200195,24.099197387695312],"r":35.09767150878906},"form":"centre"},{"a":{"i":2,"p":[42.0692024230957,21.605119705200195,24.099197387695312],"r":35.09767150878906},"b":{"i":3,"p":[-25.427579879760742,30.982269287109375,40.00347137451172],"r":47.463134765625},"form":"centre"},{"a":{"i":3,"p":[-25.427579879760742,30.982269287109375,40.00347137451172],"r":47.463134765625},"b":{"i":9,"p":[-5.779000759124756,83.72587585449219,35.721492767333984],"r":51.29570388793945},"form":"centre"},{"a":{"i":9,"p":[-5.779000759124756,83.72587585449219,35.721492767333984],"r":51.29570388793945},"b":{"i":6,"p":[47.12931823730469,93.38794708251953,16.29790496826172],"r":39.48904037475586},"form":"centre"},{"a":{"i":6,"p":[47.12931823730469,93.38794708251953,16.29790496826172],"r":39.48904037475586},"b":{"i":8,"p":[-1.9178848266601562,79.77265167236328,-38.989253997802734],"r":50.058372497558594},"form":"centre"}]',
        gpgpuTrailEnabled: false,
      }),
  // Authored joints (#495): a pendulum pair — two rigid bodies bound
  // by one authored hinge joint. The hinge pins the shared
  // attach point and leaves rotation about the hinge axis
  // free, so the pair folds and swings about the axis as it
  // falls. No angle limit (that is a separate contract).
  createStarterPreset('starter-rbd-joint-pendulum', 'Stereos Joint Pendulum (A Hinge Lets the Pair Swing)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dde4e8',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'shell',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 2,
        gpgpuMorphFractureSeed: 17,
        gpgpuMorphFractureGap: 0.3,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.2,
        gpgpuRigidFriction: 0.6,
        gpgpuRigidGlueEnabled: false,
        gpgpuRigidStartSleeping: false,
        gpgpuRigidJointAuthored: '[{"a":{"i":0,"p":[1.2091362476348877,-0.1643674671649933,-0.2706069052219391],"r":52.383201599121094},"b":{"i":1,"p":[-30.009363174438477,8.76738166809082,24.075666427612305],"r":46.18947982788086},"form":"hinge","attachA":[-15.609249711036682,4.465874567627907,12.173136666417122],"axisA":[-0.6149665251655828,0,-0.7885532150246857],"attachB":[15.609249711036682,-4.465874567627907,-12.173136666417122],"axisB":[-0.6149665251655828,0,-0.7885532150246857]}]',
        gpgpuTrailEnabled: false,
      }),
  // Authored joints (#495): a sling — one hub body with the other
  // five bodies hanging from it on authored centre-distance
  // joints. The assembly drops as a single suspended cluster
  // held together only by the authored joints.
  createStarterPreset('starter-rbd-joint-sling', 'Stereos Joint Sling (Bodies Hang from a Hub Body)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d3dbe0',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'shell',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 6,
        gpgpuMorphFractureSeed: 5,
        gpgpuMorphFractureGap: 0.3,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.2,
        gpgpuRigidFriction: 0.6,
        gpgpuRigidGlueEnabled: false,
        gpgpuRigidStartSleeping: false,
        gpgpuRigidJointAuthored: '[{"a":{"i":1,"p":[-5.844228267669678,0.894649863243103,1.3731718063354492],"r":38.22674560546875},"b":{"i":0,"p":[1.0622197389602661,4.1366353034973145,25.275264739990234],"r":38.677677154541016},"form":"centre"},{"a":{"i":1,"p":[-5.844228267669678,0.894649863243103,1.3731718063354492],"r":38.22674560546875},"b":{"i":2,"p":[-13.953474044799805,-4.804521083831787,-10.493785858154297],"r":33.43242645263672},"form":"centre"},{"a":{"i":1,"p":[-5.844228267669678,0.894649863243103,1.3731718063354492],"r":38.22674560546875},"b":{"i":3,"p":[6.839836120605469,-0.3333456516265869,-18.035974502563477],"r":15.76789379119873},"form":"centre"},{"a":{"i":1,"p":[-5.844228267669678,0.894649863243103,1.3731718063354492],"r":38.22674560546875},"b":{"i":4,"p":[16.725421905517578,-0.8756505846977234,-1.404044508934021],"r":23.15448760986328},"form":"centre"},{"a":{"i":1,"p":[-5.844228267669678,0.894649863243103,1.3731718063354492],"r":38.22674560546875},"b":{"i":5,"p":[-55.63076400756836,7.214684963226318,-7.645422458648682],"r":27.041641235351562},"form":"centre"}]',
        gpgpuTrailEnabled: false,
      }),
  // Phase AW: polygon morph target — a hexagonal plate (the
  // polygon grammar at its default side count), thin and still.
  createStarterPreset('starter-polygon-hex-plate', 'Polygon Hex Plate (Regular Polygon Morph)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'polygon',
        gpgpuMorphPolygonSides: 6,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuTrailEnabled: false,
      }),
  // Phase AW: moire interference — a quiet shell cloud read
  // through the grid moire field at a small angle, where the
  // beat bands are widest.
  createStarterPreset('starter-moire-grid-veil', 'Moire Grid Veil (Pattern Interference)', {
        renderQuality: 'balanced',
        layer1Enabled: true,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: false,
        postMoireEnabled: true,
        postMoirePattern: 'grid',
        postMoireSpacing: 5,
        postMoireAngle: 2.5,
        postMoirePhase: 0,
        postMoireMix: 0.45,
      }),
  // Phase AX: distance-ordered emission — the gate holds back
  // 92% of the pool and releases it near-first, so the sphere
  // grows outward from the origin in distance order; the pulse
  // cycles are capped and probabilistic (cycles 6, probability
  // 0.8), so the growth arrives in uneven waves.
  createStarterPreset('starter-distance-bloom', 'Distance Bloom (Distance-Ordered Emission)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.2,
        gpgpuSpawnBurst: 0.08,
        gpgpuSpawnRate: 0.25,
        gpgpuSpawnOrderMode: 'distance',
        gpgpuSpawnPulseInterval: 1.6,
        gpgpuSpawnPulseDuty: 0.45,
        gpgpuSpawnPulseCycles: 6,
        gpgpuSpawnPulseProbability: 0.8,
        gpgpuTrailEnabled: false,
      }),
  // Phase AX: authored burst event + sprite rotation — a quiet
  // shell cloud whose sprites spin up over their lives (speed
  // 140°/s, damped, seed-spread), and at 2.5 s a burst event
  // re-births 35% of the live pool with a directly specified
  // outward initial velocity.
  createStarterPreset('starter-burst-spin-sprites', 'Burst Spin Sprites (Spawn Event + Sprite Rotation)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'shell',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 2.2,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.15,
        gpgpuPointShape: 'star',
        gpgpuAgeEnabled: true,
        gpgpuAgeMax: 8,
        gpgpuSpriteRotInitial: 15,
        gpgpuSpriteRotSpeed: 140,
        gpgpuSpriteRotDamping: 0.35,
        gpgpuSpriteRotRandom: 0.6,
        gpgpuSpawnEventEnabled: true,
        gpgpuSpawnEventTime: 2.5,
        gpgpuSpawnEventCount: 0.35,
        gpgpuSpawnEventSpeed: 3,
        gpgpuSpawnEventSpread: 0.35,
        gpgpuTrailEnabled: false,
      }),
  // Phase AY: noise field chroma — the colour of every particle
  // is the noise field value at its own position read through
  // the gradient ramp (driver 'noise'), size is modulated by
  // the same field, and evolve 0.35 makes both drift slowly.
  createStarterPreset('starter-noise-field-chroma', 'Noise Field Chroma (Field-Driven Color + Size)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 2.0,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.2,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'noise',
        gpgpuGradStart: '#0b1e3a',
        gpgpuGradMid: '#38bdf8',
        gpgpuGradEnd: '#e0f2fe',
        gpgpuNoiseMapScale: 0.012,
        gpgpuNoiseMapEvolve: 0.35,
        gpgpuNoiseMapSizeAmount: 0.8,
        gpgpuTrailEnabled: false,
      }),
  // Phase AY: evolving noise relief — a quiet shell whose
  // points are pushed radially in and out by the field value
  // at their own position (displacement from the field, not
  // from an image); evolve 0.5 keeps the relief breathing.
  createStarterPreset('starter-noise-relief-drift', 'Noise Relief Drift (Field Displacement + Evolution)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'shell',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.15,
        gpgpuNoiseMapScale: 0.008,
        gpgpuNoiseMapEvolve: 0.5,
        gpgpuNoiseMapDisplaceAmount: 0.7,
        gpgpuTrailEnabled: false,
      }),
  // Phase BJ: ridge field relief — the generalised field: a
  // ridge reading (1 − |v|) accumulated over 3 fBm octaves
  // pushes a quiet shell radially, so the relief has crests
  // instead of the perlin field's smooth swells; colour reads
  // the same field through the 'noise' gradient driver.
  createStarterPreset('starter-noise-ridge-octaves-relief', 'Noise Ridge Relief (Ridge Field × 3 Octaves)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'shell',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.8,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.15,
        gpgpuGradEnabled: true,
        gpgpuGradDriver: 'noise',
        gpgpuGradStart: '#10151c',
        gpgpuGradMid: '#7d8ea3',
        gpgpuGradEnd: '#eef3f7',
        gpgpuNoiseMapScale: 0.01,
        gpgpuNoiseMapKind: 'ridge',
        gpgpuNoiseMapOctaves: 3,
        gpgpuNoiseMapDisplaceAmount: 0.8,
        gpgpuTrailEnabled: false,
      }),
  // Phase BJ: noise field mask — the field itself, as the
  // static-slice supply ('noise-field'), is the raster mask:
  // the field's bright regions keep their particles and the
  // dark regions are clipped away, so the sphere is carved by
  // the field's shape. The slice follows the field definition
  // keys (here a turbulence reading over 2 octaves).
  createStarterPreset('starter-noise-field-mask-carve', 'Noise Field Mask (Static Slice Carve)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 0.7,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.08,
        gpgpuNoiseMapScale: 0.012,
        gpgpuNoiseMapKind: 'turbulence',
        gpgpuNoiseMapOctaves: 2,
        gpgpuMaskSource: 'noise-field',
        gpgpuMaskMode: 'clip',
        gpgpuMaskThreshold: 0.25,
        gpgpuTrailEnabled: false,
      }),
  // Phase AZ: parallax layer drift — three particle layers
  // carry graded shift factors against the camera, and a gentle
  // camera impulse keeps the viewpoint drifting so the layers
  // slide against each other without any user input. Orbiting
  // widens the separation.
  createStarterPreset('starter-parallax-layer-drift', 'Parallax Layer Drift (Graded Layer Shift)', {
        renderQuality: 'balanced',
        layer1Enabled: true,
        layer2Enabled: true,
        layer2Source: 'ring',
        layer3Enabled: true,
        layer3Source: 'grid',
        ambientEnabled: true,
        gpgpuEnabled: false,
        cameraImpulseStrength: 0.55,
        cameraImpulseSpeed: 0.7,
        parallaxLayer1: 0.18,
        parallaxLayer2: 0,
        parallaxLayer3: -0.22,
        parallaxAmbient: 0.38,
      }),
  // Phase AZ: parallax GPGPU depth — a GPGPU sphere counter-
  // shifts against the ambient dust field; the impulse drift
  // makes the core breathe against its halo of dust.
  createStarterPreset('starter-parallax-gpgpu-depth', 'Parallax GPGPU Depth (Counter-Shift Core + Dust)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: true,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 2.0,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.2,
        gpgpuTrailEnabled: false,
        cameraImpulseStrength: 0.5,
        cameraImpulseSpeed: 0.6,
        parallaxGpgpu: -0.28,
        parallaxAmbient: 0.34,
      }),
  // Phase BA: terrain floor — the glued shell falls onto an
  // ERODED landscape instead of the flat plane: the rigid floor
  // is the published erosion heightfield, so the assembly lands
  // on the carved slopes, tumbles into a hollow and sleeps
  // there. The terrain mesh shows the same field the floor
  // stands on. Strong glue keeps it one assembly.
  createStarterPreset('starter-rbd-terrain-landing', 'Stereos Terrain Landing (Bodies Rest on Eroded Ground)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e6ebee',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.25,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'shell',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 12,
        gpgpuMorphFractureSeed: 3,
        gpgpuMorphFractureGap: 0.3,
        gpgpuMorphTerrainAmplitude: 0.38,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuMorphTerrainErosionWater: 0.55,
        gpgpuMorphTerrainErosionDroplets: 1.0,
        gpgpuMorphTerrainErosionDeposit: 0.3,
        gpgpuMorphTerrainErosionThermal: 0.4,
        gpgpuMorphTerrainErosionTalus: 0.5,
        gpgpuMorphTerrainErosionThermalPasses: 24,
        gpgpuMorphTerrainErosionSeed: 0,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.2,
        gpgpuRigidFriction: 0.65,
        gpgpuRigidGlueEnabled: true,
        gpgpuRigidGlueStrength: 160,
        gpgpuRigidStartSleeping: false,
        gpgpuRigidFloorTerrain: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase BA: the debris reading of the same floor — weak glue,
  // so the knot breaks on the eroded slopes and the chunks roll
  // downhill, pool in the carved valleys and sleep where the
  // terrain holds them.
  createStarterPreset('starter-rbd-terrain-debris', 'Stereos Terrain Debris (Chunks Settle in Eroded Valleys)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 24576,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d8dee2',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.0,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'torusKnot',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        gpgpuMorphFractureEnabled: true,
        gpgpuMorphFractureCells: 16,
        gpgpuMorphFractureSeed: 5,
        gpgpuMorphFractureGap: 0.35,
        gpgpuMorphTerrainAmplitude: 0.38,
        gpgpuMorphTerrainFrequency: 1.6,
        gpgpuMorphTerrainOctaves: 4,
        gpgpuMorphTerrainSeed: 7,
        gpgpuMorphTerrainErosionWater: 0.55,
        gpgpuMorphTerrainErosionDroplets: 1.0,
        gpgpuMorphTerrainErosionDeposit: 0.3,
        gpgpuMorphTerrainErosionThermal: 0.4,
        gpgpuMorphTerrainErosionTalus: 0.5,
        gpgpuMorphTerrainErosionThermalPasses: 24,
        gpgpuMorphTerrainErosionSeed: 0,
        gpgpuTerrainMeshEnabled: true,
        gpgpuTerrainMeshDisplay: 'shaded',
        gpgpuTerrainMeshTunnel: false,
        gpgpuTerrainMeshTexture: 'none',
        gpgpuTerrainMeshScale: 1.0,
        gpgpuTerrainMeshOpacity: 1.0,
        gpgpuTerrainMeshBrightness: 1.15,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110,
        gpgpuRigidEnabled: true,
        gpgpuRigidRestitution: 0.15,
        gpgpuRigidFriction: 0.7,
        gpgpuRigidGlueEnabled: true,
        gpgpuRigidGlueStrength: 12,
        gpgpuRigidStartSleeping: false,
        gpgpuRigidFloorTerrain: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase BB: the stitched cloth — the silk sheet with the
  // stitch coupling on. The wind still only pushes individual
  // particles, but now the gusts' momentum travels along the
  // structural seams: the sheet swings and billows as one
  // connected body instead of being re-posed by the projection
  // alone. Compare Stitch 0 (the AR behaviour) to feel the web
  // carry a pull from one corner to the other.
  createStarterPreset('starter-vellum-stitched-cloth', 'Hypha Stitched Cloth (Force-Transmitting Seams)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 65536,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#e2e7ec',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.35,
        gpgpuTurbulence: 0.02,
        gpgpuWindEnabled: true,
        gpgpuWindStrength: 0.7,
        gpgpuWindGust: 0.6,
        gpgpuVellumEnabled: true,
        gpgpuVellumMode: 'sheet',
        gpgpuVellumStiffness: 0.85,
        gpgpuVellumBend: 0.25,
        gpgpuVellumSubsteps: 3,
        gpgpuVellumPin: 'top',
        gpgpuVellumPressure: 0,
        gpgpuVellumTear: 0,
        gpgpuVellumDamping: 0.05,
        gpgpuVellumStitch: 0.8,
        gpgpuVellumGlue: 0,
        gpgpuVellumGlueBreak: 0,
        gpgpuTrailEnabled: false,
      }),
  // Phase BB: the repose pile — the AQ grain pile with the
  // angle of repose specified directly at 35 degrees instead of
  // left to emerge from the friction key. The friction key is
  // deliberately left low (0.2): while the repose key is set it
  // is overridden by tan(35°), so the mound stands at the
  // specified angle; set Repose Angle back to 0 and the same
  // scene slumps to the low-friction spread.
  createStarterPreset('starter-grains-repose-pile', 'Grain Repose Pile (Direct Angle of Repose)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 32768,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#dde1e6',
        gpgpuSize: 1.6,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.3,
        gpgpuTurbulence: 0.02,
        gpgpuFloorEnabled: true,
        gpgpuFloorY: -110.0,
        gpgpuFloorBounce: 0.15,
        gpgpuGrainsEnabled: true,
        gpgpuGrainsSize: 8.0,
        gpgpuGrainsStiffness: 2.0,
        gpgpuGrainsFriction: 0.2,
        gpgpuGrainsReposeAngle: 35,
        gpgpuGrainsCohesion: 0,
        gpgpuGrainsRestitution: 0,
        gpgpuGrainsRestDamping: 0.7,
        gpgpuTrailEnabled: false,
      }),
  // Phase BG: vertical text — the TextMap string is laid out in
  // tategaki columns (glyphs top → bottom, columns right → left,
  // all upright; no tate-chu-yoko / ruby / kinsoku) and the text
  // morph target bakes that raster, so the cloud forms
  // 「型而上学」 in two columns of three and two glyphs.
  createStarterPreset('starter-text-vertical-morph', 'Vertical Text Morph (Tategaki Columns)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        layer2TextMapText: '型而上学',
        layer2TextMapSize: 0.25,
        layer2TextMapVertical: true,
        layer2TextMapColumnLength: 3,
        layer2TextMapColumnGap: 0.4,
        layer2TextMapLetterSpacing: 0.1,
        gpgpuTrailEnabled: false,
      }),
  // Phase BK: vertical text with kinsoku — at columnLength 4 the
  // raw BG wrap of 「言葉には、力がある。」 starts its second column
  // with 、; with kinsoku on, both punctuation glyphs are pulled
  // back into the column they close, giving two clean columns
  // 「言葉には、」「力がある。」.
  createStarterPreset('starter-text-vertical-kinsoku', 'Vertical Text Kinsoku (No Punctuation at Column Head)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        layer2TextMapText: '言葉には、力がある。',
        layer2TextMapSize: 0.25,
        layer2TextMapVertical: true,
        layer2TextMapColumnLength: 4,
        layer2TextMapColumnGap: 0.4,
        layer2TextMapLetterSpacing: 0.1,
        layer2TextMapKinsoku: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase BK: vertical text with yakumono position correction —
  // the 、 and 。 of 「星の光、届く。」 sit at the bottom of their
  // columns in the horizontal forms; with the correction on they
  // shift toward the top-right of their cells, the vertical
  // punctuation position. Glyphs themselves are not substituted
  // or rotated.
  createStarterPreset('starter-text-vertical-yakumono', 'Vertical Text Yakumono (Punctuation Position)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        layer2TextMapText: '星の光、届く。',
        layer2TextMapSize: 0.25,
        layer2TextMapVertical: true,
        layer2TextMapColumnLength: 4,
        layer2TextMapColumnGap: 0.4,
        layer2TextMapLetterSpacing: 0.1,
        layer2TextMapYakumono: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase BP: vertical text with tate-chu-yoko — in
  // 「西暦2026年、星は巡る」 the year 2026 folds into a single
  // cell and is drawn horizontally inside the column, instead
  // of four upright digits stacked down it.
  createStarterPreset('starter-text-vertical-tatechuyoko', 'Vertical Text Tate-Chu-Yoko (Digits in One Cell)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        layer2TextMapText: '西暦2026年、星は巡る',
        layer2TextMapSize: 0.25,
        layer2TextMapVertical: true,
        layer2TextMapColumnLength: 5,
        layer2TextMapColumnGap: 0.4,
        layer2TextMapLetterSpacing: 0.1,
        layer2TextMapTateChuYoko: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase BP: vertical text with ruby — the Aozora markup in
  // 「｜星屑《ほしくず》の海、｜時空《じくう》の彼方」 annotates 星屑
  // and 時空; the ruby glyphs ride at half scale along the
  // right side of their parent glyphs while the parents lay
  // out exactly as un-annotated text.
  createStarterPreset('starter-text-vertical-ruby', 'Vertical Text Ruby (Aozora Furigana)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.4,
        gpgpuOpacity: 0.9,
        gpgpuSpeed: 0.5,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.03,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'text',
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.02,
        gpgpuMorphOrbitSpeed: 0.0,
        layer2TextMapText: '｜星屑《ほしくず》の海、｜時空《じくう》の彼方',
        layer2TextMapSize: 0.25,
        layer2TextMapVertical: true,
        layer2TextMapColumnLength: 5,
        layer2TextMapColumnGap: 0.4,
        layer2TextMapLetterSpacing: 0.1,
        layer2TextMapRuby: true,
        gpgpuTrailEnabled: false,
      }),
  // Phase CC: CSG first release — the panel recipe (cube −
  // sphere, offset +1 on X) with its precomputed result riding
  // as the morph OBJ source, so the boolean's bite is visible
  // both as the morph cloud and as the OBJ polygon mesh.
  // Running the same recipe in the Graph-tab CSG panel
  // reproduces this shape through the worker.
  createStarterPreset('starter-csg-cube-minus-sphere', 'CSG Cube Minus Sphere (Boolean Difference)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_CSG_CUBE_MINUS_SPHERE,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuObjMeshEnabled: true,
        gpgpuCsgEnabled: true,
        gpgpuCsgPrimitiveA: 'cube',
        gpgpuCsgPrimitiveB: 'sphere',
        gpgpuCsgOperation: 'difference',
        gpgpuCsgSizeA: 2,
        gpgpuCsgSizeB: 2,
        gpgpuCsgSegments: 32,
        gpgpuCsgOffsetBX: 1,
        gpgpuCsgOffsetBY: 0,
        gpgpuCsgOffsetBZ: 0,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  // Phase CF: CSG second release (U1 extrusion) — the panel
  // recipe (twisted square column − sphere, offset +1 on X)
  // with its precomputed result riding as the morph OBJ
  // source, in the same pattern as the Phase CC starter.
  // Running the same recipe in the Graph-tab CSG panel
  // reproduces this shape through the worker.
  createStarterPreset('starter-csg-extrude-twist', 'CSG Extrude Twist (Boolean Difference)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_CSG_EXTRUDE_TWIST_MINUS_SPHERE,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuObjMeshEnabled: true,
        gpgpuCsgEnabled: true,
        gpgpuCsgPrimitiveA: 'extrude',
        gpgpuCsgPrimitiveB: 'sphere',
        gpgpuCsgOperation: 'difference',
        gpgpuCsgSizeA: 2,
        gpgpuCsgSizeB: 2,
        gpgpuCsgSegments: 32,
        gpgpuCsgOffsetBX: 1,
        gpgpuCsgOffsetBY: 0,
        gpgpuCsgOffsetBZ: 0,
        gpgpuCsgExtrudeProfile: 'square',
        gpgpuCsgExtrudeHeight: 2,
        gpgpuCsgExtrudeTwist: 45,
        gpgpuCsgExtrudeScaleTop: 1,
        gpgpuCsgExtrudeDivisions: 8,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-csg-hull-bridge', 'CSG Hull Bridge (Boolean Union + Hull)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_CSG_HULL_BRIDGE,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuObjMeshEnabled: true,
        gpgpuCsgEnabled: true,
        gpgpuCsgPrimitiveA: 'sphere',
        gpgpuCsgPrimitiveB: 'sphere',
        gpgpuCsgOperation: 'union',
        gpgpuCsgSizeA: 2,
        gpgpuCsgSizeB: 2,
        gpgpuCsgSegments: 32,
        gpgpuCsgOffsetBX: 3,
        gpgpuCsgOffsetBY: 0,
        gpgpuCsgOffsetBZ: 0,
        gpgpuCsgFinish: 'hull',
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-csg-refine-diff', 'CSG Refine (Boolean Difference, Subdivided)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_CSG_REFINE_DIFF,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuObjMeshEnabled: true,
        gpgpuCsgEnabled: true,
        gpgpuCsgPrimitiveA: 'cube',
        gpgpuCsgPrimitiveB: 'sphere',
        gpgpuCsgOperation: 'difference',
        gpgpuCsgSizeA: 2,
        gpgpuCsgSizeB: 2,
        gpgpuCsgSegments: 32,
        gpgpuCsgOffsetBX: 1,
        gpgpuCsgOffsetBY: 0,
        gpgpuCsgOffsetBZ: 0,
        gpgpuCsgFinish: 'refine',
        gpgpuCsgRefineDivisions: 2,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-csg-extrude-custom-star', 'CSG Custom Extrude (Free-Form Star)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_CSG_CUSTOM_STAR,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuObjMeshEnabled: true,
        gpgpuCsgEnabled: true,
        gpgpuCsgPrimitiveA: 'extrude',
        gpgpuCsgPrimitiveB: 'sphere',
        gpgpuCsgOperation: 'difference',
        gpgpuCsgSizeA: 2,
        gpgpuCsgSizeB: 2,
        gpgpuCsgSegments: 32,
        gpgpuCsgOffsetBX: 1,
        gpgpuCsgOffsetBY: 0,
        gpgpuCsgOffsetBZ: 0,
        gpgpuCsgExtrudeProfile: 'custom',
        gpgpuCsgExtrudeCustomText: '0, 1.1\n-0.2939, 0.4045\n-1.0462, 0.3399\n-0.4755, -0.1545\n-0.6466, -0.8899\n0, -0.5\n0.6466, -0.8899\n0.4755, -0.1545\n1.0462, 0.3399\n0.2939, 0.4045',
        gpgpuCsgExtrudeHeight: 1.2,
        gpgpuCsgExtrudeTwist: 0,
        gpgpuCsgExtrudeScaleTop: 1,
        gpgpuCsgExtrudeDivisions: 0,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-csg-mesh-torus', 'CSG Mesh (OBJ Torus minus Sphere)', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 16384,
        gpgpuEmitShape: 'sphere',
        gpgpuColor: '#d7dde3',
        gpgpuSize: 1.3,
        gpgpuOpacity: 0.85,
        gpgpuSpeed: 1.0,
        gpgpuGravity: 0.0,
        gpgpuTurbulence: 0.12,
        gpgpuMorphEnabled: true,
        gpgpuMorphTarget: 'obj',
        gpgpuMorphObjSource: SAMPLE_OBJ_CSG_MESH_TORUS,
        gpgpuMorphStrength: 3.0,
        gpgpuMorphScale: 1.0,
        gpgpuMorphJitter: 0.05,
        gpgpuMorphOrbitSpeed: 0.15,
        gpgpuObjMeshEnabled: true,
        gpgpuCsgEnabled: true,
        gpgpuCsgPrimitiveA: 'mesh',
        gpgpuCsgPrimitiveB: 'sphere',
        gpgpuCsgOperation: 'difference',
        gpgpuCsgSizeA: 2,
        gpgpuCsgSizeB: 2,
        gpgpuCsgSegments: 32,
        gpgpuCsgOffsetBX: 1.1,
        gpgpuCsgOffsetBY: 0,
        gpgpuCsgOffsetBZ: 0,
        gpgpuCsgMeshObjText: `v 1.4700 0.0000 0.0000
v 1.3470 0.0000 0.2970
v 1.0500 0.0000 0.4200
v 0.7530 0.0000 0.2970
v 0.6300 0.0000 0.0000
v 0.7530 0.0000 -0.2970
v 1.0500 0.0000 -0.4200
v 1.3470 0.0000 -0.2970
v 1.3244 0.6378 0.0000
v 1.2136 0.5844 0.2970
v 0.9460 0.4556 0.4200
v 0.6784 0.3267 0.2970
v 0.5676 0.2733 0.0000
v 0.6784 0.3267 -0.2970
v 0.9460 0.4556 -0.4200
v 1.2136 0.5844 -0.2970
v 0.9165 1.1493 0.0000
v 0.8398 1.0531 0.2970
v 0.6547 0.8209 0.4200
v 0.4695 0.5887 0.2970
v 0.3928 0.4926 0.0000
v 0.4695 0.5887 -0.2970
v 0.6547 0.8209 -0.4200
v 0.8398 1.0531 -0.2970
v 0.3271 1.4331 0.0000
v 0.2997 1.3132 0.2970
v 0.2336 1.0237 0.4200
v 0.1676 0.7341 0.2970
v 0.1402 0.6142 0.0000
v 0.1676 0.7341 -0.2970
v 0.2336 1.0237 -0.4200
v 0.2997 1.3132 -0.2970
v -0.3271 1.4331 0.0000
v -0.2997 1.3132 0.2970
v -0.2336 1.0237 0.4200
v -0.1676 0.7341 0.2970
v -0.1402 0.6142 0.0000
v -0.1676 0.7341 -0.2970
v -0.2336 1.0237 -0.4200
v -0.2997 1.3132 -0.2970
v -0.9165 1.1493 0.0000
v -0.8398 1.0531 0.2970
v -0.6547 0.8209 0.4200
v -0.4695 0.5887 0.2970
v -0.3928 0.4926 0.0000
v -0.4695 0.5887 -0.2970
v -0.6547 0.8209 -0.4200
v -0.8398 1.0531 -0.2970
v -1.3244 0.6378 0.0000
v -1.2136 0.5844 0.2970
v -0.9460 0.4556 0.4200
v -0.6784 0.3267 0.2970
v -0.5676 0.2733 0.0000
v -0.6784 0.3267 -0.2970
v -0.9460 0.4556 -0.4200
v -1.2136 0.5844 -0.2970
v -1.4700 0.0000 0.0000
v -1.3470 0.0000 0.2970
v -1.0500 0.0000 0.4200
v -0.7530 0.0000 0.2970
v -0.6300 0.0000 0.0000
v -0.7530 0.0000 -0.2970
v -1.0500 0.0000 -0.4200
v -1.3470 0.0000 -0.2970
v -1.3244 -0.6378 0.0000
v -1.2136 -0.5844 0.2970
v -0.9460 -0.4556 0.4200
v -0.6784 -0.3267 0.2970
v -0.5676 -0.2733 0.0000
v -0.6784 -0.3267 -0.2970
v -0.9460 -0.4556 -0.4200
v -1.2136 -0.5844 -0.2970
v -0.9165 -1.1493 0.0000
v -0.8398 -1.0531 0.2970
v -0.6547 -0.8209 0.4200
v -0.4695 -0.5887 0.2970
v -0.3928 -0.4926 0.0000
v -0.4695 -0.5887 -0.2970
v -0.6547 -0.8209 -0.4200
v -0.8398 -1.0531 -0.2970
v -0.3271 -1.4331 0.0000
v -0.2997 -1.3132 0.2970
v -0.2336 -1.0237 0.4200
v -0.1676 -0.7341 0.2970
v -0.1402 -0.6142 0.0000
v -0.1676 -0.7341 -0.2970
v -0.2336 -1.0237 -0.4200
v -0.2997 -1.3132 -0.2970
v 0.3271 -1.4331 0.0000
v 0.2997 -1.3132 0.2970
v 0.2336 -1.0237 0.4200
v 0.1676 -0.7341 0.2970
v 0.1402 -0.6142 0.0000
v 0.1676 -0.7341 -0.2970
v 0.2336 -1.0237 -0.4200
v 0.2997 -1.3132 -0.2970
v 0.9165 -1.1493 0.0000
v 0.8398 -1.0531 0.2970
v 0.6547 -0.8209 0.4200
v 0.4695 -0.5887 0.2970
v 0.3928 -0.4926 0.0000
v 0.4695 -0.5887 -0.2970
v 0.6547 -0.8209 -0.4200
v 0.8398 -1.0531 -0.2970
v 1.3244 -0.6378 0.0000
v 1.2136 -0.5844 0.2970
v 0.9460 -0.4556 0.4200
v 0.6784 -0.3267 0.2970
v 0.5676 -0.2733 0.0000
v 0.6784 -0.3267 -0.2970
v 0.9460 -0.4556 -0.4200
v 1.2136 -0.5844 -0.2970
f 1 9 2
f 9 10 2
f 2 10 3
f 10 11 3
f 3 11 4
f 11 12 4
f 4 12 5
f 12 13 5
f 5 13 6
f 13 14 6
f 6 14 7
f 14 15 7
f 7 15 8
f 15 16 8
f 8 16 1
f 16 9 1
f 9 17 10
f 17 18 10
f 10 18 11
f 18 19 11
f 11 19 12
f 19 20 12
f 12 20 13
f 20 21 13
f 13 21 14
f 21 22 14
f 14 22 15
f 22 23 15
f 15 23 16
f 23 24 16
f 16 24 9
f 24 17 9
f 17 25 18
f 25 26 18
f 18 26 19
f 26 27 19
f 19 27 20
f 27 28 20
f 20 28 21
f 28 29 21
f 21 29 22
f 29 30 22
f 22 30 23
f 30 31 23
f 23 31 24
f 31 32 24
f 24 32 17
f 32 25 17
f 25 33 26
f 33 34 26
f 26 34 27
f 34 35 27
f 27 35 28
f 35 36 28
f 28 36 29
f 36 37 29
f 29 37 30
f 37 38 30
f 30 38 31
f 38 39 31
f 31 39 32
f 39 40 32
f 32 40 25
f 40 33 25
f 33 41 34
f 41 42 34
f 34 42 35
f 42 43 35
f 35 43 36
f 43 44 36
f 36 44 37
f 44 45 37
f 37 45 38
f 45 46 38
f 38 46 39
f 46 47 39
f 39 47 40
f 47 48 40
f 40 48 33
f 48 41 33
f 41 49 42
f 49 50 42
f 42 50 43
f 50 51 43
f 43 51 44
f 51 52 44
f 44 52 45
f 52 53 45
f 45 53 46
f 53 54 46
f 46 54 47
f 54 55 47
f 47 55 48
f 55 56 48
f 48 56 41
f 56 49 41
f 49 57 50
f 57 58 50
f 50 58 51
f 58 59 51
f 51 59 52
f 59 60 52
f 52 60 53
f 60 61 53
f 53 61 54
f 61 62 54
f 54 62 55
f 62 63 55
f 55 63 56
f 63 64 56
f 56 64 49
f 64 57 49
f 57 65 58
f 65 66 58
f 58 66 59
f 66 67 59
f 59 67 60
f 67 68 60
f 60 68 61
f 68 69 61
f 61 69 62
f 69 70 62
f 62 70 63
f 70 71 63
f 63 71 64
f 71 72 64
f 64 72 57
f 72 65 57
f 65 73 66
f 73 74 66
f 66 74 67
f 74 75 67
f 67 75 68
f 75 76 68
f 68 76 69
f 76 77 69
f 69 77 70
f 77 78 70
f 70 78 71
f 78 79 71
f 71 79 72
f 79 80 72
f 72 80 65
f 80 73 65
f 73 81 74
f 81 82 74
f 74 82 75
f 82 83 75
f 75 83 76
f 83 84 76
f 76 84 77
f 84 85 77
f 77 85 78
f 85 86 78
f 78 86 79
f 86 87 79
f 79 87 80
f 87 88 80
f 80 88 73
f 88 81 73
f 81 89 82
f 89 90 82
f 82 90 83
f 90 91 83
f 83 91 84
f 91 92 84
f 84 92 85
f 92 93 85
f 85 93 86
f 93 94 86
f 86 94 87
f 94 95 87
f 87 95 88
f 95 96 88
f 88 96 81
f 96 89 81
f 89 97 90
f 97 98 90
f 90 98 91
f 98 99 91
f 91 99 92
f 99 100 92
f 92 100 93
f 100 101 93
f 93 101 94
f 101 102 94
f 94 102 95
f 102 103 95
f 95 103 96
f 103 104 96
f 96 104 89
f 104 97 89
f 97 105 98
f 105 106 98
f 98 106 99
f 106 107 99
f 99 107 100
f 107 108 100
f 100 108 101
f 108 109 101
f 101 109 102
f 109 110 102
f 102 110 103
f 110 111 103
f 103 111 104
f 111 112 104
f 104 112 97
f 112 105 97
f 105 1 106
f 1 2 106
f 106 2 107
f 2 3 107
f 107 3 108
f 3 4 108
f 108 4 109
f 4 5 109
f 109 5 110
f 5 6 110
f 110 6 111
f 6 7 111
f 111 7 112
f 7 8 112
f 112 8 105
f 8 1 105`,
        gpgpuTrailEnabled: true,
        gpgpuTrailLength: 8,
        gpgpuTrailFade: 0.74,
      }),
  createStarterPreset('starter-gpgpu-strand-wind-bundle', 'GPGPU Strand Wind Bundle', {
        renderQuality: 'balanced',
        layer1Enabled: false,
        layer2Enabled: false,
        layer3Enabled: false,
        ambientEnabled: false,
        gpgpuEnabled: true,
        gpgpuCount: 8192,
        gpgpuSize: 1.2,
        gpgpuOpacity: 0.7,
        gpgpuStrandEnabled: true,
        gpgpuStrandCount: 64,
        gpgpuStrandSegments: 8,
        gpgpuStrandLength: 80,
        gpgpuWindEnabled: true,
        gpgpuWindStrength: 1.0,
        gpgpuWindX: 0.0,
        gpgpuWindY: 0.0,
        gpgpuWindZ: 1.0,
        gpgpuWindGust: 0.3,
      }),
];
