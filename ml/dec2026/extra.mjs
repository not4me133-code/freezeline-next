import fs from 'node:fs';import {pathToFileURL} from 'node:url';const R=pathToFileURL(process.argv[2]).href;
const {roadTemps,iceChance}=await import(R+'/js/road.js');const {scoreHour}=await import(R+'/js/risk.js');
const lab=JSON.parse(fs.readFileSync('lab.json')),qc=JSON.parse(fs.readFileSync('qc.json'));
const tz=(n,lon)=>({CO:'America/Denver',UT:'America/Denver',WY:'America/Denver',MT:'America/Denver',NM:'America/Denver',ID:lon<-115?'America/Boise':'America/Denver',NV:'America/Los_Angeles',OR:'America/Los_Angeles',WA:'America/Los_Angeles',IA:'America/Chicago',IL:'America/Chicago',MN:'America/Chicago',WI:'America/Chicago',MO:'America/Chicago',NE:lon<-101?'America/Denver':'America/Chicago'}[n]||'America/New_York');
const S0=Date.UTC(2026,11,1)/1000;const riv={model:[0,0,0,0],A:[0,0,0,0],B:[0,0,0,0]};
let m={n:0,w3:0,nn:0,nw3:0,e:0,ne:0};const M={iceWarn:0,iceMiss:0,noWarn:0,noOk:0,red:0,redIce:0};const per=[];let badTz=0;
for(const f of fs.readdirSync('d')){const x=JSON.parse(fs.readFileSync('d/'+f)),id=x.s.id,F=x.fx;if(!qc[id]&&!lab[id])continue;const soil=JSON.parse(fs.readFileSync('soil/'+f));const road=roadTemps(F),ice=iceChance(F,road);const p={air:F.temperature_2m,soil,dew:F.dew_point_2m,precip:F.precipitation,code:F.weather_code,road,ice};const z=new Intl.DateTimeFormat('en-US',{timeZone:tz(x.s.net,x.s.lon),hour:'numeric',hourCycle:'h23'}),zd=new Intl.DateTimeFormat('en-US',{timeZone:tz(x.s.net,x.s.lon),month:'short',day:'numeric'});
 const mine=[];for(let i=0;i<road.length;i++){const t=x.t0+i*3600;if(t<S0)continue;const seven=+z.format(new Date(t*1000))===7;
  const l=lab[id]?.[i];if(l!=null&&ice[i]!=null&&soil[i]!=null){const a=scoreHour(p,i).level,air=F.temperature_2m[i]<=0;let pr=0;for(let k=Math.max(0,i-11);k<=i;k++)pr+=F.precipitation[k]||0;for(const [k,w] of [['model',a>0],['A',air],['B',air&&pr>=.1]])riv[k][l*2+(w?1:0)]++;
   if(seven){if(l)a?M.iceWarn++:M.iceMiss++;else a?M.noWarn++:M.noOk++;if(a===2){M.red++;M.redIce+=l}}}
  const q=qc[id]?.[i];if(seven&&q!=null&&road[i]!=null){const d=Math.abs(road[i]-q)*1.8;m.n++;m.e+=d;m.w3+=d<=3;if(q>=-5&&q<=5){m.nn++;m.ne+=d;m.nw3+=d<=3}mine.push([zd.format(new Date(t*1000)),+(q*1.8+32).toFixed(1),+(road[i]*1.8+32).toFixed(1),l??null,scoreHour(p,i).level])}}
 if(mine.length>=15)per.push({id,net:x.s.net,name:x.s.name,n:mine.length,w3:mine.filter(a=>Math.abs(a[1]-a[2])<=3).length,ice:mine.filter(a=>a[3]===1).length,mine})}
const pc=x=>(100*x).toFixed(1)+'%';for(const [k,v] of Object.entries(riv))console.log(k.padEnd(6),'ice hours warned',pc(v[3]/(v[2]+v[3])),'| no-ice hours warned',pc(v[1]/(v[0]+v[1])),'| right when it warns',pc(v[3]/(v[3]+v[1])),'| n',v.join(','));
console.log('7AM temp: mornings',m.n,'within 3F',m.w3,pc(m.w3/m.n),'avg miss',(m.e/m.n).toFixed(2),'| near freezing',m.nn,m.nw3,pc(m.nw3/m.nn),(m.ne/m.nn).toFixed(2));console.log('7AM ice:',JSON.stringify(M),'roads',per.length);
fs.writeFileSync('mornings.json',JSON.stringify(per));
