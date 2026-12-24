import json,glob,sys,numpy as np
rng=np.random.default_rng(3)
def load():
    out=[]
    for f in sorted(glob.glob('d/*.json')):
        x=json.load(open(f));F={k:np.array([np.nan if v is None else v for v in a],float) for k,a in x['fx'].items()}
        n=len(x['ob']);s=np.full(n,np.nan);a=np.full(n,np.nan);c=np.array(['']*n,dtype=object)
        for i,o in enumerate(x['ob']):
            if o: s[i]=(o[0]-32)/1.8; a[i]=np.nan if o[1] is None else (o[1]-32)/1.8; c[i]=o[2] or ''
        out.append(dict(id=x['s']['id'],net=x['s']['net'],set=x['s']['set'],lat=x['s']['lat'],lon=x['s']['lon'],name=x['s']['name'],F=F,s=s,a=a,c=c,t0=x['t0']))
    return out
def qc(st):
    # Sensor checks use only the sensor's own air reading, never a forecast or a model.
    s,a=st['s'].copy(),st['a']; why=None
    ok=np.isfinite(s)&np.isfinite(a)
    if ok.sum()<600: return s*np.nan,'too few readings'
    d=s-a; night=ok&(st['F']['shortwave_radiation']<1)
    if night.sum()<200: return s*np.nan,'too few night readings'
    if abs(np.median(d[night]))>5: return s*np.nan,'road %.1fC off its own air at night'%np.median(d[night])
    if np.corrcoef(s[ok],a[ok])[0,1]<.8: return s*np.nan,'road does not follow air'
    s[~ok]=np.nan; s[np.abs(d)>25]=np.nan
    run=1 # stuck: the same number 12 h in a row
    for i in range(1,len(s)+1):
        if i<len(s) and np.isfinite(s[i]) and s[i]==s[i-1]: run+=1
        else:
            if run>=12: s[i-run:i]=np.nan
            run=1
    return s,None
def back(x,k,fn=np.mean):
    out=np.full(len(x),np.nan)
    for i in range(k-1,len(x)): out[i]=fn(x[i-k+1:i+1])
    return out
NAMES=['air','air3','air6','air12','dep','wind','cloud','sun','sun3','sun6','rain3','rain12','wetnow']
def feats(F):
    A,D,W,C,R,P=[F[k] for k in('temperature_2m','dew_point_2m','wind_speed_10m','cloud_cover','shortwave_radiation','precipitation')]
    P=np.nan_to_num(P)
    return np.stack([A/10,(back(A,3)-A)/3,(back(A,6)-A)/4,(back(A,12)-A)/5,(A-D)/5,np.sqrt(np.maximum(W,0))/4,C/100,R/300,back(R,3)/300,back(R,6)/300,np.minimum(back(P,3,np.sum),6)/3,np.minimum(back(P,12,np.sum),12)/6,(P>=.1)*1.],1)
if __name__=='__main__':
    S=load();drop=[]
    for x in S:
        x['y'],w=qc(x)
        if w: drop.append((x['id'],x['set'],w))
        x['X']=feats(x['F'])
    print('dropped',len(drop),drop)
    S=[x for x in S if np.isfinite(x['y']).sum()>=400]
    tr=[x for x in S if x['set']=='train'];te=[x for x in S if x['set']=='test'];print(len(tr),'train',len(te),'test stations')
    rng.shuffle(tr);va=tr[:14];tr=tr[14:]
    def stack(L):
        X,Y,W=[],[],[]
        for x in L:
            m=np.isfinite(x['y'])&np.isfinite(x['X']).all(1);y=x['y'][m]
            X.append(x['X'][m]);Y.append(y-x['F']['temperature_2m'][m]);near=np.exp(-(y/7)**2) # care most near freezing
            W.append((.35+near)/m.sum())
        X=np.concatenate(X);Y=np.concatenate(Y);W=np.concatenate(W);return X.astype(np.float32),Y.astype(np.float32),(W/W.mean()).astype(np.float32)
    X,Y,W=stack(tr);Xv,Yv,Wv=stack(va);mu,sd=X.mean(0),X.std(0);Z=(X-mu)/sd;Zv=(Xv-mu)/sd
    H=[20,12];dims=[Z.shape[1]]+H+[1]
    P=[];
    for i,o in zip(dims,dims[1:]): P+= [rng.normal(0,np.sqrt(1/i),(i,o)).astype(np.float32),np.zeros(o,np.float32)]
    def fwd(z,P,keep=False):
        a=z;c=[z]
        for k in range(0,len(P),2):
            a=a@P[k]+P[k+1]
            if k<len(P)-2: a=np.tanh(a)
            c.append(a)
        return (a[:,0],c) if keep else a[:,0]
    M=[np.zeros_like(p) for p in P];V=[np.zeros_like(p) for p in P];step=0;best=(9e9,None)
    wm=lambda e,w:float((np.abs(e)*w).sum()/w.sum())
    for ep in range(26):
        lr=.004*.5*(1+np.cos(np.pi*ep/26))+1e-5;o=rng.permutation(len(Z))
        for b in range(0,len(o),512):
            j=o[b:b+512];p,c=fwd(Z[j],P,True);e=p-Y[j];g=np.clip(e,-2,2)*W[j]/len(j);d=g[:,None];G=[None]*len(P)
            for k in range(len(P)-2,-1,-2):
                G[k]=c[k//2].T@d+1e-5*P[k];G[k+1]=d.sum(0)
                if k: d=(d@P[k].T)*(1-c[k//2]**2)
            step+=1
            for i in range(len(P)):
                M[i]=.9*M[i]+.1*G[i];V[i]=.999*V[i]+.001*G[i]**2;P[i]=P[i]-lr*(M[i]/(1-.9**step))/(np.sqrt(V[i]/(1-.999**step))+1e-8)
        v=wm(fwd(Zv,P)-Yv,Wv)
        if v<best[0]: best=(v,[p.copy() for p in P])
        if ep%5==0 or ep==25: print('epoch',ep,'train',round(wm(fwd(Z,P)-Y,W),3),'val',round(v,3),'air-only val',round(wm(-Yv,Wv),3))
    P=best[1]
    json.dump(dict(names=NAMES,mu=[round(float(v),4) for v in mu],sd=[round(float(v),4) for v in sd],layers=[[np.round(P[k],4).tolist(),np.round(P[k+1],4).tolist()] for k in range(0,len(P),2)]),open('model.json','w'),separators=(',',':'))
    import pickle;pickle.dump((P,mu,sd),open('m.pkl','wb'))
