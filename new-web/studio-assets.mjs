const vendor = 'node_modules/@mediapipe/tasks-vision/';
export const studioAssets = new Map([
  ...['index.html', 'studio.css', 'studio.js', 'gaze-math.mjs', 'gaze-heatmap.mjs', 'prediction-ui.mjs', 'models/face_landmarker.task', 'models/LICENSE.txt']
    .map(name => [`studio/${name}`, `studio/${name}`]),
  ['studio/vendor/vision_bundle.mjs', `${vendor}vision_bundle.mjs`],
  ...['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm']
    .map(name => [`studio/vendor/wasm/${name}`, `${vendor}wasm/${name}`]),
]);
