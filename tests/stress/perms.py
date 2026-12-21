import re,glob,json,os
out={}
for f in glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../api/Features/**/*.cs'),recursive=True):
    s=open(f).read()
    groups={m.group(1):m.group(2) for m in re.finditer(r'var (\w+)\s*=\s*app\.MapGroup\("([^"]+)"\)',s)}
    meth={}
    for m in re.finditer(r'public async Task[^\n]*?\s(\w+Async)\(',s):
        body=s[m.end():m.end()+1500]
        r=re.search(r'(RequireAny\(([^)]*)\)|Require\("([\w.]+)"\)|Can\("([\w.]+)"\))',body)
        if r:
            if r.group(2): meth[m.group(1)]=('any',re.findall(r'"([\w.]+)"',r.group(2)))
            else: meth[m.group(1)]=('one',[r.group(3) or r.group(4)])
    for m in re.finditer(r'(\w+)\.Map(Post|Put)\("([^"]*)"(.{0,400}?)\b\w+\.(\w+Async)\(',s,re.S):
        v,verb,p,_,call=m.groups()
        path=groups.get(v,'?')+p
        path=re.sub(r':\w+\}','}',path)
        out[f'{verb.upper()} {path}']=meth.get(call)
json.dump(out,open(os.environ.get('OUT','out')+'/perms.json','w'),indent=1)
print(len(out), sum(1 for v in out.values() if v))
for k,v in sorted(out.items()):
    if not v: print('no perm found:',k)
