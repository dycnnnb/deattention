import {createHomeWorker} from './home-worker.mjs';
import html from '../dist-with-samples/index.html';
import script from '../dist-with-samples/site.js';
import styles from '../dist-with-samples/site.css';
import ui from '../dist-with-samples/source-ui.css';
import nav from '../dist-with-samples/navigation.js';
import chart from '../overlap.png';

export default createHomeWorker({
  '/': html.replace('./home-comments.js?v=2', './site.js?v=41')
    .replace('./overlap.png', 'data:image/png;base64,' + btoa(Array.from(new Uint8Array(chart), byte => String.fromCharCode(byte)).join(''))),
  '/site.js': script, '/site.css': styles,
  '/source-ui.css': ui, '/navigation.js': nav
});
