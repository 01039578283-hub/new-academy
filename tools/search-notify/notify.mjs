/** Run once after a verified production release. The public key is not a secret. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const config=JSON.parse(fs.readFileSync(path.join(root,'tools/search-notify/config.json'),'utf8'));
const args=Object.fromEntries(process.argv.slice(2).filter(a=>a.startsWith('--')&&a.includes('=')).map(a=>{const i=a.indexOf('=');return[a.slice(2,i),a.slice(i+1)]}));
const git=(...a)=>{const r=spawnSync('git',['--no-optional-locks','-C',root,...a],{encoding:'utf8'});if(r.status!==0)throw Error(r.stderr);return r.stdout.trim()};
const head=git('rev-parse',args.head||'HEAD');
const base=git('rev-parse',args.base||config.baselineCommit);
if(!/^[0-9a-f]{40}$/.test(head)||!/^[0-9a-f]{40}$/.test(base))throw Error('Expected reviewed commit hashes');
if(git('merge-base','--is-ancestor',config.baselineCommit,base)!=='')throw Error('Base predates notification setup');
const files=git('diff','--name-only','--diff-filter=AM','-z',base,head,'--','*.html').split('\0').filter(f=>f&&!f.startsWith('assets/'));
const encode=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
const urlFor=f=>'https://'+config.host+'/'+(f==='index.html'?'':f.replace(/index\.html$/,'').split('/').map(encode).join('/'));
const changed=new Set(files.map(urlFor));
const selected=args.urls?JSON.parse(fs.readFileSync(args.urls,'utf8').replace(/^\uFEFF/,'')):Array.from(changed).slice(0,config.maxBatch);
const urls=[...new Set(selected.map(u=>new URL(u).href))];
if(urls.length>config.maxBatch)throw Error('This tool is limited to '+config.maxBatch+' meaningful changed pages per release');
for(const u of urls)if(!changed.has(u)||new URL(u).host!==config.host)throw Error('URL was not changed in the reviewed release: '+u);
const report={head,base,host:config.host,changedPages:changed.size,selectedPages:urls.length,urls,sent:false,indexingConfirmed:false};
if(process.argv.includes('--send')&&urls.length){
 if(!args.base||!args.receipt)throw Error('Sending requires the previous production --base and a per-release --receipt file');
 if(fs.existsSync(args.receipt)){
  const previous=JSON.parse(fs.readFileSync(args.receipt,'utf8'));
  if(previous.head===head&&previous.sent){console.log(JSON.stringify({...previous,alreadyNotified:true},null,2));process.exit(0)}
 }
 if(git('rev-parse','HEAD')!==head||git('status','--porcelain=v1'))throw Error('Reviewed worktree must be clean at the deployed head');
 const key=config.keyFile.replace(/\.txt$/,'');
 const verification=await fetch('https://'+config.host+'/'+config.keyFile);
 if(verification.status!==200||(await verification.text()).trim()!==key)throw Error('Production verification key is not ready');
 for(const u of urls){const r=await fetch(u);if(r.status!==200)throw Error('Changed page unavailable '+u);const body=await r.text();if(!/<main\b/i.test(body)||/name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(body))throw Error('Changed page is not eligible '+u)}
 const r=await fetch(config.endpoint,{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({host:config.host,key,keyLocation:'https://'+config.host+'/'+config.keyFile,urlList:urls})});
 report.httpStatus=r.status;report.response=await r.text();report.sent=r.status===200||r.status===202;
 if(!report.sent)throw Error('IndexNow did not accept the notification: '+r.status+' '+report.response);
}
if(args.receipt)fs.writeFileSync(args.receipt,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
