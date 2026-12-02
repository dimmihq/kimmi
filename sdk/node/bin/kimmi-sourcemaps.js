#!/usr/bin/env node
// kimmi-sourcemaps upload <folder>: sends every .map of a build to kimmi.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { Kimmi } from '../src/index.js';

const usage = `Usage: kimmi-sourcemaps upload <folder> [--release v1.2.3] [--prefix assets/]
                         [--host URL] [--token km_sec_...] [--project ID]

Uploads every .map file under <folder>. A map is named after its JavaScript file, by its path
inside the folder: with --prefix assets/, dist/app-4f2a.js.map becomes assets/app-4f2a.js.
The name only has to end the way the file's URL does, so the default often works as it is.

--host, --token and --project default to KIMMI_HOST, KIMMI_TOKEN and KIMMI_PROJECT;
--release to KIMMI_RELEASE. Give the release you pass to kimmi.init({ release }).
`;

function options(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) out._.push(arg);
    else if (arg.includes('=')) out[arg.slice(2, arg.indexOf('='))] = arg.slice(arg.indexOf('=') + 1);
    else out[arg.slice(2)] = argv[++i] ?? '';
  }
  return out;
}

async function* maps(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') yield* maps(path);
    } else if (entry.name.endsWith('.map')) yield path;
  }
}

const args = options(process.argv.slice(2));
const [command, folder] = args._;
const host = args.host || process.env.KIMMI_HOST;
const token = args.token || process.env.KIMMI_TOKEN;
const project = args.project || process.env.KIMMI_PROJECT;
const release = args.release ?? process.env.KIMMI_RELEASE ?? '';

if (command !== 'upload' || !folder || args.help !== undefined) {
  process.stdout.write(usage);
  process.exit(args.help !== undefined || (command === 'upload' && folder) ? 0 : 2);
}
if (!host || !token || !project) {
  process.stderr.write('kimmi-sourcemaps: --host, --token and --project are required (or KIMMI_HOST, KIMMI_TOKEN, KIMMI_PROJECT)\n');
  process.exit(2);
}

const kimmi = new Kimmi({ host, token, project });
let sent = 0;
let failed = 0;
for await (const path of maps(folder)) {
  const name = (args.prefix || '') + relative(folder, path).split(sep).join('/').replace(/\.map$/, '');
  try {
    await kimmi.uploadSourceMap({ name, release, map: await readFile(path) });
    sent++;
    process.stdout.write(`uploaded ${name}\n`);
  } catch (error) {
    failed++;
    process.stderr.write(`failed   ${name}: ${error instanceof Error ? error.message : error}\n`);
  }
}
process.stdout.write(`${sent} source map${sent === 1 ? '' : 's'} uploaded${release ? ` for ${release}` : ''}${failed ? `, ${failed} failed` : ''}\n`);
process.exit(failed || sent === 0 ? 1 : 0);
