// Sign in, and every call to Supabase. The key below is the public one: the database rules decide what each login may do.
{
const URL_='https://pqeytjkhstanghzsnfiz.supabase.co',KEY='sb_publishable_ZaoWNtjUxqKlI4PdO77SUg_bZRYCScF';
const sb=supabase.createClient(URL_,KEY,{auth:{persistSession:true,autoRefreshToken:true,storageKey:'hr-payroll'}});
const $=s=>document.querySelector(s);
const TEXT={NO_ACCESS:'This login has no access. Ask your admin.',NOT_ALLOWED:'Your login is not allowed to do this.',LOCKED:'This site is locked now. Someone has already moved it to the next step.',NOT_FOUND:'This record was not found. The page has been refreshed.',BAD_DATA:'This value cannot be saved. Please check it.'};
class CloudError extends Error{constructor(m,code){super(m);this.code=code}}
async function rpc(fn,args){
  const{data,error}=await sb.rpc(fn,args);if(!error)return data;
  const c=Object.keys(TEXT).find(k=>error.message===k);
  if(c==='NO_ACCESS'||error.code==='PGRST301'||error.code==='PGRST303'||error.code==='42501'){await out(c?TEXT[c]:'Please sign in again.');throw new CloudError('Signed out','OUT')}
  throw new CloudError(c?TEXT[c]:'Could not reach the server.',c||'NET');
}
async function users(action,body={}){
  const{data:{session}}=await sb.auth.getSession();let r;
  try{r=await(await fetch(`${URL_}/functions/v1/hr-users`,{method:'POST',headers:{'content-type':'application/json',apikey:KEY,...(session?{authorization:`Bearer ${session.access_token}`}:{})},body:JSON.stringify({action,...body})})).json()}catch{throw new CloudError('Could not reach the server. Check your internet connection.','NET')}
  if(r.error)throw new CloudError(r.error,'USER');return r;
}
async function out(msg=''){try{await sb.auth.signOut({scope:'local'})}catch{}try{sessionStorage.msg=msg}catch{}location.reload()}
async function changePassword(p){const{error}=await sb.auth.updateUser({password:p});if(error)throw new CloudError(/different/i.test(error.message)?'Choose a password you have not used here.':'Could not change the password. Sign out, sign in and try again.','USER')}
window.Cloud={rpc,users,out,changePassword};

const show=id=>{for(const f of['f-in','f-set'])$('#'+f).hidden=f!==id};
const say=(m,ok)=>{const e=$('#lmsg');e.textContent=m;e.style.color=ok?'#1B4F3A':'#8E2626'};
const work=async(form,f)=>{const b=form.querySelector('.btn');b.disabled=true;say('');try{await f()}catch(e){say(e.message)}finally{b.disabled=false}};
async function enter(){document.body.classList.remove('out');document.body.classList.add('in');scrollTo(0,0);window.startApp()}
$('#f-in').addEventListener('submit',e=>{e.preventDefault();work(e.target,async()=>{
  const{error}=await sb.auth.signInWithPassword({email:$('#l-email').value.trim(),password:$('#l-pass').value});
  if(error)throw Error(error.status===400?'The email or password is not correct.':error.status===429?'Too many tries. Wait a few minutes.':'Could not reach the server. Check your internet connection.');
  $('#l-pass').value='';await enter()})});
$('#f-set').addEventListener('submit',e=>{e.preventDefault();work(e.target,async()=>{
  if($('#s-pass').value!==$('#s-pass2').value)throw Error('The two passwords are not the same.');
  await users('setup',{email:$('#s-email').value,name:$('#s-name').value,code:$('#s-code').value,password:$('#s-pass').value});
  $('#l-email').value=$('#s-email').value;e.target.reset();show('f-in');$('#to-set').hidden=true;say('Admin login created. Sign in now.',true)})});
$('#to-set').addEventListener('click',()=>{show('f-set');say('')});$('#to-in').addEventListener('click',()=>{show('f-in');say('')});
(async()=>{const{data:{session}}=await sb.auth.getSession();if(session){enter();return}
  document.body.classList.add('out');try{if(sessionStorage.msg)say(sessionStorage.msg);sessionStorage.removeItem('msg')}catch{}
  try{if((await users('setup_open')).open)$('#to-set').hidden=false}catch{}})();
}
