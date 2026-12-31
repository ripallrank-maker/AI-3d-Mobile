import path from 'node:path';
import { createApp } from './app.js';
import { Store } from './store.js';

const port = Number(process.env.PORT ?? 8787);
const dir = path.resolve(process.env.DATA_DIR ?? 'data');
createApp(new Store(dir)).listen(port, () => console.log(`AI 3D server on port ${port}, data in ${dir}`));
