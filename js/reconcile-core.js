/* 排班打卡对账:解析打卡文件 + 逐日对账计算(纯函数,不碰画面和资料库)
   规则依据「排班打卡对账_HRMS迁移规格.md」,照原本的网页工具原样搬过来,不要自行更改规则。 */

/* ==== core: parsing + reconciliation (shared by page and tests) ==== */
const SHIFTS={
  A:{wd:[["10:00","14:00"],["17:00","21:00"]],we:[["10:00","14:00"],["16:30","22:00"]]},
  B:{wd:[["11:00","15:00"],["18:00","22:00"]],we:[["11:00","15:00"],["16:30","22:00"]]},
  C1:{wd:[["10:00","14:00"],["16:30","22:00"]],we:[["10:00","14:00"],["16:30","22:00"]]},
  C2:{wd:[["12:30","22:00"]],we:[["12:30","22:00"]]},
  F:{wd:[["10:00","15:00"],["17:00","22:00"]],we:[["10:00","15:00"],["17:00","22:00"]]},
  FD:{wd:[["10:00","15:00"],["17:00","22:00"]],we:[["10:00","15:00"],["17:00","22:00"]]},
  "½":{wd:[["17:00","22:00"]],we:[["17:00","22:00"]]},
  "½6":{wd:[["18:00","22:00"]],we:[["18:00","22:00"]]} // 半天班(6点开始):18:00–22:00,打 2 次卡 // 半天班:只上 17:00–22:00,打 2 次卡(Jolee 指定,原工具是「自行核对」)
};
const OFF=["O","AL","UL","MC","PH"];
const CODES=["A","B","C1","C2","F","FD","O","AL","UL","MC","½","½6","PH"];
const toMin=s=>{const m=/^(\d{1,2}):(\d{2})/.exec(String(s).trim());return m?+m[1]*60+ +m[2]:null};
const fmtMin=n=>String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
function lateDeduct(min){if(min<=5)return 0;if(min<=10)return 10;if(min<=20)return 20;if(min<=30)return 30;if(min<=59)return 50;return 100}
const isTime=s=>/^\d{1,2}:\d{2}$/.test(String(s).trim());

function parseWorkbook(XLSX,wb){
  const rowsOf=n=>XLSX.utils.sheet_to_json(wb.Sheets[n],{header:1,raw:false,defval:""});
  if(wb.SheetNames.includes("Attendance Logs")){
    const rows=rowsOf("Attendance Logs");let y=0,mo=0;
    for(const r of rows){const m=/(\d{4})-(\d{2})-\d{2}\s*~/.exec(r.join(" "));if(m){y=+m[1];mo=+m[2];break}}
    const people={};
    for(let i=0;i<rows.length;i++){const r=rows[i];
      if(String(r[0]).trim()==="ID"&&String(r[9]).trim()==="Name"){
        let name=String(r[11]).trim();if(people[name])name+=" #"+String(r[2]).trim();const days=rows[i+1]||[],pr=rows[i+3]||[];const rec={};
        days.forEach((d,j)=>{const dn=parseInt(d);if(!dn)return;
          const t=String(pr[j]||"").split(/\n|\r/).map(s=>s.trim()).filter(Boolean);
          if(t.length)rec[dn]={t,slots:null}});
        people[name]=rec;i+=3}}
    return{format:"FIRST ONE 打卡机",year:y,month:mo,people}
  }
  for(const n of wb.SheetNames){const rows=rowsOf(n);
    if(!rows.some(r=>r.some(c=>/^Name:/.test(String(c).trim()))))continue;
    let y=0,mo=0,cur=null;const people={};
    const take=(d,s)=>{const m=/^(\d{2})\.(\d{2})$/.exec(String(d).trim());if(!m||!cur)return;
      const slots=s.map(v=>String(v||"").trim());const t=slots.filter(Boolean);
      if(t.length)people[cur][+m[2]]={t,slots}};
    for(const r of rows){
      const nc=r.find(c=>/^Name:/.test(String(c).trim()));
      if(nc){cur=String(nc).trim().slice(5).trim();const ic=r.find(c=>/^ID:/.test(String(c).trim()));if(people[cur])cur+=" #"+(ic?String(ic).trim().slice(3).trim():Object.keys(people).length);people[cur]={};
        const dc=r.find(c=>/^Date:/.test(String(c).trim()));
        const m=dc&&/(\d{2})\.(\d{2})\.\d{2}/.exec(dc);if(m){y=2000+ +m[1];mo=+m[2]}continue}
      take(r[0],r.slice(2,8));take(r[8],r.slice(10,16))}
    return{format:"CS FIRST ONE 打卡机",year:y,month:mo,people}}
  return null
}


