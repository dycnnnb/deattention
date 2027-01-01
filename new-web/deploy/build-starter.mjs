import {writeFile} from 'node:fs/promises';

// Refresh this cold-start fallback when replacing the video pool.
const response = await fetch('https://deattention.dycproject.dpdns.org/simulator/r2/catalog');
if (!response.ok) throw Error('Catalog unavailable');
const clips = await response.json();
const seed = [...new Set(clips.map(c=>c.category))].flatMap(category =>
  clips.filter(c=>c.category===category).sort((a,b)=>a.size-b.size).slice(0,5));
if (!seed.length || !seed.every(c=>c.size>0 && Number.isInteger(c.id) &&
    /^pool-20261224\/[a-z0-9_-]+\.mp4$/i.test(c.r2Key))) throw Error('Invalid catalog');
await writeFile(new URL('./starter.json',import.meta.url),JSON.stringify(seed));
console.log(seed.length,Buffer.byteLength(JSON.stringify(seed)));
