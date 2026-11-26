// False-positive check: runs the analyzer over every .csm/.udc shipped with ESP.
//   node test/corpus.js . ~/ESP129/EngSketchPad [examplesPerGroup]
const fs=require('fs'),path=require('path');
const {analyze}=require(path.resolve(process.argv[2]||'.','src/analyzer.js'));
const root=process.argv[3];
const files=require('child_process').execSync(`find "${root}" \\( -name '*.csm' -o -name '*.udc' \\) -type f`).toString().trim().split('\n');
const byMsg=new Map(); let total=0, withDiag=0;
for (const f of files){
  const text=fs.readFileSync(f,'latin1');
  const dir=path.dirname(f);
  const resolveUdc=(p)=>{ let rel=p.replace(/^\$\$\//,'').replace(/^\$\//,'').replace(/^\//,'');
    const cands=p.startsWith('$$/')?[path.join(root,'udc',rel+'.udc')]:[path.join(dir,rel+'.udc'),path.join(dir,rel)];
    for(const c of cands) if(fs.existsSync(c)) return fs.readFileSync(c,'latin1'); return null;};
  const {diagnostics}=analyze(text,{isUdc:f.endsWith('.udc'),resolveUdc});
  const ds=diagnostics.filter(d=>d.severity!=='info');
  if(ds.length) withDiag++;
  for(const d of ds){ total++; const key=d.severity+' '+d.message.replace(/'[^']*'/g,"'X'").replace(/line \d+/,'line N').replace(/has \d+/,'has N'); 
    if(!byMsg.has(key)) byMsg.set(key,[]); byMsg.get(key).push(`${path.relative(root,f)}:${d.line+1}  ${d.message}`);}
}
console.log(`${files.length} files, ${withDiag} with findings, ${total} findings`);
for (const [k,v] of [...byMsg].sort((a,b)=>b[1].length-a[1].length)) { console.log(`\n[${v.length}] ${k}`); for (const x of v.slice(0,+process.argv[4]||4)) console.log('   ',x); }
