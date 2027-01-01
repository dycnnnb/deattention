import {createLabWorker} from './lab-worker.mjs';
import html from '../dist-with-samples/studio/index.html';
import css from '../dist-with-samples/studio/studio.css';
import js from '../dist-with-samples/studio/studio.js';
import predictions from '../dist-with-samples/studio/prediction-ui.mjs';

export default createLabWorker({
  '/studio/': html.replace(/\.\/studio\.css[^"]*/, '/api/predictions/ui/studio.css')
    .replace('./studio.js', '/api/predictions/ui/studio.js'),
  '/api/predictions/ui/studio.css': css,
  '/api/predictions/ui/studio.js': js.replaceAll("'./", "'/studio/")
    .replace('/studio/prediction-ui.mjs', '/api/predictions/ui/prediction-ui.mjs'),
  '/api/predictions/ui/prediction-ui.mjs': predictions,
  '/studio/studio.js': js,
  '/studio/prediction-ui.mjs': predictions
});
