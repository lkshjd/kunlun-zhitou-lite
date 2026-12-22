import {preview} from 'vite';
import electron from 'electron';
import {spawn} from 'node:child_process';
const server=await preview({preview:{port:5182,strictPort:false,host:'127.0.0.1',open:false}});
const url=server.resolvedUrls.local[0];
const child=spawn(electron,['scripts/check-desk.cjs',url,...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
child.on('exit',async code=>{await server.close();process.exit(code??1)});
