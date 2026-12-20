// Shared eyeball ShaderMaterial factory used by both remote eyes
// (useEyesDataSynchronizer / eyesStore) and the local player's Layer-1 avatar.
import { Color, ShaderMaterial, type Texture } from "three";

import type { RgbTuple } from "./eyeAppearance";

export const EYE_TEXTURE_PATH = "/eye.jpg";

const vertexShader = `
  precision mediump float;
  varying vec3 vNormal;
  void main() {
    vNormal = normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = `
  precision mediump float;
  uniform sampler2D tex;
  uniform float uOpacity;
  uniform vec3 uTint;
  varying vec3 vNormal;
  void main() {
    vec2 uv = normalize(vNormal).xy * 0.5 + 0.5;
    vec3 color = texture2D(tex, uv).rgb * uTint;
    if (vNormal.z < -0.85) color = vec3(0.777, 0.74, 0.74) * uTint; // back cap
    gl_FragColor = vec4(color, uOpacity);
  }
`;

export const createEyeShaderMaterial = (
  texture: Texture,
  tint: RgbTuple = [1, 1, 1],
  opacity = 1.0,
): ShaderMaterial =>
  new ShaderMaterial({
    uniforms: {
      tex: { value: texture },
      uOpacity: { value: opacity },
      uTint: { value: new Color(tint[0], tint[1], tint[2]) },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
  });
