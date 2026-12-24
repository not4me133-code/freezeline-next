import json,re,numpy as np,pickle
from train import load,qc,feats,back
rng=np.random.default_rng(5);ICE=re.compile('ice|snow|frost|slush',re.I);DRY=re.compile('^(dry|wet|moist|trace moisture)',re.I)
P,mu,sd=pickle.load(open('m.pkl','rb'))
def road(F):
    a=np.clip((feats(F)-mu)/sd,-4,4)
    for k in range(0,len(P),2):
        a=a@P[k]+P[k+1]
        if k<len(P)-2:a=np.tanh(a)
    return a[:,0]+F['temperature_2m']
SN=[71,73,75,77,85,86];FZ=[56,57,66,67]
def ifeats(F,r):
    A,D=F['temperature_2m'],F['dew_point_2m'];p=np.nan_to_num(F['precipitation']);c=np.nan_to_num(F['weather_code'],nan=0);sn=p*np.isin(c,SN);fz=p*np.isin(c,FZ)
    su=lambda x,k:back(x,k,np.sum);l=lambda x:np.log1p(x*4)
    since=np.full(len(p),24.)
    k=24.
    for i in range(len(p)): k=0. if p[i]>=.1 else min(24.,k+1); since[i]=k
    return np.stack([r/5,np.tanh(r/1.5),A/8,(D-r)/3,l(su(p,3)),l(su(p,12)),l(su(p,24)),l(su(sn,3)),l(su(sn,12)),l(su(sn,24)),l(su(sn,48)),l(su(sn,72)),l(su(p,48)),back(r,24,np.mean)/5,since/12,back(r,6,np.min)/5,back(r,12,np.max)/5,np.nan_to_num(F['shortwave_radiation'])/300,back(np.nan_to_num(F['shortwave_radiation']),6)/300,F['cloud_cover']/100,np.sqrt(np.maximum(F['wind_speed_10m'],0))/4],1)
rows=[];bad=[]
for x in load():
    y,w=qc(x)
    if w: continue
    lab=np.full(len(y),np.nan)
    for i,c in enumerate(x['c']):
        if not c or not np.isfinite(y[i]): continue
        if ICE.search(c): lab[i]=1 if y[i]<=1 else np.nan
        elif DRY.match(c): lab[i]=0
    ic=np.array([bool(ICE.search(c)) if c else False for c in x['c']])&np.isfinite(y)
    warm=(ic&(y>3)).sum()/max(1,ic.sum()); share=np.nanmean(lab) if np.isfinite(lab).sum() else np.nan
    if np.isfinite(lab).sum()<400 or share>.6 or (ic.sum()>30 and warm>.1): bad.append((x['id'],x['set'],round(float(share),2),round(float(warm),2)));continue
    # a surface sensor that has never once reported ice or snow in a freezing, snowy winter can't be used to score ice
    r=road(x['F']);rows.append(dict(id=x['id'],net=x['net'],set=x['set'],lab=lab,r=r,X=ifeats(x['F'],r),y=y))
print('dropped for ice labels',len(bad),bad[:40])
json.dump({x['id']:[None if not np.isfinite(v) else int(v) for v in x['lab']] for x in rows},open('lab.json','w'))
tr=[x for x in rows if x['set']=='train'];te=[x for x in rows if x['set']=='test']
for n,s in(('train',tr),('test',te)): print(n,len(s),'stations; labelled hours',sum(np.isfinite(x['lab']).sum() for x in s),'ice hours',int(sum(np.nansum(x['lab']) for x in s)),'stations with ice',sum(np.nansum(x['lab'])>0 for x in s))
rng.shuffle(tr);va=tr[:12];tn=tr[12:]
def st(L):
    X=[];Y=[]
    for x in L:
        m=np.isfinite(x['lab'])&np.isfinite(x['X']).all(1);X.append(x['X'][m]);Y.append(x['lab'][m])
    return np.concatenate(X).astype(np.float32),np.concatenate(Y).astype(np.float32)