/* FeedMe back-office table, copied and pasted as text */
function parseFeedme(text){
  const toks=String(text).split(/\t|\r?\n/).map(s=>s.trim()).filter(Boolean);
  const DT=/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?$/i,DUR=/^(\d+\s*h\s*)?\d+\s*m$|^\d+\s*h$/i,HDR=/^(name|clock in|clock out|hour\/minute)$/i;
  let cur=null,pend=null;const pairs={};
  const add=(a,b)=>{if(cur)(pairs[cur]=pairs[cur]||[]).push([a,b])};
  for(const t of toks){
    const m=DT.exec(t);
    if(m){let hr=+m[4];const ap=(m[6]||"").toLowerCase().replace(/\./g,"");if(ap==="pm"&&hr<12)hr+=12;if(ap==="am"&&hr===12)hr=0;
      const v={k:m[1]+"-"+m[2],d:+m[3],t:String(hr).padStart(2,"0")+":"+m[5]};
      if(!pend)pend=v;else{add(pend,v);pend=null}continue}
    if(/^-+$/.test(t)||DUR.test(t)||/^total/i.test(t)){if(pend){add(pend,null);pend=null}continue}
    if(HDR.test(t))continue;
    if(pend){add(pend,null);pend=null}
    cur=t.replace(/^[\^⌃˄]\s*/,"").trim()||cur}
  if(pend)add(pend,null);
  const cnt={};Object.values(pairs).flat().forEach(([a])=>cnt[a.k]=(cnt[a.k]||0)+1);
  const k=Object.keys(cnt).sort((a,b)=>cnt[b]-cnt[a])[0];if(!k)return null;
  const people={};
  for(const[n,list]of Object.entries(pairs)){const byDay={};
    list.filter(([a])=>a.k===k).forEach(pr=>(byDay[pr[0].d]=byDay[pr[0].d]||[]).push(pr));
    const rec={};for(const[d,ps]of Object.entries(byDay)){ps.sort((x,y)=>toMin(x[0].t)-toMin(y[0].t));
      const t=[];ps.forEach(([a,b])=>{t.push(a.t);if(b)t.push(b.t)});rec[d]={t,slots:null,fm:ps.map(([a,b])=>a.t+"–"+(b?b.t:"没打下班"))}}
    people["FeedMe "+n]=rec}
  return{year:+k.slice(0,4),month:+k.slice(5),people}
}
/* evaluate one staff-day */
function evalDay(code,date,rec,ovr,mode){
  const wd=["日","一","二","三","四","五","六"][date.getDay()],we=date.getDay()===0||date.getDay()===6;
  const raw=rec?rec.t:[];const useOvr=ovr&&ovr.t;const t=useOvr?ovr.t.split(/[\s,，–—~\-]+/).filter(Boolean):raw;
  const base={code,wd,we,raw,fm:rec&&!rec.merged?rec.fm:null,slots:rec?rec.slots:null,ovr:!!useOvr,note:ovr&&ovr.note||""};
  const review=msg=>({...base,status:"review",issue:msg});
  if(!useOvr&&rec&&rec.merged)return review("两个打卡 ID 当天都有记录，请核对");
  if(!code)return t.length?review("排班表没填，但有打卡"):{...base,status:"none"};
  if(OFF.includes(code))return t.length?review(code+" 当天有打卡"):{...base,status:"off"};
  const sh=SHIFTS[code];if(!sh)return review("不认识的代码："+code);
  const segs=sh[we?"we":"wd"],io=segs.length>1&&(mode==="io"||(mode==="weio"&&we)),exp=io?2:segs.length*2;
  if(!t.length)return review("当天没有打卡");
  if(t.some(x=>!isTime(x)))return review("打卡时间格式不对");
  if(t.length!==exp)return review("打卡 "+t.length+" 次，应该 "+exp+" 次");
  const m=t.map(toMin);for(let i=1;i<m.length;i++)if(m[i]<=m[i-1])return review("打卡时间顺序不对");
  const s=segs.map(([a,b])=>[toMin(a),toMin(b)]);
  const late=Math.max(0,m[0]-s[0][0]);
  const backLate=segs.length>1&&!io?Math.max(0,m[2]-s[1][0]):0;
  const early=Math.max(0,s[s.length-1][1]-m[m.length-1]);
  const breakEarly=segs.length>1&&!io?Math.max(0,s[0][1]-m[1]):0;
  let work=0;for(let i=0;i<m.length;i+=2)work+=m[i+1]-m[i];
  if(io)for(let i=1;i<s.length;i++)work-=s[i][0]-s[i-1][1];
  const flags=[];if(breakEarly>10)flags.push("休息提早打卡 "+breakEarly+" 分");if(early>10)flags.push("放工提早 "+early+" 分");
  return{...base,status:"ok",t,late,deduct:lateDeduct(late)+lateDeduct(backLate),dedStart:lateDeduct(late),dedBack:lateDeduct(backLate),backLate,early,breakEarly,flag:flags.join("；"),hours:work/60,
    plan:segs.map(x=>x.join("–")).join(" / ")+(io?"（只打上下班）":"")}
}

