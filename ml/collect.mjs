// node collect.mjs : picks stations, then saves hourly sensor + day-ahead forecast per station
import fs from 'node:fs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let seed=7;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32};
const ST='CO CT IA ID IL IN MD ME MN MT NE NH NM NV NY OH OR PA VT WY UT'.split(' ');
const km=(a,b)=>Math.hypot((a.lat-b.lat)*111,(a.lon-b.lon)*111*Math.cos(a.lat*Math.PI/180));
let sel;try{sel=JSON.parse(fs.readFileSync('sel.json'))}catch{
 const pool=[];for(const n of ST){const r=await fetch(`https://mesonet.agron.iastate.edu/api/1/currents.json?network=${n}_RWIS`);const a=(await r.json()).data.filter(x=>x.tsf0!=null&&x.tmpf!=null&&Date.now()-Date.parse(x.utc_valid)<6*3600e3&&Math.abs(x.tsf0-x.tmpf)<35);a.sort((p,q)=>p.station<q.station?-1:1);for(let i=a.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[a[i],a[j]]=[a[j],a[i]]}pool.push(a.map(x=>({id:x.station,net:n,name:x.name,lat:+x.lat.toFixed(4),lon:+x.lon.toFixed(4)})))}
 sel=[];for(const a of pool){const te=a.slice(0,4);const tr=a.slice(4).filter(x=>te.every(y=>km(x,y)>15)).slice(0,6);sel.push(...te.map(x=>({...x,set:'test'})),...tr.map(x=>({...x,set:'train'})))}
 fs.writeFileSync('sel.json',JSON.stringify(sel))}
console.log(sel.filter(x=>x.set==='train').length,'train',sel.filter(x=>x.set==='test').length,'test');
const V=['temperature_2m','soil_temperature_0cm','dew_point_2m','precipitation','weather_code','shortwave_radiation','cloud_cover','wind_speed_10m'];
const W={train:['2024-12-01','2025-03-15'],test:['2025-12-01','2026-03-15']};
fs.mkdirSync('d',{recursive:true});const one=async s=>{const f=`d/${s.id}.json`;if(fs.existsSync(f))return;const [a,b]=W[s.set];
 const om=async()=>{const r=await fetch(`https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${s.lat}&longitude=${s.lon}&start_date=${a}&end_date=${b}&hourly=${V.map(v=>v+'_previous_day1')}&timeformat=unixtime`,{signal:AbortSignal.timeout(60000)});if(!r.ok)throw new Error('om '+r.status+(await r.text()).slice(0,120));return(await r.json())};
 const rw=async()=>{const r=await fetch(`https://mesonet.agron.iastate.edu/cgi-bin/request/rwis.py?network=${s.net}_RWIS&stations=${s.id}&src=atmos&vars=tmpf,tfs0,tfs0_text&sts=${a}T00:00Z&ets=${b}T23:59Z&tz=UTC&delim=comma&what=txt&gis=no`,{signal:AbortSignal.timeout(100000)});if(!r.ok)throw new Error('iem '+r.status);return r.text()};
 const [o,t]=await Promise.all([om(),rw()]);const h=o.hourly.time,i0=h[0];const best=h.map(()=>null);
 for(const l of t.split('\n').slice(1)){const p=l.split(',');if(p.length<5||p[3]==='')continue;const ts=Date.parse(p[1].replace(' ','T')+'Z')/1000;const k=Math.round((ts-i0)/3600),d=Math.abs(ts-i0-k*3600);if(k<0||k>=h.length||d>900||!(Math.abs(+p[3])<150))continue;if(!best[k]||d<best[k][0])best[k]=[d,+(+p[3]).toFixed(1),p[2]===''?null:+(+p[2]).toFixed(1),p[4]||'']}
 fs.writeFileSync(f,JSON.stringify({s,elev:o.elevation,t0:i0,fx:Object.fromEntries(V.map(v=>[v,o.hourly[v+'_previous_day1']])),ob:best.map(x=>x&&x.slice(1))}))};
let k=0,ok=0,bad=0;const T=Date.now();const work=async()=>{while(k<sel.length){const s=sel[k++];for(let a=0;a<3;a++)try{await one(s);ok++;break}catch(e){if(a===2){bad++;console.log(s.id,e.message)}await sleep(4000*(a+1))}if(ok%20===0)console.log(ok,'done',((Date.now()-T)/1000|0)+'s')}};
await Promise.all([1,2,3,4,5].map(work));console.log('finished',ok,'bad',bad,((Date.now()-T)/1000|0)+'s');
