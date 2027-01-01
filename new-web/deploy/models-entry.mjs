import { createHomeWorker } from './home-worker.mjs';
import html from '../dist-with-samples/models.html';
import css from '../dist-with-samples/models.css';
import shell from '../dist-with-samples/models.shell.js';
import script from '../dist-with-samples/models.js';
import weights from '../dist-with-samples/deploy/session-model-weights.mjs';

export default createHomeWorker({
  '/models.html': html,
  '/models.css': css,
  '/models.shell.js': shell,
  '/models.js': script.replace('./deploy/session-model-weights.mjs', './models.weights.mjs'),
  '/models.weights.mjs': weights,
});
