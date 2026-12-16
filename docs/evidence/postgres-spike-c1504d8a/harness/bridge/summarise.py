# SPIKE-ONLY. Prints the means from a bench.mjs result file.
import json,sys
d=json.load(open(sys.argv[1])); print(d['server'], d['node'], d.get('loadavg'))
for r in d['results']:
    if 'bridgeOnly' in r: print('null', r['bridgeOnly']); continue
    print(r['target'], 'aS1',r['asyncSelect1']['mean'],'aCh',r['asyncChild']['mean'],'sS1',r['syncSelect1']['mean'],'sCh',r['syncChild']['mean'],'sChP99',r['syncChild']['p99'],'pS1',r['syncSelect1Porsager']['mean'],'pCh',r['syncChildPorsager']['mean'])
    print('   walk',r['walk'],'cte',r['cte']['mean'],'ingest',r['ingest'])
