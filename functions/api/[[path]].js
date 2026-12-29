const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
const b64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u=s=>{s=s.replace(/-/g,'+').replace(/_/g,'/');s+='='.repeat((4-s.length%4)%4);return Uint8Array.from(atob(s),c=>c.charCodeAt(0));};
const enc=new TextEncoder();
const PBKDF2_ITERATIONS=100000;
async function derivePassword(password,salt,iterations){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations},key,256);return b64u(bits);}
async function hashPassword(password,salt){const digest=await derivePassword(password,salt,PBKDF2_ITERATIONS);return ['pbkdf2',PBKDF2_ITERATIONS,b64u(salt),digest].join('$');}
async function verifyPassword(password,stored){try{const [alg,it,salt,expected]=stored.split('$');const iterations=Number(it);if(alg!=='pbkdf2'||!Number.isInteger(iterations)||iterations<1||iterations>100000||!salt||!expected)return false;return (await derivePassword(password,unb64u(salt),iterations))===expected;}catch{return false;}}
async function tokenHash(token){const d=await crypto.subtle.digest('SHA-256',enc.encode(token));return b64u(d);}
async function getUser(request,env){const cookie=request.headers.get('Cookie')||'';const token=cookie.match(/(?:^|;\s*)sis_session=([^;]+)/)?.[1];if(!token)return null;const th=await tokenHash(decodeURIComponent(token));const row=await env.DB.prepare('SELECT u.id,u.login_id,u.name,u.role,u.status,u.must_change_password,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').bind(th).first();if(!row||row.expires_at<Date.now()||row.status!=='active')return null;return row;}
async function body(req){try{return await req.json();}catch{return {};}}
function cookie(value,maxAge){return `sis_session=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;}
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
   if(!sent.ok){await env.DB.prepare('DELETE FROM login_otps WHERE email=?').bind(email).run();return json({error:'Could not send OTP. Please try again later.'},502);}
   const result=await sent.json().catch(()=>({ok:false}));
   if(!result.ok){await env.DB.prepare('DELETE FROM login_otps WHERE email=?').bind(email).run();return json({error:'Could not send OTP. Please try again later.'},502);}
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
   return new Response(JSON.stringify({id:row.user_id,loginId:row.login_id,name:row.name,role:row.role,mustChangePassword:false}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':cookie(token,7*24*60*60)}});
  }
  if(path==='login'&&method==='POST'){
   const b=await body(request);if(!b.loginId||!b.password)return json({error:'Login ID and password required'},400);
   const u=await env.DB.prepare('SELECT * FROM users WHERE login_id=?').bind(String(b.loginId).trim()).first();
   if(!u||u.status!=='active'||!(await verifyPassword(String(b.password),u.password_hash)))return json({error:'Invalid login details or account is not active'},401);
   const token=b64u(crypto.getRandomValues(new Uint8Array(32))),th=await tokenHash(token),expires=Date.now()+7*24*60*60*1000;
   await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(th,u.id,expires).run();
   return new Response(JSON.stringify({id:u.id,loginId:u.login_id,name:u.name,role:u.role,mustChangePassword:!!u.must_change_password}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':cookie(token,7*24*60*60)}});
  }
  if(path==='logout'&&method==='POST'){
   const c=request.headers.get('Cookie')||'',t=c.match(/(?:^|;\s*)sis_session=([^;]+)/)?.[1];if(t)await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await tokenHash(decodeURIComponent(t))).run();
   return new Response(JSON.stringify({ok:true}),{headers:{'Content-Type':'application/json','Set-Cookie':cookie('',0)}});
  }
  const user=await getUser(request,env);if(!user)return json({error:'Please log in'},401);
  if(path==='me'&&method==='GET')return json({id:user.id,loginId:user.login_id,name:user.name,role:user.role,mustChangePassword:!!user.must_change_password});
  if(user.must_change_password && !['change-password','logout','me'].includes(path))return json({error:'You must change your temporary password before continuing'},403);
  const admin=['admin','staff'].includes(user.role);
  if(path==='dashboard'&&method==='GET'){
   if(admin){const [a,u,p,v]=await Promise.all([env.DB.prepare('SELECT COUNT(*) n FROM assignments').first(),env.DB.prepare("SELECT COUNT(DISTINCT assignment_id) n FROM payments WHERE status='approved'").first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='pending'").first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='approved'").first()]);return json({assigned:a.n,unlocked:u.n,pending:p.n,approved:v.n});}
   const [a,u,p,v]=await Promise.all([env.DB.prepare('SELECT COUNT(*) n FROM assignments WHERE seller_id=?').bind(user.id).first(),env.DB.prepare("SELECT COUNT(DISTINCT assignment_id) n FROM payments WHERE seller_id=? AND status='approved'").bind(user.id).first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE seller_id=? AND status='pending'").bind(user.id).first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE seller_id=? AND status='approved'").bind(user.id).first()]);return json({assigned:a.n,unlocked:u.n,pending:p.n,approved:v.n});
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
  if(path==='sellers'&&method==='GET'){
   if(!admin)return json({error:'Forbidden'},403);const r=await env.DB.prepare("SELECT id,name,login_id,mobile,status,created_at FROM users WHERE role='seller' ORDER BY created_at DESC").all();return json({sellers:r.results});
  }
  if(path==='sellers'&&method==='POST'){
   if(!admin)return json({error:'Forbidden'},403);const b=await body(request);const email=String(b.email||'').trim().toLowerCase();if(!b.name||!b.loginId||!/^\S+@\S+\.\S+$/.test(email))return json({error:'Name, Login ID and valid seller email are required'},400);
   const uid=id(),salt=crypto.getRandomValues(new Uint8Array(16)),randomPassword=b64u(crypto.getRandomValues(new Uint8Array(32)))+'Aa1!',ph=await hashPassword(randomPassword,salt);
   try{await env.DB.prepare("INSERT INTO users(id,login_id,name,mobile,email,password_hash,role,status,must_change_password) VALUES(?,?,?,?,?,?, 'seller','active',0)").bind(uid,String(b.loginId).trim(),String(b.name).trim(),String(b.mobile||''),email,ph).run();}catch{return json({error:'Login ID or email already exists, or seller could not be created'},409);}return json({ok:true,id:uid});
  }
  if(path==='seller-status'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can change seller status'},403);const b=await body(request);if(!['active','suspended','blocked'].includes(b.status))return json({error:'Invalid status'},400);await env.DB.prepare("UPDATE users SET status=? WHERE id=? AND role='seller'").bind(b.status,b.sellerId).run();if(b.status!=='active')await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(b.sellerId).run();return json({ok:true});
  }
  if(path==='leads'&&method==='POST'){
   if(!admin)return json({error:'Forbidden'},403);const b=await body(request);if(!b.customerName||!b.mobile||!b.city||!b.category||!b.requirement||!Array.isArray(b.sellerIds)||!b.sellerIds.length||!b.consent||!Number.isFinite(b.price)||b.price<=0)return json({error:'Complete all fields, select sellers, and confirm customer consent'},400);
   const lid=id();await env.DB.prepare("INSERT INTO leads(id,customer_name,mobile,city,category,requirement,notes,consent_to_share,price_paise) VALUES(?,?,?,?,?,?,?,?,?)").bind(lid,b.customerName,b.mobile,b.city,b.category,b.requirement,b.notes||'',1,Math.round(b.price*100)).run();
   for(const sid of [...new Set(b.sellerIds)]){const seller=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller' AND status='active'").bind(sid).first();if(seller)await env.DB.prepare('INSERT OR IGNORE INTO assignments(id,lead_id,seller_id) VALUES(?,?,?)').bind(id(),lid,sid).run();}return json({ok:true,leadId:lid});
  }
  if(path==='leads'&&method==='GET'){
   if(admin){const r=await env.DB.prepare('SELECT l.id,l.category,l.city,l.requirement,l.price_paise,l.created_at,COUNT(a.id) assigned_count FROM leads l LEFT JOIN assignments a ON a.lead_id=l.id GROUP BY l.id ORDER BY l.created_at DESC LIMIT 300').all();return json({leads:r.results});}
   const r=await env.DB.prepare("SELECT a.id assignment_id,l.category,l.city,l.requirement,l.price_paise,l.created_at,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='approved') THEN 1 ELSE 0 END unlocked,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='pending') THEN 1 ELSE 0 END payment_pending,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='approved') THEN l.customer_name ELSE NULL END customer_name,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='approved') THEN l.mobile ELSE NULL END mobile FROM assignments a JOIN leads l ON l.id=a.lead_id WHERE a.seller_id=? AND l.status='active' ORDER BY a.assigned_at DESC").bind(user.id).all();return json({leads:r.results});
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
),iterations=Number(it);if(alg!=='pbkdf2'||!Number.isInteger(iterations)||iterations<1||iterations>100000||!salt||!expected)return false;const actual=await derivePassword(password,unb64u(salt),iterations);return actual===expected;}catch{return false;}}
async function tokenHash(token){const d=await crypto.subtle.digest('SHA-256',enc.encode(token));return b64u(d);}
async function getUser(request,env){const cookie=request.headers.get('Cookie')||'';const token=cookie.match(/(?:^|;\s*)sis_session=([^;]+)/)?.[1];if(!token)return null;const th=await tokenHash(decodeURIComponent(token));const row=await env.DB.prepare('SELECT u.id,u.login_id,u.name,u.role,u.status,u.must_change_password,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').bind(th).first();if(!row||row.expires_at<Date.now()||row.status!=='active')return null;return row;}
async function body(req){try{return await req.json();}catch{return {};}}
function cookie(value,maxAge){return `sis_session=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;}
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
   if(!sent.ok){await env.DB.prepare('DELETE FROM login_otps WHERE email=?').bind(email).run();return json({error:'Could not send OTP. Please try again later.'},502);}
   const result=await sent.json().catch(()=>({ok:false}));
   if(!result.ok){await env.DB.prepare('DELETE FROM login_otps WHERE email=?').bind(email).run();return json({error:'Could not send OTP. Please try again later.'},502);}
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
   return new Response(JSON.stringify({id:row.user_id,loginId:row.login_id,name:row.name,role:row.role,mustChangePassword:false}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':cookie(token,7*24*60*60)}});
  }
  if(path==='login'&&method==='POST'){
   const b=await body(request);if(!b.loginId||!b.password)return json({error:'Login ID and password required'},400);
   const u=await env.DB.prepare('SELECT * FROM users WHERE login_id=?').bind(String(b.loginId).trim()).first();
   if(!u||u.status!=='active'||!(await verifyPassword(String(b.password),u.password_hash)))return json({error:'Invalid login details or account is not active'},401);
   const token=b64u(crypto.getRandomValues(new Uint8Array(32))),th=await tokenHash(token),expires=Date.now()+7*24*60*60*1000;
   await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(th,u.id,expires).run();
   return new Response(JSON.stringify({id:u.id,loginId:u.login_id,name:u.name,role:u.role,mustChangePassword:!!u.must_change_password}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':cookie(token,7*24*60*60)}});
  }
  if(path==='logout'&&method==='POST'){
   const c=request.headers.get('Cookie')||'',t=c.match(/(?:^|;\s*)sis_session=([^;]+)/)?.[1];if(t)await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await tokenHash(decodeURIComponent(t))).run();
   return new Response(JSON.stringify({ok:true}),{headers:{'Content-Type':'application/json','Set-Cookie':cookie('',0)}});
  }
  const user=await getUser(request,env);if(!user)return json({error:'Please log in'},401);
  if(path==='me'&&method==='GET')return json({id:user.id,loginId:user.login_id,name:user.name,role:user.role,mustChangePassword:!!user.must_change_password});
  if(user.must_change_password && !['change-password','logout','me'].includes(path))return json({error:'You must change your temporary password before continuing'},403);
  const admin=['admin','staff'].includes(user.role);
  if(path==='dashboard'&&method==='GET'){
   if(admin){const [a,u,p,v]=await Promise.all([env.DB.prepare('SELECT COUNT(*) n FROM assignments').first(),env.DB.prepare("SELECT COUNT(DISTINCT assignment_id) n FROM payments WHERE status='approved'").first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='pending'").first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='approved'").first()]);return json({assigned:a.n,unlocked:u.n,pending:p.n,approved:v.n});}
   const [a,u,p,v]=await Promise.all([env.DB.prepare('SELECT COUNT(*) n FROM assignments WHERE seller_id=?').bind(user.id).first(),env.DB.prepare("SELECT COUNT(DISTINCT assignment_id) n FROM payments WHERE seller_id=? AND status='approved'").bind(user.id).first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE seller_id=? AND status='pending'").bind(user.id).first(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE seller_id=? AND status='approved'").bind(user.id).first()]);return json({assigned:a.n,unlocked:u.n,pending:p.n,approved:v.n});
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
  if(path==='sellers'&&method==='GET'){
   if(!admin)return json({error:'Forbidden'},403);const r=await env.DB.prepare("SELECT id,name,login_id,mobile,status,created_at FROM users WHERE role='seller' ORDER BY created_at DESC").all();return json({sellers:r.results});
  }
  if(path==='sellers'&&method==='POST'){
   if(!admin)return json({error:'Forbidden'},403);const b=await body(request);const email=String(b.email||'').trim().toLowerCase();if(!b.name||!b.loginId||!/^\S+@\S+\.\S+$/.test(email))return json({error:'Name, Login ID and valid seller email are required'},400);
   const uid=id(),salt=crypto.getRandomValues(new Uint8Array(16)),randomPassword=b64u(crypto.getRandomValues(new Uint8Array(32)))+'Aa1!',ph=await hashPassword(randomPassword,salt);
   try{await env.DB.prepare("INSERT INTO users(id,login_id,name,mobile,email,password_hash,role,status,must_change_password) VALUES(?,?,?,?,?,?, 'seller','active',0)").bind(uid,String(b.loginId).trim(),String(b.name).trim(),String(b.mobile||''),email,ph).run();}catch{return json({error:'Login ID or email already exists, or seller could not be created'},409);}return json({ok:true,id:uid});
  }
  if(path==='seller-status'&&method==='POST'){
   if(user.role!=='admin')return json({error:'Only Super Admin can change seller status'},403);const b=await body(request);if(!['active','suspended','blocked'].includes(b.status))return json({error:'Invalid status'},400);await env.DB.prepare("UPDATE users SET status=? WHERE id=? AND role='seller'").bind(b.status,b.sellerId).run();if(b.status!=='active')await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(b.sellerId).run();return json({ok:true});
  }
  if(path==='leads'&&method==='POST'){
   if(!admin)return json({error:'Forbidden'},403);const b=await body(request);if(!b.customerName||!b.mobile||!b.city||!b.category||!b.requirement||!Array.isArray(b.sellerIds)||!b.sellerIds.length||!b.consent||!Number.isFinite(b.price)||b.price<=0)return json({error:'Complete all fields, select sellers, and confirm customer consent'},400);
   const lid=id();await env.DB.prepare("INSERT INTO leads(id,customer_name,mobile,city,category,requirement,notes,consent_to_share,price_paise) VALUES(?,?,?,?,?,?,?,?,?)").bind(lid,b.customerName,b.mobile,b.city,b.category,b.requirement,b.notes||'',1,Math.round(b.price*100)).run();
   for(const sid of [...new Set(b.sellerIds)]){const seller=await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='seller' AND status='active'").bind(sid).first();if(seller)await env.DB.prepare('INSERT OR IGNORE INTO assignments(id,lead_id,seller_id) VALUES(?,?,?)').bind(id(),lid,sid).run();}return json({ok:true,leadId:lid});
  }
  if(path==='leads'&&method==='GET'){
   if(admin){const r=await env.DB.prepare('SELECT l.id,l.category,l.city,l.requirement,l.price_paise,l.created_at,COUNT(a.id) assigned_count FROM leads l LEFT JOIN assignments a ON a.lead_id=l.id GROUP BY l.id ORDER BY l.created_at DESC LIMIT 300').all();return json({leads:r.results});}
   const r=await env.DB.prepare("SELECT a.id assignment_id,l.category,l.city,l.requirement,l.price_paise,l.created_at,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='approved') THEN 1 ELSE 0 END unlocked,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='pending') THEN 1 ELSE 0 END payment_pending,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='approved') THEN l.customer_name ELSE NULL END customer_name,CASE WHEN EXISTS(SELECT 1 FROM payments p WHERE p.assignment_id=a.id AND p.status='approved') THEN l.mobile ELSE NULL END mobile FROM assignments a JOIN leads l ON l.id=a.lead_id WHERE a.seller_id=? AND l.status='active' ORDER BY a.assigned_at DESC").bind(user.id).all();return json({leads:r.results});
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
