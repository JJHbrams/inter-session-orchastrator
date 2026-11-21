import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import {createRenderer} from '../apps/desktop/rich-text.js';
import {createAttachmentViewer,renderSharedAttachments,attachmentKind} from '../apps/desktop/attachments.js';
const settle=()=>new Promise(r=>setImmediate(r));
function fixture(fetcher){const dom=new JSDOM('<body></body>',{url:'http://localhost/'}),document=dom.window.document;dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true};dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'))};const calls=[],revoked=[],created=[],renderMarkdown=createRenderer({document,parse:source=>marked.parse(source),sanitize:DOMPurify(dom.window).sanitize});let auth=0;const viewer=createAttachmentViewer({document,fetcher:async(path,options)=>{calls.push({path,options});return fetcher(path,options)},authenticate:async()=>{auth++},renderMarkdown,urlAPI:{createObjectURL:blob=>{created.push(blob);return 'blob:test'},revokeObjectURL:url=>revoked.push(url)}});return {dom,document,viewer,calls,revoked,created,auth:()=>auth};}
const textResponse=text=>new Response(text);

test('Markdown and hostile HTML preview render safely, preserve source and keep a separate exact download',async()=>{
 const raw='# 주장\n\n| 근거 | 상태 |\n|---|---|\n| 코드 | 확인 |\n\n<script>bad()</script><img src="https://evil.test/x" onerror="bad()"><form><input></form>';
 const f=fixture(()=>textResponse(raw));await f.viewer.open('room',{id:'file',filename:'source.md',size:120});const d=f.document.querySelector('dialog');assert.equal(d.querySelector('h1').textContent,'주장');assert.ok(d.querySelector('table'));assert.equal(d.querySelector('script,form form,iframe,input,img'),null);assert.equal(f.calls[0].path,'/api/rooms/room/attachments/file');assert.equal(f.calls[0].options.credentials,'same-origin');assert.equal(d.querySelector('a[download]').getAttribute('href'),'/api/rooms/room/attachments/file?download=1');
 d.querySelector('.attachment-preview-toolbar button').click();assert.equal(d.querySelector('pre code').textContent,raw);d.querySelector('.attachment-preview-toolbar button').click();assert.ok(d.querySelector('.rich-body table'));d.querySelector('footer button').click();assert.equal(f.document.querySelector('dialog'),null);f.dom.window.close();
});

test('image preview uses a revocable blob and can switch between fitted and original size',async()=>{
 const f=fixture(()=>new Response(new Uint8Array([137,80,78,71])));await f.viewer.open('room',{id:'img',filename:'plot.png',mime:'image/png'});const d=f.document.querySelector('dialog');assert.equal(d.querySelector('img').getAttribute('src'),'blob:test');assert.equal(f.created.length,1);d.querySelector('.attachment-preview-toolbar button').click();assert.equal(d.querySelector('.image-preview').classList.contains('natural-size'),true);d.close();assert.deepEqual(f.revoked,['blob:test']);f.dom.window.close();
});

test('expired local auth refreshes once and retries only the same attachment GET',async()=>{
 let count=0;const f=fixture(()=>++count===1?new Response('',{status:401}):textResponse('本文'));await f.viewer.open('r',{id:'id',filename:'note.txt'});assert.equal(f.auth(),1);assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.path==='/api/rooms/r/attachments/id'&&!c.options.method));assert.equal(f.document.querySelector('pre').textContent,'本文');f.dom.window.close();
});

test('unsupported formats and untrusted filenames stay literal and do not execute or fetch',async()=>{
 const f=fixture(()=>assert.fail('unsupported preview must not fetch')),file={id:'x',filename:'<script>bad</script>.pdf'};const list=renderSharedAttachments({document:f.document,roomId:'r',attachments:[file],onOpen:(room,item)=>f.viewer.open(room,item)});f.document.body.append(list);list.querySelector('button').click();await settle();assert.equal(f.document.querySelector('script'),null);assert.match(f.document.querySelector('h2').textContent,/<script>/);assert.match(f.document.querySelector('.reader-empty').textContent,/아직/);assert.equal(attachmentKind({filename:'x.svg',mime:'image/svg+xml'}),'file');f.dom.window.close();
});

test('closing a pending preview aborts it and late content never replaces the next document',async()=>{
 let resolve;const f=fixture(path=>path.endsWith('/old')?new Promise(r=>{resolve=r}):textResponse('# 새 자료'));const old=f.viewer.open('r',{id:'old',filename:'old.md'});await settle();await f.viewer.open('r',{id:'new',filename:'new.md'});assert.equal(f.calls[0].options.signal.aborted,true);resolve(textResponse('# 이전 자료'));await old;assert.equal(f.document.querySelectorAll('dialog').length,1);assert.equal(f.document.querySelector('h1').textContent,'새 자료');f.dom.window.close();
});

