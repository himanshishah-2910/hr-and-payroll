// Salary rules. These follow the client's November 2026 Excel formula for formula.
const RATES={leave:5,bonus:8.33,hra:40,pf:12,pfCap:25000,pt:200,ptAbove:12000,esic:0.75,esicBelow:21000,eps:8.33};
const CODES={P:'Present',SP:'SP',UP:'UP',HD:'Half day',UHD:'UHD',LHD:'LHD',ULHD:'ULHD',PH:'Paid holiday','NH/PH':'NH / PH',L:'Leave',WO:'Week off',A:'Absent'};
const isStaff=w=>String(w.g||'').trim().toUpperCase()==='STAFF';
const num=x=>{const n=typeof x==='string'?parseFloat(x.replace(/[, ₹]/g,'')):x;return Number.isFinite(n)?n:0};
const attOf=(w,len)=>{const a=(w.a||'').split(',');return Array.from({length:len},(_,i)=>a[i]||'')};
const payRule=(cfg,site,w)=>cfg.sites?.[site]?.[isStaff(w)?'staff':'worker']||{P:1};
function calc(w,site,cfg){
  const R={...RATES,...cfg.rates},rule=payRule(cfg,site,w);
  const days=(w.a||'').split(',').reduce((s,c)=>s+(rule[c]||0),0);      // Total days worked
  const basic=days*num(w.w);                                             // Days x per day wage
  const leave=basic*R.leave/100,bonus=basic*R.bonus/100,hra=isStaff(w)?basic*R.hra/100:0;
  const conv=num(w.conv),other=num(w.o),inc=num(w.inc),adv=num(w.adv);
  const gross=basic+leave+bonus+hra+conv+other+inc;
  const pf=w.pf===false?0:(basic>R.pfCap?R.pfCap*R.pf/100:basic*R.pf/100); // 12% of basic, fixed 3,000 above 25,000
  const pt=gross>R.ptAbove?R.pt:0,esic=basic<R.esicBelow?basic*R.esic/100:0;
  return{days,basic,leave,bonus,hra,conv,other,inc,gross,pf,pt,esic,adv,ded:pf+pt+esic+adv,net:gross-(pf+pt+esic+adv)};
}
// Reads the client's Excel layout: one sheet per site, headings in the row that starts with "SN".
function parseBook(XLSX,wb,cfg={}){
  const out=[],warn=[];
  for(const site of wb.SheetNames){
    const ws=wb.Sheets[site];if(!ws['!ref'])continue;
    const rg=XLSX.utils.decode_range(ws['!ref']),cell=(r,c)=>ws[XLSX.utils.encode_cell({r,c})],val=(r,c)=>{const x=cell(r,c);return x&&x.t!=='e'?x.v:undefined};
    const txt=x=>x==null?'':typeof x==='number'?(Number.isInteger(x)?x.toFixed(0):String(x)):String(x).replace(/\s+/g,' ').trim();
    let h=-1;for(let r=0;r<Math.min(40,rg.e.r+1);r++)if(txt(val(r,0)).toUpperCase()==='SN'){h=r;break}
    if(h<0){warn.push(site);continue}
    const H={},D={};for(let c=0;c<=Math.min(rg.e.c,120);c++){const t=txt(val(h,c)).toLowerCase();if(/^\d{1,2}$/.test(t))D[+t]=c;else if(t)H[t]=c}
    const col=re=>{const k=Object.keys(H).find(k=>re.test(k));return k===undefined?-1:H[k]};
    const C={d:col(/^designation/),g:col(/^agency/),gp:col(/^gate/),n:col(/^name/),days:col(/^total no/),w:col(/^per day/),conv:col(/^conveyance/),o:col(/^other/),inc:col(/^incentive/),pf:col(/^pf/),adv:col(/^advance/),net:col(/^net pay/),utr:col(/^(urt|utr)/),uan:col(/^uan/),esic:col(/^esic.*(no|number)/),ac:col(/^bank a/),bank:col(/^bank( name)?$/),ifsc:col(/^ifsc/)};
    const rows={},rules={staff:{},worker:{}};let n=0,ok=0,gross=0,net=0;const bad=[],len=Math.max(28,...Object.keys(D).map(Number));
    for(let r=h+1;r<=rg.e.r;r++){
      const name=C.n<0?'':txt(val(r,C.n));if(!name){if(r-h>n+60)break;continue}
      n++;const g=c=>c<0?undefined:val(r,c),t=c=>txt(g(c)),idno=c=>{const s=t(c);return /\d{6,}/.test(s)?s:''};
      const a=Array.from({length:len},(_,i)=>{let c=txt(val(r,D[i+1])).toUpperCase();if(c&&!(c in CODES)){warn.push(`${site}: "${c}" for ${name}`)}return c.replace(/,/g,'')});
      const w={i:n,n:name,d:t(C.d),g:t(C.g),gp:t(C.gp)==='-'?'':t(C.gp),uan:idno(C.uan).replace(/\D/g,''),esic:idno(C.esic),bank:t(C.bank)==='-'?'':t(C.bank),ac:idno(C.ac),ifsc:t(C.ifsc)==='-'?'':t(C.ifsc).toUpperCase(),w:num(g(C.w)),conv:num(g(C.conv)),o:num(g(C.o)),inc:num(g(C.inc)),adv:num(g(C.adv)),pf:cell(r,C.pf)?.v!=null&&cell(r,C.pf)?.v!=='',utr:t(C.utr),a:a.join(',')};
      const f=cell(r,C.days)?.f||'';for(const m of f.matchAll(/COUNTIF\([^,]+,\s*"([^"]+)"\)/gi))rules[isStaff(w)?'staff':'worker'][m[1].toUpperCase()]=1;
      rows['p'+String(n).padStart(3,'0')]=w;w._x=num(g(C.net));
    }
    for(const k of['staff','worker'])if(!Object.keys(rules[k]).length)rules[k]={P:1};
    const use={rates:cfg.rates,sites:{[site]:cfg.sites?.[site]||rules}};
    for(const w of Object.values(rows)){const c=calc(w,site,use);gross+=c.gross;net+=c.net;if(Math.abs(c.net-w._x)<.01)ok++;else bad.push([w.n,w._x,c.net]);delete w._x}
    if(n)out.push({site,rows,rules,n,ok,bad,gross,net});
  }
  return{sites:out,warn};
}
if(typeof module!=='undefined')module.exports={calc,parseBook,RATES,CODES};
