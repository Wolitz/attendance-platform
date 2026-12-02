// npm run dev: builds the web app, then runs the server and restarts it on changes.
import { spawn, spawnSync } from 'node:child_process';
import { ROOT } from '../server/config.ts';

const run = (args: string[]) => spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
run(['scripts/setup.ts']);
run(['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn']);
run(['scripts/build-sw.ts']);
spawn(process.execPath, ['--watch-path=server', '--watch-path=shared', '--env-file=.env', 'server/main.ts'], { cwd: ROOT, stdio: 'inherit' });