X,Y=st(tn);Xv,Yv=st(va);Xt,Yt=st(te);m,s=X.mean(0),np.maximum(X.std(0),1e-3);z=lambda q:np.clip((q-m)/s,-4,4)
Z,Zv,Zt=z(X),z(Xv),z(Xt);D=[Z.shape[1],16,8,1];Q=[]
for i,o in zip(D,D[1:]): Q+=[rng.normal(0,np.sqrt(1/i),(i,o)).astype(np.float32),np.zeros(o,np.float32)]
Q[-1][:]=np.log(Y.mean()/(1-Y.mean()))
def fw(a,Q,keep=False):
    c=[a]
    for k in range(0,len(Q),2):
        a=a@Q[k]+Q[k+1]
        if k<len(Q)-2:a=np.tanh(a)
        c.append(a)
    p=1/(1+np.exp(-a[:,0]));return (p,c) if keep else p
def auc(p,y):
    o=np.argsort(p);r=np.empty(len(p));r[o]=np.arange(1,len(p)+1);n=y.sum();return (r[y==1].sum()-n*(n+1)/2)/(n*(len(y)-n))
ll=lambda p,y:float(-np.mean(y*np.log(p+1e-7)+(1-y)*np.log(1-p+1e-7)))
M=[0*q for q in Q];V=[0*q for q in Q];t=0;best=(9,None)
for ep in range(16):
    lr=.003*.5*(1+np.cos(np.pi*ep/16))+1e-5;o=rng.permutation(len(Z))
    for b in range(0,len(o),512):
        j=o[b:b+512];p,c=fw(Z[j],Q,True);d=((p-Y[j])/len(j))[:,None];G=[None]*len(Q)
        for k in range(len(Q)-2,-1,-2):
            G[k]=c[k//2].T@d+3e-5*Q[k];G[k+1]=d.sum(0)
            if k:d=(d@Q[k].T)*(1-c[k//2]**2)
        t+=1
        for i in range(len(Q)):
            M[i]=.9*M[i]+.1*G[i];V[i]=.999*V[i]+.001*G[i]**2;Q[i]=Q[i]-lr*(M[i]/(1-.9**t))/(np.sqrt(V[i]/(1-.999**t))+1e-8)
    v=ll(fw(Zv,Q),Yv)
    if v<best[0]:best=(v,[q.copy() for q in Q])
Q=best[1];pt=fw(Zt,Q);pv=fw(Zv,Q)
print('val logloss',round(best[0],4),'AUC val',round(auc(pv,Yv),4),'AUC test',round(auc(pt,Yt),4),'base rate test',round(float(Yt.mean()),4))
print('calibration on test (said -> happened, hours)');
for a,b in zip([0,.02,.05,.1,.2,.35,.5,.7],[.02,.05,.1,.2,.35,.5,.7,1.01]):
    k=(pt>=a)&(pt<b);print(f'  {pt[k].mean():.2f} -> {Yt[k].mean():.2f}  ({k.sum()})')
pickle.dump((Q,m,s),open('ice.pkl','wb'))
# compare with the rules at the same number of false flags; thresholds picked on validation roads only
def at(p,y,thr): return (p[y==1]>=thr).mean(),(p[y==0]>=thr).mean(),y[p>=thr].mean(),y[p<thr].mean()
allp,ally=fw(z(st(tr)[0]),Q),st(tr)[1]
for name,fa in(('old rules false-flag rate',.181),('fewer',.12),('red',.034)):
    thr=np.quantile(pv[Yv==0],1-fa);r=at(pt,Yt,thr);print(f'{name}: thr {thr:.3f} test caught {r[0]*100:.1f}% flagged-dry {r[1]*100:.1f}% ice|flag {r[2]*100:.1f}% ice|not {r[3]*100:.2f}%')
for thr in(.05,.08,.1,.15,.2,.3,.4,.5): r=at(pt,Yt,thr);print(f'thr {thr}: caught {r[0]*100:.1f}% flagged-dry {r[1]*100:.1f}% ice|flag {r[2]*100:.1f}% ice|not {r[3]*100:.2f}%')
import base64
road_m=json.load(open('model.json'))
R4=lambda a:np.round(np.asarray(a,float),4).tolist()
json.dump(dict(road=dict(mu=road_m['mu'],sd=road_m['sd'],layers=road_m['layers']),ice=dict(mu=R4(m),sd=R4(s),layers=[[R4(Q[k]),R4(Q[k+1])] for k in range(0,len(Q),2)])),open('both.json','w'),separators=(',',':'))