test('long text is explicitly partial and invalid UTF-8 does not pretend to be a rendered document',async()=>{
 const f=fixture(()=>textResponse('가'.repeat(160010)));await f.viewer.open('r',{id:'long',filename:'long.txt'});assert.equal(f.document.querySelector('pre code').textContent.length,160000);assert.equal(f.document.querySelector('.attachment-preview-notice').hidden,false);f.dom.window.close();
 const g=fixture(()=>new Response(new Uint8Array([0xff,0xfe])));await g.viewer.open('r',{id:'bad',filename:'bad.md'});assert.match(g.document.querySelector('.form-error').textContent,/UTF-8/);assert.equal(g.document.querySelector('pre'),null);g.dom.window.close();
});

test('HTML is distinct from Markdown, preserves a full large document only in an inert frame, and has a source toggle',async()=>{
 const raw=`<!doctype html><html><head><link rel="preload" href="https://evil.test/a"><meta http-equiv="refresh" content="0;url=https://evil.test/"><style>table{border:3px solid teal}</style></head><body><h1>한글 문서</h1><table><tr><td>셀</td></tr></table><svg viewBox="0 0 2 2"><path d="M0 0h2v2z"/></svg><img src="data:image/png;base64,AA=="><a href="https://evil.test/" target="_blank">밖으로</a><script>window.bad=1</script>${'가'.repeat(160010)}</body></html>`;
 const f=fixture(()=>textResponse(raw));await f.viewer.open('r',{id:'html',filename:'report.html',mime:'text/html'});const d=f.document.querySelector('dialog'),frame=d.querySelector('iframe');assert.equal(attachmentKind({filename:'report.html'}),'html');assert.equal(attachmentKind({filename:'note.md'}),'document');assert.equal(f.document.querySelector('.attachment-file-icon'),null);assert.equal(frame.getAttribute('sandbox'),'');assert.match(frame.srcdoc,/default-src 'none'/);assert.match(frame.srcdoc,/img-src data: blob:/);assert.match(frame.srcdoc,/한글 문서/);assert.match(frame.srcdoc,/<svg/);assert.doesNotMatch(frame.srcdoc,/<link\b|http-equiv="refresh"|<script/);assert.doesNotMatch(frame.srcdoc,/<a[^>]+href=/);assert.ok(frame.srcdoc.length>160000);
 d.querySelector('.attachment-preview-toolbar button').click();assert.equal(d.querySelector('pre code').textContent,raw);f.dom.window.close();
});

test('an explicitly supplied artifact path is used for preview, download, and source toggle',async()=>{
 const f=fixture(path=>{assert.equal(path,'/api/artifacts/indexed/report');return textResponse('<h1>자료</h1>')});const file={id:'ignored',filename:'report.htm',mime:'text/html'};await f.viewer.open('room',file,{path:'/api/artifacts/indexed/report'});const d=f.document.querySelector('dialog');assert.equal(f.calls[0].path,'/api/artifacts/indexed/report');assert.equal(d.querySelector('a[download]').getAttribute('href'),'/api/artifacts/indexed/report?download=1');d.querySelector('.attachment-preview-toolbar button').click();assert.equal(d.querySelector('pre code').textContent,'<h1>자료</h1>');f.dom.window.close();
});

test('static HTML browser fallback embeds only report-local image references and keeps source/download exact',async()=>{
 const raw='<h1>목록</h1><img src="img/a.png"><img src="img/a.png"><img src="https://example.com/pixel.png">';
 const f=fixture(path=>path==='/report?ref=file'?textResponse(raw):new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png'}}));
 await f.viewer.open('r',{filename:'index.html'},{path:'/report?ref=file',resolveImage:ref=>'/report?ref=file&asset='+encodeURIComponent(ref)});
 assert.deepEqual(f.calls.map(x=>x.path),['/report?ref=file','/report?ref=file&asset=img%2Fa.png']);
 const dialog=f.document.querySelector('dialog'),frame=dialog.querySelector('iframe');
 assert.equal((frame.srcdoc.match(/data:image\/png;base64/g)||[]).length,2);assert.doesNotMatch(frame.srcdoc,/example\.com/);
 assert.equal(dialog.querySelector('[download]').getAttribute('href'),'/report?ref=file&download=1');
 dialog.querySelector('.attachment-preview-toolbar button').click();assert.equal(dialog.querySelector('code').textContent,raw);f.dom.window.close();
});

test('a static browser can read the Markdown body of an exported report without running its renderer',async()=>{
 const html='<article id="report"></article><script>const content = "# 결과"; document.getElementById("report").innerHTML=marked.parse(content);</script>';
 const f=fixture(()=>textResponse(html));await f.viewer.open('room',{filename:'report.html'});
 const frame=f.document.querySelector('iframe');
 assert.match(frame.srcdoc,/<h1>결과<\/h1>/);assert.doesNotMatch(frame.srcdoc,/<script/);assert.equal(frame.getAttribute('sandbox'),'');f.dom.window.close();
});