/* ==== 排班打卡对账和打卡比对共用的小工具 ==== */
// 一个员工可能在打卡机登记两次:把两个名字的记录合起来
function staffRec(people,punch,punch2){
  const ra=punch?people[punch]:null,rb=punch2?people[punch2]:null;
  if(!(ra&&rb))return ra||rb||null;
  const rec={};
  for(const d of new Set([...Object.keys(ra),...Object.keys(rb)])){
    if(ra[d]&&rb[d])rec[d]={t:[...ra[d].t,...rb[d].t],slots:null,merged:true};else rec[d]=ra[d]||rb[d];
  }
  return rec;
}
// 打卡记录是整间店共用的(前场+后厨同一个文件)。以前分开上传过的话,两份合起来,资料日期比较新的那份优先
function mergePunch(rows){
  if(!rows.length)return null;
  const last=r=>Math.max(0,...Object.values(r.people||{}).flatMap(x=>Object.keys(x).map(Number)));
  const isBase=r=>r.store.endsWith("-boh")?0:1;
  const list=[...rows].sort((a,b)=>last(a)-last(b)||isBase(a)-isBase(b));
  return{...list[list.length-1],people:Object.assign({},...list.map(r=>r.people||{}))};
}
// 某位 HRMS 员工在某一天(YYYY-MM-DD)的请假记录
function leaveOn(leaves,empId,ds){return leaves.filter(l=>l.employee_id===empId&&l.start_date<=ds&&(l.end_date||l.start_date)>=ds)}
// OT:最后一次打卡比排班下班时间晚几分钟(晚 OT_MIN 分钟以上才算 OT)
const OT_MIN=20;
function overMinutes(ev){
  const sh=SHIFTS[ev.code];if(!sh||!ev.t||!ev.t.length)return 0;
  const segs=sh[ev.we?"we":"wd"];return toMin(ev.t[ev.t.length-1])-toMin(segs[segs.length-1][1]);
}
