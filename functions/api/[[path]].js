const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
const b64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u=s=>{s=s.replace(/-/g,'+').replace(/_/g,'/');s+='='.repeat((4-s.length%4)%4);return Uint8Array.from(atob(s),c=>c.charCodeAt(0));};
const enc=new TextEncoder();
const PBKDF2_ITERATIONS=100000;
async function derivePassword(password,salt,iterations){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations},key,256);return b64u(bits);}
async function hashPassword(password,salt){const digest=await derivePassword(password,salt,PBKDF2_ITERATIONS);return ['pbkdf2',PBKDF2_ITERATIONS,b64u(salt),digest].join('$');}
async function verifyPassword(password,stored){try{const [alg,it,salt,expected]=stored.split('$');const iterations=Number(it);if(alg!=='pbkdf2'||!Number.isInteger(iterations)||iterations<1||iterations>100000||!salt||!expected)return false;return (await derivePassword(password,unb64u(salt),iterations))===expected;}catch{return false;}}
async function tokenHash(token){const d=await crypto.subtle.digest('SHA-256',enc.encode(token));return b64u(d);}
function portalName(request){return request.headers.get('X-SIS-Portal')==='seller'?'seller':'admin';}
async function getUser(request,env){const cookieHeader=request.headers.get('Cookie')||'';const token=cookieHeader.match(new RegExp('(?:^|;\\s*)sis_'+portalName(request)+'_session=([^;]+)'))?.[1];if(!token)return null;const th=await tokenHash(decodeURIComponent(token));const row=await env.DB.prepare('SELECT u.id,u.login_id,u.name,u.role,u.status,u.must_change_password,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').bind(th).first();if(!row||row.expires_at<Date.now()||row.status!=='active')return null;return row;}
async function body(req){try{return await req.json();}catch{return {};}}
function cookie(value,maxAge,request){return `sis_${portalName(request)}_session=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;}
const id=()=>crypto.randomUUID();
const strongPassword=p=>typeof p==='string'&&p.length>=12&&/[A-Z]/.test(p)&&/[a-z]/.test(p)&&/[0-9]/.test(p)&&/[^A-Za-z0-9]/.test(p);
export async function onRequest({request,env}){
 if(!env.DB)return json({error:'Database is not configured. Bind your D1 database as DB.'},503);
 const url=new URL(request.url),path=url.pathname.replace('/api/',''),method=request.method;
 try{
  if(path==='send-otp'&&method==='POST'){
   const b=await body(request),email=String(b.email||'').trim().toLowerCase();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return json({error:'Enter a valid Gmail address'},400);
   if(!env.OTP_MAILER_URL||!env.OTP_MAILER_SECRET)return json({error:'OTP service is not configured yet'},503);
   const u=await env.DB.prepare("SELECT id FROM users WHERE lower(email)=? AND status='active'").bind(email).first();
   if(!u)return json({ok:true,message:'If this email is registered, an OTP will be sent.'});
   const old=await env.DB.prepare('SELECT last_sent_at FROM login_otps WHERE email=?').bind(email).first();
   if(old&&Date.now()-old.last_sent_at<60000)return json({error:'Please wait 60 seconds before requesting another OTP'},429);
   const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0');
   const digest=await crypto.subtle.digest('SHA-256',enc.encode(email+':'+otp+':'+env.OTP_MAILER_SECRET));
   const otpHash=b64u(digest),now=Date.now();
   await env.DB.prepare('INSERT INTO login_otps(email,user_id,otp_hash,expires_at,attempts,last_sent_at) VALUES(?,?,?,?,0,?) ON CONFLICT(email) DO UPDATE SET user_id=excluded.user_id,otp_hash=excluded.otp_hash,expires_at=excluded.expires_at,attempts=0,last_sent_at=excluded.last_sent_at').bind(email,u.id,otpHash,now+300000,now).run();
   const sent=await fetch(env.OTP_MAILER_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:env.OTP_MAILER_SECRET,to:email,otp})});
   const mailerText=await sent.text();
   let result={};try{result=JSON.parse(mailerText);}catch{}
   if(!sent.ok||!result.ok){
    await env.DB.prepare('DELETE FROM login_otps WHERE email=?').bind(email).run();
    const reason=String(result.error||(!sent.ok?'Mailer HTTP '+sent.status:'Mailer returned an invalid response')).slice(0,120);
    return json({error:'OTP mailer failed: '+reason},502);
   }
   return json({ok:true,message:'If this email is registered, an OTP will be sent.'});
  }
  if(path==='verify-otp'&&method==='POST'){
   const b=await body(request),email=String(b.email||'').trim().toLowerCase(),otp=String(b.otp||'');
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^\d{6}$/.test(otp))return json({error:'Enter email and 6-digit OTP'},400);
   const row=await env.DB.prepare("SELECT o.*,u.login_id,u.name,u.role,u.status,u.must_change_password FROM login_otps o JOIN users u ON u.id=o.user_id WHERE o.email=?").bind(email).first();
   if(!row||row.status!=='active'||row.expires_at<Date.now()||row.attempts>=5)return json({error:'OTP is invalid or expired'},401);
   const digest=await crypto.subtle.digest('SHA-256',enc.encode(email+':'+otp+':'+env.OTP_MAILER_SECRET));
   if(b64u(digest)!==row.otp_hash){await env.DB.prepare('UPDATE login_otps SET attempts=attempts+1 WHERE email=?').bind(email).run();return json({error:'OTP is invalid or expired'},401);}
   await env.DB.prepare('UPDATE users SET must_change_password=0 WHERE id=?').bind(row.user_id).run();
   await env.DB.prepare('DELETE FROM login_otps WHERE email=?').bind(email).run();
   const token=b64u(crypto.getRandomValues(new Uint8Array(32))),th=await tokenHash(token),expires=Date.now()+7*24*60*60*1000;
   await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(th,row.user_id,expires).run();
   return new Response(JSON.stringify({id:row.user_id,loginId:row.login_id,name:row.name,role:row.role,mustChangePassword:false}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':cookie(token,7*24*60*60,request)}});
  }
  if(path==='login'&&method==='POST'){
   const b=await body(request);if(!b.loginId||!b.password)return json({error:'Login ID and password required'},400);
   const u=await env.DB.prepare('SELECT * FROM users WHERE login_id=?').bind(String(b.loginId).trim()).first();
   if(!u||u.status!=='active'||!(await verifyPassword(String(b.password),u.password_hash)))return json({error:'Invalid login details or account is not active'},401);
   const token=b64u(crypto.getRandomValues(new Uint8Array(32))),th=await tokenHash(token),expires=Date.now()+7*24*60*60*1000;
   await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(th,u.id,expires).run();
   return new Response(JSON.stringify({id:u.id,loginId:u.login_id,name:u.name,role:u.role,mustChangePassword:!!u.must_change_password}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':cookie(token,7*24*60*60,request)}});
  }
  if(path==='logout'&&method==='POST'){
   const c=request.headers.get('Cookie')||'',t=c.match(new RegExp('(?:^|;\\s*)sis_'+portalName(request)+'_session=([^;]+)'))?.[1];if(t)await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await tokenHash(decodeURIComponent(t))).run();
   return new Response(JSON.stringify({ok:true}),{headers:{'Content-Type':'application/json','Set-Cookie':cookie('',0,request)}});
  }
    const user=await getUser(request,env);if(!user)return json({error:'Please log in'},401);
  if(path==='me'&&method==='GET')return json({id:user.id,loginId:user.login_id,name:user.name,role:user.role,mustChangePassword:!!user.must_change_password});
  if(user.must_change_password && !['change-password','logout','me'].includes(path))return json({error:'You must change your temporary password before continuing'},403);
  const admin=['admin','staff'].includes(user.role);
  if(path==='dashboard'&&method==='GET'){
   if(admin){const [a,u,p,v]=await Promise.all([env.DB.prepare('SELECT COUNT(*) n FROM assignments').first(),env.DB.prepare("SELECT COUNT(DISTINCT assignment_id) n FROM payments WHERE status='approved'").first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='pending'").first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='approved'").first()]);return json({assigned:a.n,unlocked:u.n,pending:p.n,approved:v.n});}
   const now=new Date().toISOString();
   const [a,p,v,sum,sub,converted,followUps]=await Promise.all([
    env.DB.prepare('SELECT COUNT(*) n FROM assignments WHERE seller_id=?').bind(user.id).first(),
    env.DB.prepare("SELECT COUNT(*) n FROM subscription_payments WHERE seller_id=? AND status='pending'").bind(user.id).first(),
    env.DB.prepare("SELECT COUNT(*) n FROM subscription_payments WHERE seller_id=? AND status='approved'").bind(user.id).first(),
    env.DB.prepare("SELECT COALESCE(SUM(amount_paise),0) n FROM subscription_payments WHERE seller_id=? AND status='approved'").bind(user.id).first(),
    env.DB.prepare("SELECT * FROM seller_subscriptions WHERE seller_id=? AND status='active' AND start_at<=? AND end_at>? ORDER BY end_at DESC LIMIT 1").bind(user.id,now,now).first(),
    env.DB.prepare("SELECT COUNT(*) n FROM assignments WHERE seller_id=? AND seller_status='converted'").bind(user.id).first(),
    env.DB.prepare("SELECT COUNT(*) n FROM assignments WHERE seller_id=? AND seller_status='follow-up'").bind(user.id).first()
   ]);
   const unlocked=sub?await env.DB.prepare("SELECT COUNT(*) n FROM assignments a JOIN leads l ON l.id=a.lead_id WHERE a.seller_id=? AND l.status='active'").bind(user.id).first():{n:0};
   const visibleLeads=sub?Math.min(unlocked.n,sub.lead_limit||unlocked.n):0;
   return json({assigned:a.n,unlocked:visibleLeads,pending:p.n,approved:v.n,paidTotal:sum.n,subscription:sub,converted:converted.n,followUps:followUps.n,remainingDays:sub?Math.max(0,Math.ceil((new Date(sub.end_at)-Date.now())/86400000)):0});
  }
  if(path==='seller-plans'&&method==='GET'){
   if(admin){const r=await env.DB.prepare("SELECT u.id seller_id,u.name,u.login_id,COALESCE(p.billing_cycle,'monthly') billing_cycle,COALESCE(p.price_paise,0) price_paise,COALESCE(p.lead_limit,0) lead_limit,COALESCE(p.custom_days,0) custom_days FROM users u LEFT JOIN seller_plans p ON p.seller_id=u.id WHERE u.role='seller' ORDER BY u.name").all();return json({plans:r.results});}
   if(user.role==='seller'){const p=await env.DB.prepare("SELECT billing_cycle,price_paise,lead_limit,custom_days FROM seller_plans WHERE seller_id=?").bind(user.id).first();return json({plan:p||null});}
   return json({error:'Forbidden'},403);
  }
  if(path==='seller-plans'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can set seller plans'},403);
   const b=await body(request),cycle=String(b.billingCycle||'monthly'),price=Math.round(Number(b.price)*100),limit=Math.floor(Number(b.leadLimit)),days=Math.floor(Number(b.customDays||0));
   if(!['daily','weekly','monthly','custom'].includes(cycle)||!Number.isFinite(price)||price<0||!Number.isInteger(limit)||limit<0||(cycle==='custom'&&(!Number.isInteger(days)||days<1||days>365)))return json({error:'Valid cycle, amount, lead limit and custom days are required'},400);
   const s=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller'").bind(b.sellerId).first();if(!s)return json({error:'Seller not found'},404);
   await env.DB.prepare("INSERT INTO seller_plans(seller_id,billing_cycle,price_paise,lead_limit,custom_days,updated_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(seller_id) DO UPDATE SET billing_cycle=excluded.billing_cycle,price_paise=excluded.price_paise,lead_limit=excluded.lead_limit,custom_days=excluded.custom_days,updated_at=CURRENT_TIMESTAMP").bind(b.sellerId,cycle,price,limit,cycle==='custom'?days:null).run();
   return json({ok:true});
  }
  if(path==='subscription-activate'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can activate subscriptions'},403);
   const b=await body(request),sellerId=String(b.sellerId||''),mode=String(b.paymentMode||'cash'),cycle=String(b.billingCycle||''),amount=Math.round(Number(b.amount)*100),limit=Math.floor(Number(b.leadLimit||0)),days=Math.floor(Number(b.customDays||0));
   if(!['cash','upi','bank','other'].includes(mode)||!['daily','weekly','monthly','custom'].includes(cycle)||!Number.isFinite(amount)||amount<0||!Number.isInteger(limit)||limit<0||(cycle==='custom'&&(!Number.isInteger(days)||days<1||days>365)))return json({error:'Invalid subscription details'},400);
   const s=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller' AND status='active'").bind(sellerId).first();if(!s)return json({error:'Active seller not found'},404);
   await env.DB.prepare("UPDATE seller_subscriptions SET status='cancelled' WHERE seller_id=? AND status='active'").bind(sellerId).run();
   const start=new Date(),end=new Date(start);if(cycle==='daily')end.setDate(end.getDate()+1);else if(cycle==='weekly')end.setDate(end.getDate()+7);else if(cycle==='monthly')end.setMonth(end.getMonth()+1);else end.setDate(end.getDate()+days);
   const startAt=start.toISOString(),endAt=end.toISOString(),sid=id();
   await env.DB.prepare("INSERT INTO seller_subscriptions(id,seller_id,billing_cycle,payment_mode,amount_paise,lead_limit,start_at,end_at,status,note,created_by) VALUES(?,?,?,?,?,?,?,?,'active',?,?)").bind(sid,sellerId,cycle,mode,amount,limit,startAt,endAt,String(b.note||''),user.id).run();
   await env.DB.prepare("INSERT INTO subscription_payments(id,seller_id,billing_cycle,amount_paise,payment_mode,utr,status,admin_note,reviewed_at,reviewed_by,subscription_id) VALUES(?,?,?,?,?,?, 'approved', ?,CURRENT_TIMESTAMP,?,?)").bind(id(),sellerId,cycle,amount,mode,String(b.reference||''),String(b.note||'Manual activation by Admin'),user.id,sid).run();
   await env.DB.prepare("INSERT INTO seller_plans(seller_id,billing_cycle,price_paise,lead_limit,custom_days,updated_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(seller_id) DO UPDATE SET billing_cycle=excluded.billing_cycle,price_paise=excluded.price_paise,lead_limit=excluded.lead_limit,custom_days=excluded.custom_days,updated_at=CURRENT_TIMESTAMP").bind(sellerId,cycle,amount,limit,cycle==='custom'?days:null).run();
   return json({ok:true,subscriptionId:sid,startAt,endAt});
  }
  if(path==='subscriptions'&&method==='GET'){
   if(!admin&&user.role!=='seller')return json({error:'Forbidden'},403);
   const rows=admin?await env.DB.prepare("SELECT s.*,u.name seller_name FROM seller_subscriptions s JOIN users u ON u.id=s.seller_id ORDER BY s.created_at DESC LIMIT 500").all():await env.DB.prepare("SELECT * FROM seller_subscriptions WHERE seller_id=? ORDER BY created_at DESC LIMIT 100").bind(user.id).all();
   return json({subscriptions:rows.results});
  }
  if(path==='subscription-payments'&&method==='GET'){
   if(admin){const r=await env.DB.prepare("SELECT p.*,u.name seller_name FROM subscription_payments p JOIN users u ON u.id=p.seller_id ORDER BY p.requested_at DESC LIMIT 500").all();return json({payments:r.results});}
   const r=await env.DB.prepare("SELECT * FROM subscription_payments WHERE seller_id=? ORDER BY requested_at DESC LIMIT 200").bind(user.id).all();return json({payments:r.results});
  }
  if(path==='subscription-payments'&&method==='POST'){
   if(user.role!=='seller')return json({error:'Only sellers can submit subscription payments'},403);
   const b=await body(request),plan=await env.DB.prepare("SELECT * FROM seller_plans WHERE seller_id=?").bind(user.id).first();
   if(!plan||plan.price_paise<=0)return json({error:'SIS Admin has not configured your subscription plan yet'},400);
   if(!b.utr||String(b.utr).trim().length<6)return json({error:'Enter valid UTR / transaction reference'},400);
   const pending=await env.DB.prepare("SELECT id FROM subscription_payments WHERE seller_id=? AND status='pending'").bind(user.id).first();if(pending)return json({error:'A subscription payment is already pending verification'},409);
   await env.DB.prepare("INSERT INTO subscription_payments(id,seller_id,billing_cycle,amount_paise,payment_mode,utr,status) VALUES(?,?,?,?,? ,?,'pending')").bind(id(),user.id,plan.billing_cycle,plan.price_paise,'upi',String(b.utr).trim()).run();
   return json({ok:true});
  }
  if(path==='subscription-review'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can verify subscription payments'},403);
   const b=await body(request),p=await env.DB.prepare("SELECT * FROM subscription_payments WHERE id=? AND status='pending'").bind(b.paymentId).first();if(!p)return json({error:'Pending subscription payment not found'},404);
   if(!['approve','reject'].includes(b.decision))return json({error:'Invalid decision'},400);
   if(b.decision==='reject'){await env.DB.prepare("UPDATE subscription_payments SET status='rejected',admin_note=?,reviewed_at=CURRENT_TIMESTAMP,reviewed_by=? WHERE id=?").bind(String(b.note||''),user.id,p.id).run();return json({ok:true});}
   const plan=await env.DB.prepare("SELECT * FROM seller_plans WHERE seller_id=?").bind(p.seller_id).first();if(!plan)return json({error:'Seller plan no longer exists'},409);
   await env.DB.prepare("UPDATE seller_subscriptions SET status='cancelled' WHERE seller_id=? AND status='active'").bind(p.seller_id).run();
   const start=new Date(),end=new Date(start);if(p.billing_cycle==='daily')end.setDate(end.getDate()+1);else if(p.billing_cycle==='weekly')end.setDate(end.getDate()+7);else if(p.billing_cycle==='monthly')end.setMonth(end.getMonth()+1);else end.setDate(end.getDate()+(plan.custom_days||1));
   const sid=id();await env.DB.prepare("INSERT INTO seller_subscriptions(id,seller_id,billing_cycle,payment_mode,amount_paise,lead_limit,start_at,end_at,status,note,created_by) VALUES(?,?,?,?,?,?,?,?,'active',?,?)").bind(sid,p.seller_id,p.billing_cycle,p.payment_mode,p.amount_paise,plan.lead_limit,start.toISOString(),end.toISOString(),String(b.note||'UPI payment approved'),user.id).run();
   await env.DB.prepare("UPDATE subscription_payments SET status='approved',admin_note=?,reviewed_at=CURRENT_TIMESTAMP,reviewed_by=?,subscription_id=? WHERE id=?").bind(String(b.note||''),user.id,sid,p.id).run();return json({ok:true});
  }
  if(path==='payment-settings'&&method==='GET'){
   const rows=await env.DB.prepare("SELECT key,value FROM app_settings WHERE key IN ('upiId','payeeName','instructions','qrDataUrl')").all();
   const settings=Object.fromEntries(rows.results.map(r=>[r.key,r.value]));
   return json({upiId:settings.upiId||'demo@sis.invalid',payeeName:settings.payeeName||'SIS PAYMENT DEMO — NOT A REAL PAYEE',instructions:settings.instructions||'DEMO ONLY — DO NOT TRANSFER MONEY.',qrDataUrl:settings.qrDataUrl||'',demoMode:!settings.upiId||settings.upiId==='demo@sis.invalid'});
  }
  if(path==='payment-settings'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can change payment settings'},403);
   const b=await body(request),upiId=String(b.upiId||'').trim(),payeeName=String(b.payeeName||'').trim(),instructions=String(b.instructions||'').trim(),qrDataUrl=String(b.qrDataUrl||'');
   if(upiId.length>120||payeeName.length>120||instructions.length>500)return json({error:'Payment details are too long'},400);
   if(qrDataUrl && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(qrDataUrl)||qrDataUrl.length>450000))return json({error:'Upload a PNG, JPG or WEBP QR image under 300 KB'},400);
   for(const [key,value] of Object.entries({upiId,payeeName,instructions,qrDataUrl})){
    await env.DB.prepare("INSERT INTO app_settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").bind(key,value).run();
   }
   return json({ok:true,message:'Payment settings saved'});
  }
  if(path==='seller-controls'&&method==='GET'){
   if(!admin)return json({error:'Forbidden'},403);
   const r=await env.DB.prepare("SELECT u.id seller_id,u.name,u.login_id,u.mobile,u.email,u.status,u.created_at,COALESCE(c.daily_limit,30) daily_limit,COALESCE(c.admin_approved,0) admin_approved,COALESCE(c.paused,0) paused,COALESCE(c.due_amount_paise,0) due_amount_paise,COALESCE(c.notification,'') notification,COALESCE(c.released_count,0) released_count,c.last_release_date,(SELECT COUNT(*) FROM assignments a WHERE a.seller_id=u.id) assigned_count,(SELECT COALESCE(SUM(amount_paise),0) FROM subscription_payments p WHERE p.seller_id=u.id AND p.status='approved') paid_total,(SELECT COALESCE(SUM(amount_paise),0) FROM subscription_payments p WHERE p.seller_id=u.id AND p.status='pending') pending_total,(SELECT end_at FROM seller_subscriptions x WHERE x.seller_id=u.id AND x.status='active' ORDER BY end_at DESC LIMIT 1) subscription_end FROM users u LEFT JOIN seller_controls c ON c.seller_id=u.id WHERE u.role='seller' ORDER BY u.created_at DESC").all();
   return json({sellers:r.results});
  }
  if(path==='seller-controls'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can manage seller access'},403);
   const b=await body(request),sid=String(b.sellerId||''),daily=Math.floor(Number(b.dailyLimit)),approved=b.adminApproved?1:0,paused=b.paused?1:0,due=Math.round(Number(b.dueAmount||0)*100),note=String(b.notification||'').slice(0,500);
   if(!Number.isInteger(daily)||daily<0||daily>10000||!Number.isFinite(due)||due<0)return json({error:'Invalid daily limit or due amount'},400);
   const seller=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller'").bind(sid).first();if(!seller)return json({error:'Seller not found'},404);
   await env.DB.prepare("INSERT INTO seller_controls(seller_id,daily_limit,admin_approved,paused,due_amount_paise,notification,updated_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(seller_id) DO UPDATE SET daily_limit=excluded.daily_limit,admin_approved=excluded.admin_approved,paused=excluded.paused,due_amount_paise=excluded.due_amount_paise,notification=excluded.notification,updated_at=CURRENT_TIMESTAMP").bind(sid,daily,approved,paused,due,note).run();
   return json({ok:true});
  }
  if(path==='sellers'&&method==='GET'){
   if(!admin)return json({error:'Forbidden'},403);const r=await env.DB.prepare("SELECT u.id,u.name,u.login_id,u.mobile,u.status,u.created_at,(SELECT COUNT(*) FROM assignments a WHERE a.seller_id=u.id) lead_count,(SELECT COALESCE(SUM(p.amount_paise),0) FROM subscription_payments p WHERE p.seller_id=u.id AND p.status='approved') paid_total,(SELECT COALESCE(SUM(p.amount_paise),0) FROM subscription_payments p WHERE p.seller_id=u.id AND p.status='pending') pending_total,(SELECT MAX(s.end_at) FROM seller_subscriptions s WHERE s.seller_id=u.id AND s.status='active') subscription_end FROM users u WHERE u.role='seller' ORDER BY u.created_at DESC").all();return json({sellers:r.results});
  }
  if(path==='sellers'&&method==='POST'){
   if(!admin)return json({error:'Forbidden'},403);const b=await body(request);const email=String(b.email||'').trim().toLowerCase();if(!b.name||!b.loginId||!/^\S+@\S+\.\S+$/.test(email))return json({error:'Name, Login ID and valid seller email are required'},400);
   const uid=id(),salt=crypto.getRandomValues(new Uint8Array(16)),randomPassword=b64u(crypto.getRandomValues(new Uint8Array(32)))+'Aa1!',ph=await hashPassword(randomPassword,salt);
   try{await env.DB.prepare("INSERT INTO users(id,login_id,name,mobile,email,password_hash,role,status,must_change_password) VALUES(?,?,?,?,?,?, 'seller','active',0)").bind(uid,String(b.loginId).trim(),String(b.name).trim(),String(b.mobile||''),email,ph).run();}catch{return json({error:'Login ID or email already exists, or seller could not be created'},409);}return json({ok:true,id:uid});
  }
  if(path==='seller-status'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can change seller status'},403);const b=await body(request);if(!['active','suspended','blocked'].includes(b.status))return json({error:'Invalid status'},400);await env.DB.prepare("UPDATE users SET status=? WHERE id=? AND role='seller'").bind(b.status,b.sellerId).run();if(b.status!=='active')await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(b.sellerId).run();return json({ok:true});
  }
  if(path==='leads-bulk'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can import leads'},403);
   const b=await body(request),rows=Array.isArray(b.rows)?b.rows:[],sellerIds=Array.isArray(b.sellerIds)?[...new Set(b.sellerIds)]:[];
   if(!rows.length||rows.length>1000||!sellerIds.length||b.consent!==true)return json({error:'Upload 1–1000 rows, select sellers and confirm customer consent'},400);
   const sellers=[];for(const sid of sellerIds){const s=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller' AND status='active'").bind(sid).first();if(s)sellers.push(s.id);}
   if(!sellers.length)return json({error:'Select at least one active seller'},400);
   let imported=0,skipped=0;const errors=[];
   for(let i=0;i<rows.length;i++){
    const r=rows[i]||{},name=String(r.name||r.customerName||'').trim(),mobile=String(r.mobile||r.contactNumber||r.phone||'').trim(),city=String(r.city||'').trim(),state=String(r.state||'').trim(),category=String(r.category||r.machineType||r.machine||'Other').trim(),requirement=String(r.requirement||r.remark||r.notes||'').trim(),serial=String(r.serialNo||r.serialNumber||r.srNo||i+1).trim(),budget=String(r.budget||'').trim(),machine=String(r.machineType||r.category||'').trim(),date=String(r.date||r.leadDate||'').trim();
    if(!name||!mobile||!city||!requirement){skipped++;if(errors.length<10)errors.push({row:i+2,error:'Name, mobile, city and remark/requirement required'});continue;}
    const lid=id();
    await env.DB.prepare("INSERT INTO leads(id,serial_no,customer_name,mobile,city,state,category,requirement,notes,budget,machine_type,lead_date,source,consent_to_share,price_paise) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,0)").bind(lid,serial,name,mobile,city,state,category,requirement,String(r.notes||''),budget,machine,date,'Excel import').run();
    for(const sid of sellers)await env.DB.prepare("INSERT OR IGNORE INTO assignments(id,lead_id,seller_id) VALUES(?,?,?)").bind(id(),lid,sid).run();
    imported++;
   }
   return json({ok:true,imported,skipped,errors});
  }
  if(path==='leads'&&method==='POST'){
   if(!admin)return json({error:'Forbidden'},403);const b=await body(request);if(!b.customerName||!b.mobile||!b.city||!b.category||!b.requirement||!Array.isArray(b.sellerIds)||!b.sellerIds.length||!b.consent||!Number.isFinite(b.price)||b.price<=0)return json({error:'Complete all fields, select sellers, and confirm customer consent'},400);
   const lid=id();await env.DB.prepare("INSERT INTO leads(id,customer_name,mobile,city,category,requirement,notes,consent_to_share,price_paise) VALUES(?,?,?,?,?,?,?,?,?)").bind(lid,b.customerName,b.mobile,b.city,b.category,b.requirement,b.notes||'',1,Math.round(b.price*100)).run();
   for(const sid of [...new Set(b.sellerIds)]){const seller=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller' AND status='active'").bind(sid).first();if(seller)await env.DB.prepare('INSERT OR IGNORE INTO assignments(id,lead_id,seller_id) VALUES(?,?,?)').bind(id(),lid,sid).run();}return json({ok:true,leadId:lid});
  }
  if(path==='leads'&&method==='GET'){
   if(admin){const r=await env.DB.prepare("SELECT l.id,l.serial_no,l.customer_name,l.mobile,l.state,l.city,l.category,l.machine_type,l.requirement,l.budget,l.lead_date,l.price_paise,l.created_at,COUNT(a.id) assigned_count,GROUP_CONCAT(DISTINCT u.name || ' (' || u.login_id || ')') assigned_sellers FROM leads l LEFT JOIN assignments a ON a.lead_id=l.id LEFT JOIN users u ON u.id=a.seller_id GROUP BY l.id ORDER BY l.created_at DESC LIMIT 500").all();return json({leads:r.results});}
   const now=new Date().toISOString(),today=now.slice(0,10),control=await env.DB.prepare("SELECT * FROM seller_controls WHERE seller_id=?").bind(user.id).first();
   const active=await env.DB.prepare("SELECT * FROM seller_subscriptions WHERE seller_id=? AND status='active' AND start_at<=? AND end_at>? ORDER BY end_at DESC LIMIT 1").bind(user.id,now,now).first();
   let released=Number(control?.released_count||0),accessMessage='';
   const daily=Math.max(0,Number(control?.daily_limit||0)),canRelease=!!(control&&active&&control.admin_approved&&!control.paused&&Number(control.due_amount_paise||0)===0&&daily>0);
   if(canRelease&&control.last_release_date!==today){
    released+=daily;
    await env.DB.prepare("UPDATE seller_controls SET released_count=?,last_release_date=?,updated_at=CURRENT_TIMESTAMP WHERE seller_id=?").bind(released,today,user.id).run();
   }
   if(!control||!control.admin_approved)accessMessage=control?.notification||'Your account is awaiting SIS Admin approval. Please contact SIS.';
   else if(control.paused)accessMessage=control.notification||'Your account is paused by SIS Admin. Please contact SIS.';
   else if(Number(control.due_amount_paise||0)>0||!active)accessMessage=control.notification||'Payment due. Your new leads are paused until SIS Admin confirms your payment.';
   else if(!daily)accessMessage='Your daily lead limit is 0. Please contact SIS Admin.';
   const r=await env.DB.prepare("SELECT * FROM (SELECT a.id assignment_id,l.serial_no,l.category,l.city,l.state,l.requirement,l.price_paise,l.created_at,a.assigned_at,l.customer_name,l.mobile,l.budget,l.machine_type,l.lead_date,l.notes,a.seller_status,a.seller_notes,a.follow_up_at,1 unlocked,ROW_NUMBER() OVER(ORDER BY a.assigned_at ASC,a.id ASC) rn FROM assignments a JOIN leads l ON l.id=a.lead_id WHERE a.seller_id=? AND l.status='active') WHERE rn<=? ORDER BY assigned_at DESC").bind(user.id,released).all();
   return json({leads:r.results,subscription:active,dailyLimit:daily,releasedCount:released,accessMessage});
  }
  if(path==='lead-update'&&method==='POST'){
   if(user.role!=='seller')return json({error:'Only sellers can update their lead follow-up'},403);
   const b=await body(request),status=String(b.status||'new'),note=String(b.note||''),follow=String(b.followUpAt||'').trim();
   if(!['new','contacted','interested','follow-up','converted','not-interested'].includes(status)||note.length>2000)return json({error:'Invalid lead status or note'},400);
   const a=await env.DB.prepare("SELECT id FROM assignments WHERE id=? AND seller_id=?").bind(b.assignmentId,user.id).first();if(!a)return json({error:'Lead not assigned to your account'},404);
   await env.DB.prepare("UPDATE assignments SET seller_status=?,seller_notes=?,follow_up_at=? WHERE id=? AND seller_id=?").bind(status,note,follow||null,a.id,user.id).run();
   return json({ok:true});
  }
  if(path==='payments'&&method==='POST'){
   if(user.role!=='seller')return json({error:'Only sellers can submit payment references'},403);const b=await body(request);if(!b.assignmentId||!b.utr||String(b.utr).length<6)return json({error:'Assignment and valid UTR are required'},400);
   const a=await env.DB.prepare('SELECT a.id,l.price_paise FROM assignments a JOIN leads l ON l.id=a.lead_id WHERE a.id=? AND a.seller_id=?').bind(b.assignmentId,user.id).first();if(!a)return json({error:'Lead not assigned to your account'},404);
   const old=await env.DB.prepare("SELECT id FROM payments WHERE assignment_id=? AND status='approved'").bind(a.id).first();if(old)return json({error:'This lead is already unlocked'},409);
   const pending=await env.DB.prepare("SELECT id FROM payments WHERE assignment_id=? AND status='pending'").bind(a.id).first();if(pending)return json({error:'A payment reference is already pending verification'},409);
   await env.DB.prepare("INSERT INTO payments(id,assignment_id,seller_id,amount_paise,utr,status) VALUES(?,?,?,?,?,'pending')").bind(id(),a.id,user.id,a.price_paise,String(b.utr).trim()).run();return json({ok:true});
  }
  if(path==='payments'&&method==='GET'){
   if(admin){const r=await env.DB.prepare('SELECT p.id,p.amount_paise,p.utr,p.status,p.admin_note,p.created_at,u.name seller_name,l.category,l.city FROM payments p JOIN users u ON u.id=p.seller_id JOIN assignments a ON a.id=p.assignment_id JOIN leads l ON l.id=a.lead_id ORDER BY p.created_at DESC LIMIT 500').all();return json({payments:r.results});}
   const r=await env.DB.prepare('SELECT id,amount_paise,utr,status,admin_note,created_at FROM payments WHERE seller_id=? ORDER BY created_at DESC LIMIT 300').bind(user.id).all();return json({payments:r.results});
  }
  if(path==='payment-review'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can verify payments'},403);const b=await body(request);if(!['approve','reject'].includes(b.decision))return json({error:'Invalid decision'},400);const p=await env.DB.prepare("SELECT id FROM payments WHERE id=? AND status='pending'").bind(b.paymentId).first();if(!p)return json({error:'Pending payment not found'},404);await env.DB.prepare('UPDATE payments SET status=?,admin_note=?,reviewed_at=CURRENT_TIMESTAMP,reviewed_by=? WHERE id=?').bind(b.decision==='approve'?'approved':'rejected',String(b.note||''),user.id,b.paymentId).run();return json({ok:true});
  }
  if(path==='change-password'&&method==='POST'){
   const b=await body(request);if(!b.currentPassword||!b.newPassword||!strongPassword(String(b.newPassword)))return json({error:'Current password and new password (12+ characters) are required'},400);const u=await env.DB.prepare('SELECT password_hash FROM users WHERE id=?').bind(user.id).first();if(!(await verifyPassword(String(b.currentPassword),u.password_hash)))return json({error:'Current password is incorrect'},401);const ph=await hashPassword(String(b.newPassword),crypto.getRandomValues(new Uint8Array(16)));await env.DB.prepare('UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?').bind(ph,user.id).run();return json({ok:true});
  }
  return json({error:'Not found'},404);
 }catch(e){console.error('SIS API failure',method,path,e?.stack||e);return json({error:'Server error. Check Pages Functions logs.',detail:String(e?.message||e)},500);}
}
