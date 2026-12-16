# SPIKE-ONLY. Per-operation statement distribution from a SPIKE_COUNT_FILE (JSON lines).
import json,sys,collections,statistics as st
rows=[json.loads(l) for l in open(sys.argv[1])]
by=collections.defaultdict(list)
for r in rows: by[r['op']].append(r)
def pct(xs,f): xs=sorted(xs); return xs[min(len(xs)-1,int(len(xs)*f))]
allc=[r['stmts'] for r in rows if r['op']!='startup']
print('records',len(rows),'ops',len(allc),'kinds',len(by)-1)
bins=[1,2,5,10,20,50,100,200,500,1000,10**9]
h=collections.Counter()
for c in allc:
  for b in bins:
    if c<=b: h[b]+=1; break
print('hist', [(b,h[b]) for b in bins])
print('overall p50',pct(allc,.5),'p90',pct(allc,.9),'p99',pct(allc,.99),'max',max(allc))
out=[]
for k,v in by.items():
  c=[r['stmts'] for r in v]; f=[r['fnCalls'] for r in v]
  mx=max(v,key=lambda r:r['stmts'])
  out.append((max(c),k,len(v),pct(c,.5),pct(c,.95),max(f),mx['top'][:2]))
out.sort(reverse=True)
for o in out[:45]: print(o[0],o[1],'n=',o[2],'p50=',o[3],'p95=',o[4],'maxFn=',o[5], [ (t[0][:60],t[1]) for t in o[6]])
