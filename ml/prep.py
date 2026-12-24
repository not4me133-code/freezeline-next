import json,numpy as np
from train import load,qc
out={}
for x in load():
    if x['set']!='test': continue
    y,w=qc(x)
    if w or np.isfinite(y).sum()<400: continue
    out[x['id']]=[None if not np.isfinite(v) else round(float(v),2) for v in y]
json.dump(out,open('qc.json','w'))
