import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=join(dirname(fileURLToPath(import.meta.url)),'../..');
const index=process.argv.indexOf('--port'),port=index<0?0:Number(process.argv[index+1]);
if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid loopback port');
const server=createServer(async(req,res)=>{try{
 const p=new URL(req.url,'http://localhost').pathname;
 let file;
 if(p==='/')file=join(repo,'apps/desktop/office-development-pilot.html');
 else if(/^\/concepts\/0[1-6]-[a-z-]+\.png$/.test(p))file=join(repo,'docs/design/assets/office-animation',p.split('/').at(-1));
 else if(/^\/(?:office-[a-z-]+\.js|office\.css|vendor\/pixi\.mjs|assets\/office\/[a-z0-9-]+\.png)$/.test(p))file=join(repo,'apps/desktop',p.slice(1));
 else{res.writeHead(404);res.end();return;}
 const body=await readFile(file);
 res.writeHead(200,{'content-type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.png')?'image/png':file.endsWith('.css')?'text/css':'text/javascript','cache-control':'no-store','content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:"});res.end(body);
}catch(error){res.writeHead(500);res.end(error.message);}});
server.listen(port,'127.0.0.1',()=>console.log(`Development pilot: http://127.0.0.1:${server.address().port}/`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)));
