const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const fail = (message, status = 400) => json({ error: message }, status);
const cookie = (token, maxAge = 60 * 60 * 24 * 14) => `sis_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const enc = new TextEncoder();
const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, "0")).join("");
const unhex = s => new Uint8Array((s.match(/.{2}/g) || []).map(x => parseInt(x, 16)));
async function hashPassword(password, saltHex) {
  const salt = saltHex ? unhex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return `pbkdf2$100000$${hex(salt)}$${hex(bits)}`;
}
async function verifyPassword(password, stored) {
  const p = String(stored || "").split("$");
  if (p.length !== 4 || p[0] !== "pbkdf2" || p[1] !== "100000") return false;
  const actual = await hashPassword(password, p[2]);
  const a = unhex(actual.split("$")[3]), b = unhex(p[3]);
  if (a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]; return diff === 0;
}
async function sessionUser(request, env) {
  const raw = (request.headers.get("cookie") || "").split(";").map(x => x.trim()).find(x => x.startsWith("sis_session="))?.slice(12);
  if (!raw) return null;
  const digest = hex(await crypto.subtle.digest("SHA-256", enc.encode(raw)));
  return env.DB.prepare("SELECT u.id,u.email,u.name,u.phone,u.role,u.status,s.id AS store_id,s.name AS store_name,s.status AS store_status FROM sessions x JOIN users u ON u.id=x.user_id LEFT JOIN stores s ON s.owner_id=u.id WHERE x.token_hash=? AND x.expires_at>? AND u.status IN ('active','pending')").bind(digest, Math.floor(Date.now()/1000)).first();
}
async function requireRole(request, env, roles) {
  const user = await sessionUser(request, env);
  if (!user) throw new Error("AUTH");
  if (!roles.includes(user.role)) throw new Error("FORBIDDEN");
  if (user.status !== "active" && user.role !== "seller") throw new Error("INACTIVE");
  return user;
}
export async function onRequest({ request, env }) {
  if (!env.DB) return fail("Database binding DB is not configured.", 503);
  const url = new URL(request.url), path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS", "access-control-allow-headers": "content-type" } });
  try {
    if (path === "/api/health" && request.method === "GET") {
      const r = await env.DB.prepare("SELECT 1 AS ok").first();
      return json({ ok: !!r?.ok, service: "SIS Marketplace API" });
    }
    if (path === "/api/categories" && request.method === "GET") {
      const rows=await env.DB.prepare("SELECT id,name,slug,icon FROM categories ORDER BY name").all();
      return json({categories:rows.results||[]});
    }
    if (path === "/api/products" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT p.id,p.name,p.description,p.price_paise,p.mrp_paise,p.stock,p.image_url,p.is_demo,c.name AS category,s.name AS seller,s.slug AS store_slug,CASE WHEN p.is_demo=1 THEN 1 ELSE 0 END AS test_checkout_enabled FROM products p JOIN stores s ON s.id=p.store_id JOIN users su ON su.id=s.owner_id LEFT JOIN categories c ON c.id=p.category_id WHERE p.status='active' AND s.status='active' AND p.stock>0 ORDER BY p.created_at DESC LIMIT 100").all();
      return json({ products: rows.results || [] });
    }
    if (path === "/api/admin/bootstrap" && request.method === "POST") {
      if (!env.SIS_ADMIN_BOOTSTRAP_KEY) return fail("Admin setup is not configured.",503);
      const supplied=request.headers.get("x-sis-setup-key")||"";
      const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(supplied)),crypto.subtle.digest("SHA-256",enc.encode(env.SIS_ADMIN_BOOTSTRAP_KEY))]);
      const aa=new Uint8Array(a),bb=new Uint8Array(b);let diff=0;for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
      if(diff!==0)return fail("Invalid setup key.",403);
      const existing=await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin'").first();
      if(existing.n>0)return fail("Admin setup has already been completed.",409);
      const bdy=await request.json(),email=String(bdy.email||"").trim().toLowerCase(),name=String(bdy.name||"SIS Administrator").trim(),password=String(bdy.password||"");
      if(!/^\S+@\S+\.\S+$/.test(email)||name.length<2||password.length<12)return fail("Enter a valid email, name and password of at least 12 characters.");
      const exists=await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();if(exists)return fail("This email is already registered.",409);
      await env.DB.prepare("INSERT INTO users(id,email,password_hash,name,role,status) VALUES(?,?,?,?, 'admin','active')").bind(crypto.randomUUID(),email,await hashPassword(password),name).run();
      return json({ok:true,message:"SIS administrator created. Sign in through Admin Login."},201);
    }
    if (path === "/api/admin/reset-password" && request.method === "POST") {
      if (!env.SIS_ADMIN_BOOTSTRAP_KEY) return fail("Admin password reset is not configured.",503);
      const bdy=await request.json();
      const supplied=String(bdy.setup_key||"");
      const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(supplied)),crypto.subtle.digest("SHA-256",enc.encode(env.SIS_ADMIN_BOOTSTRAP_KEY))]);
      const aa=new Uint8Array(a),bb=new Uint8Array(b);let diff=0;for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
      if(diff!==0)return fail("Invalid setup key.",403);
      const email=String(bdy.email||"").trim().toLowerCase(),password=String(bdy.new_password||"");
      if(!/^\S+@\S+\.\S+$/.test(email)||password.length<12)return fail("Enter the admin email and a new password of at least 12 characters.");
      const admin=await env.DB.prepare("SELECT id FROM users WHERE email=? AND role='admin'").bind(email).first();
      if(!admin)return fail("Admin account not found for this email.",404);
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await hashPassword(password),admin.id),
        env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(admin.id)
      ]);
      return json({ok:true,message:"Admin password reset successfully. Sign in with your new password."});
    }
    if (path === "/api/admin/otp/send" && request.method === "POST") {
      const email = "sureshintergratedservices@gmail.com";
      const b = await request.json().catch(() => ({}));
      if (String(b.email || "").trim().toLowerCase() !== email) return fail("Only the registered SIS admin email can receive an OTP.", 403);
      if (!env.SIS_ADMIN_OTP_SCRIPT_URL || !env.SIS_ADMIN_OTP_SECRET) return fail("Admin OTP email is not configured yet. Contact SIS setup.", 503);
      const admin = await env.DB.prepare("SELECT id FROM users WHERE email=? AND role='admin' AND status='active'").bind(email).first();
      if (!admin) return fail("SIS admin account was not found or is inactive.", 404);
      const now = Math.floor(Date.now()/1000);
      const prior = await env.DB.prepare("SELECT last_sent_at FROM admin_login_otps WHERE email=?").bind(email).first();
      if (prior && now - Number(prior.last_sent_at) < 60) return fail("Please wait 60 seconds before requesting another OTP.", 429);
      const otp = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
      const digest = hex(await crypto.subtle.digest("SHA-256", enc.encode(email + ":" + otp + ":" + env.SIS_ADMIN_OTP_SECRET)));
      const response = await fetch(env.SIS_ADMIN_OTP_SCRIPT_URL, { method:"POST", redirect:"follow", headers:{"content-type":"application/json"}, body:JSON.stringify({secret:env.SIS_ADMIN_OTP_SECRET,otp}) });
      if (!response.ok) { console.error(JSON.stringify({message:"SIS OTP mail endpoint rejected request",status:response.status,contentType:response.headers.get("content-type")||""})); return fail("OTP email service returned HTTP " + response.status + ". Check the Google Apps Script web-app deployment permissions and URL.", 502); }
      const mailResult = await response.json().catch(() => null);
      if (!mailResult || mailResult.ok !== true) {
        const reason = String(mailResult?.error || mailResult?.message || "Apps Script returned ok:false or invalid JSON").slice(0, 240);
        console.error(JSON.stringify({message:"SIS OTP mail was not confirmed",reason}));
        return fail("Apps Script error: " + reason, 502);
      }
      await env.DB.prepare("INSERT INTO admin_login_otps(email,otp_hash,expires_at,attempts,last_sent_at) VALUES(?,?,?,0,?) ON CONFLICT(email) DO UPDATE SET otp_hash=excluded.otp_hash,expires_at=excluded.expires_at,attempts=0,last_sent_at=excluded.last_sent_at").bind(email,digest,now+300,now).run();
      return json({ok:true,message:"OTP sent to your SIS Gmail. It expires in 5 minutes."});
    }
    if (path === "/api/admin/otp/verify" && request.method === "POST") {
      const email = "sureshintergratedservices@gmail.com";
      const b = await request.json().catch(() => ({}));
      const otp = String(b.otp || "").trim();
      if (String(b.email || "").trim().toLowerCase() !== email || !/^\d{6}$/.test(otp)) return fail("Enter the six-digit OTP sent to the SIS admin email.");
      const row = await env.DB.prepare("SELECT otp_hash,expires_at,attempts FROM admin_login_otps WHERE email=?").bind(email).first();
      const now = Math.floor(Date.now()/1000);
      if (!row || Number(row.expires_at) < now) { await env.DB.prepare("DELETE FROM admin_login_otps WHERE email=?").bind(email).run(); return fail("OTP expired. Request a new OTP.", 401); }
      if (Number(row.attempts) >= 5) { await env.DB.prepare("DELETE FROM admin_login_otps WHERE email=?").bind(email).run(); return fail("Too many incorrect attempts. Request a new OTP.", 429); }
      const digest = hex(await crypto.subtle.digest("SHA-256", enc.encode(email + ":" + otp + ":" + env.SIS_ADMIN_OTP_SECRET)));
      if (digest !== row.otp_hash) { await env.DB.prepare("UPDATE admin_login_otps SET attempts=attempts+1 WHERE email=?").bind(email).run(); return fail("Incorrect OTP. Please check the email and try again.", 401); }
      const admin = await env.DB.prepare("SELECT id FROM users WHERE email=? AND role='admin' AND status='active'").bind(email).first();
      if (!admin) return fail("SIS admin account was not found or is inactive.", 404);
      await env.DB.prepare("DELETE FROM admin_login_otps WHERE email=?").bind(email).run();
      const token = hex(crypto.getRandomValues(new Uint8Array(32)));
      const tokenHash = hex(await crypto.subtle.digest("SHA-256", enc.encode(token)));
      const expires = now + 1209600;
      await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(tokenHash,admin.id,expires).run();
      return json({ok:true,role:"admin",message:"Admin login successful."},200,{"set-cookie":cookie(token)});
    }
    if (path === "/api/auth/register" && request.method === "POST") {
      const b = await request.json();
      const email = String(b.email || "").trim().toLowerCase(), name = String(b.name || "").trim(), password = String(b.password || ""), phone = String(b.phone || "").replace(/\D/g,"");
      const role = b.role === "seller" ? "seller" : "customer";
      const storeName = String(b.store_name || "").trim();
      if (!/^\S+@\S+\.\S+$/.test(email) || name.length < 2 || password.length < 10 || (phone && phone.length !== 10) || (role === "seller" && storeName.length < 2)) return fail("Valid email, name, optional 10-digit phone, password (10+ characters), and seller store name are required.");
      const exists = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
      if (exists) return fail("This email is already registered.", 409);
      const id = crypto.randomUUID(), pw = await hashPassword(password);
      try {
        await env.DB.prepare("INSERT INTO users(id,email,password_hash,name,phone,role,status) VALUES(?,?,?,?,?,?,?)").bind(id,email,pw,name,phone || null,role,role === "seller" ? "pending" : "active").run();
        if (role === "seller") {
          const slug = storeName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,40) + "-" + id.slice(0,6);
          await env.DB.prepare("INSERT INTO stores(id,owner_id,name,slug,description) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),id,storeName,slug,String(b.store_description || "").slice(0,500)).run();
          return json({ ok:true, message:"Seller application submitted. Admin approval is pending." },201);
        }
        const token=hex(crypto.getRandomValues(new Uint8Array(32))),digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(token))),expires=Math.floor(Date.now()/1000)+1209600;
        await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(digest,id,expires).run();
        return json({ok:true,message:"Customer account created and signed in.",user:{id,email,name,phone:phone||null,role:"customer",status:"active"}},201,{"set-cookie":cookie(token)});
      } catch(e) {
        const duplicate=await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first().catch(()=>null);
        if(duplicate)return fail("This email is already registered. Please sign in instead.",409);
        console.error(JSON.stringify({message:"Customer registration failed",error:String(e)}));
        return fail("We could not create your account right now. Please check your details and try again.",500);
      }
    }
    if (path === "/api/customer/otp/send" && request.method === "POST") {
      const b=await request.json().catch(()=>({})),email=String(b.email||"").trim().toLowerCase(),name=String(b.name||"").trim().slice(0,100),phone=String(b.phone||"").replace(/\D/g,"");
      if(!/^\S+@\S+\.\S+$/.test(email))return fail("Enter a valid Gmail/email address.");
      const existing=await env.DB.prepare("SELECT id,role,status FROM users WHERE email=?").bind(email).first();
      if(existing&&(existing.role!=="customer"))return fail("This email belongs to a partner/admin account. Use the partner login.",403);
      if(existing&&(existing.status==="suspended"||existing.status==="blocked"))return fail("This customer account is disabled. Contact SIS support.",403);
      if(!existing&&(name.length<2||phone.length!==10))return fail("For a new customer, enter your full name and 10-digit mobile number.");
      if(!env.SIS_ADMIN_OTP_SCRIPT_URL||!env.SIS_ADMIN_OTP_SECRET)return fail("Customer Gmail OTP sender is not configured yet. SIS setup is required.",503);
      const now=Math.floor(Date.now()/1000),prior=await env.DB.prepare("SELECT last_sent_at FROM customer_login_otps WHERE email=?").bind(email).first();
      if(prior&&now-Number(prior.last_sent_at)<60)return fail("Please wait 60 seconds before requesting another OTP.",429);
      const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,"0");
      const response=await fetch(env.SIS_ADMIN_OTP_SCRIPT_URL,{method:"POST",redirect:"follow",headers:{"content-type":"application/json"},body:JSON.stringify({secret:env.SIS_ADMIN_OTP_SECRET,to:email,email,otp,purpose:"customer_login",name:existing?undefined:name})});
      if(!response.ok)return fail("Customer email service returned HTTP "+response.status+". Check the Google Apps Script deployment.",502);
      const mailResult=await response.json().catch(()=>null);
      if(!mailResult||mailResult.ok!==true)return fail("Customer email service did not confirm delivery. "+String(mailResult?.error||mailResult?.message||"Invalid response").slice(0,180),502);
      const digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(email+":"+otp+":"+env.SIS_ADMIN_OTP_SECRET)));
      await env.DB.prepare("INSERT INTO customer_login_otps(email,otp_hash,expires_at,attempts,last_sent_at,full_name,phone) VALUES(?,?,?,0,?,?,?) ON CONFLICT(email) DO UPDATE SET otp_hash=excluded.otp_hash,expires_at=excluded.expires_at,attempts=0,last_sent_at=excluded.last_sent_at,full_name=excluded.full_name,phone=excluded.phone").bind(email,digest,now+300,now,existing?null:name||null,existing?null:phone||null).run();
      return json({ok:true,message:"OTP sent to "+email+". It expires in 5 minutes."});
    }
    if (path === "/api/customer/otp/verify" && request.method === "POST") {
      const b=await request.json().catch(()=>({})),email=String(b.email||"").trim().toLowerCase(),otp=String(b.otp||"").trim();
      if(!/^\S+@\S+\.\S+$/.test(email)||!/^\d{6}$/.test(otp))return fail("Enter the email address and six-digit OTP.");
      const row=await env.DB.prepare("SELECT otp_hash,expires_at,attempts,full_name,phone FROM customer_login_otps WHERE email=?").bind(email).first(),now=Math.floor(Date.now()/1000);
      if(!row||Number(row.expires_at)<now){await env.DB.prepare("DELETE FROM customer_login_otps WHERE email=?").bind(email).run();return fail("OTP expired. Request a new OTP.",401);}
      if(Number(row.attempts)>=5){await env.DB.prepare("DELETE FROM customer_login_otps WHERE email=?").bind(email).run();return fail("Too many incorrect attempts. Request a new OTP.",429);}
      const digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(email+":"+otp+":"+env.SIS_ADMIN_OTP_SECRET)));
      if(digest!==row.otp_hash){await env.DB.prepare("UPDATE customer_login_otps SET attempts=attempts+1 WHERE email=?").bind(email).run();return fail("Incorrect OTP. Please try again.",401);}
      let user=await env.DB.prepare("SELECT id,email,name,phone,role,status FROM users WHERE email=?").bind(email).first();
      if(!user){
        if(!row.full_name||!row.phone)return fail("Customer details are missing. Request a new OTP with your name and mobile number.",400);
        const id=crypto.randomUUID(),randomPassword=hex(crypto.getRandomValues(new Uint8Array(32))),passwordHash=await hashPassword(randomPassword);
        try{await env.DB.prepare("INSERT INTO users(id,email,password_hash,name,phone,role,status) VALUES(?,?,?,?,?,'customer','active')").bind(id,email,passwordHash,row.full_name,row.phone).run();}
        catch(e){user=await env.DB.prepare("SELECT id,email,name,phone,role,status FROM users WHERE email=?").bind(email).first();if(!user)throw e;}
        if(!user)user=await env.DB.prepare("SELECT id,email,name,phone,role,status FROM users WHERE email=?").bind(email).first();
      }
      if(!user||user.role!=="customer")return fail("This email is not registered as a customer.",403);
      if(user.status!=="active")return fail("This customer account is disabled. Contact SIS support.",403);
      await env.DB.prepare("DELETE FROM customer_login_otps WHERE email=?").bind(email).run();
      const token=hex(crypto.getRandomValues(new Uint8Array(32))),tokenHash=hex(await crypto.subtle.digest("SHA-256",enc.encode(token))),expires=Math.floor(Date.now()/1000)+1209600;
      await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(tokenHash,user.id,expires).run();
      return json({ok:true,role:"customer",message:"Email verified. You are signed in.",user:{id:user.id,email:user.email,name:user.name,phone:user.phone,role:"customer"}},200,{"set-cookie":cookie(token)});
    }
    if (path === "/api/auth/login" && request.method === "POST") {
      const b = await request.json(), email = String(b.email || "").trim().toLowerCase(), password = String(b.password || "");
      const user = await env.DB.prepare("SELECT id,email,password_hash,status,role FROM users WHERE email=?").bind(email).first();
      if (!user || !(await verifyPassword(password,user.password_hash))) return fail("Email or password is incorrect.", 401);
      if (user.role === "admin") return fail("Admin login now uses Gmail OTP. Open the Admin Login page and request an OTP.", 403);
      if (user.status === "suspended" || user.status === "blocked") return fail("This account is disabled. Contact SIS support.", 403);
      const tokenBytes = crypto.getRandomValues(new Uint8Array(32)), token = hex(tokenBytes), digest = hex(await crypto.subtle.digest("SHA-256",enc.encode(token))), expires = Math.floor(Date.now()/1000)+1209600;
      await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(digest,user.id,expires).run();
      return json({ ok:true, role:user.role, status:user.status, message:user.role === "seller" && user.status === "pending" ? "Seller account awaiting admin approval." : "Signed in." },200,{ "set-cookie":cookie(token) });
    }
    if (path === "/api/auth/change-password" && request.method === "POST") {
      const u=await sessionUser(request,env);if(!u)return fail("Please sign in.",401);
      const b=await request.json(),oldPassword=String(b.old_password||""),newPassword=String(b.new_password||"");
      const row=await env.DB.prepare("SELECT password_hash FROM users WHERE id=?").bind(u.id).first();
      if(!row||!(await verifyPassword(oldPassword,row.password_hash)))return fail("Current password is incorrect.",401);
      if(newPassword.length<10)return fail("New password must be at least 10 characters.");
      await env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await hashPassword(newPassword),u.id).run();
      await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(u.id).run();
      return json({ok:true,message:"Password updated. Please sign in again."},200,{"set-cookie":cookie("",0)});
    }
    if (path === "/api/auth/logout" && request.method === "POST") {
      const raw=(request.headers.get("cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("sis_session="))?.slice(12);
      if(raw){const d=hex(await crypto.subtle.digest("SHA-256",enc.encode(raw)));await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(d).run();}
      return json({ok:true},200,{"set-cookie":cookie("",0)});
    }
    if (path === "/api/me" && request.method === "GET") {
      const u=await sessionUser(request,env); if(!u)return fail("Please sign in.",401);
      const {password_hash,...safe}=u; return json({user:safe});
    }
    if (path === "/api/customer/addresses" && request.method === "GET") {
      const u=await requireRole(request,env,["customer"]);
      const rows=await env.DB.prepare("SELECT id,label,recipient_name,phone,address,latitude,longitude,is_default,created_at FROM customer_addresses WHERE customer_id=? ORDER BY is_default DESC,created_at DESC").bind(u.id).all();
      return json({addresses:rows.results||[]});
    }
    if (path === "/api/customer/addresses" && request.method === "POST") {
      const u=await requireRole(request,env,["customer"]),b=await request.json();
      const label=String(b.label||"Home").trim().slice(0,30),name=String(b.recipient_name||"").trim().slice(0,100),phone=String(b.phone||"").replace(/\D/g,""),address=String(b.address||"").trim().slice(0,500),latitude=b.latitude==null?null:Number(b.latitude),longitude=b.longitude==null?null:Number(b.longitude);
      if(name.length<2||phone.length!==10||address.length<8)return fail("Enter recipient name, valid 10-digit phone and complete address.");if((latitude===null)!==(longitude===null)||(latitude!==null&&(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)))return fail("Invalid GPS coordinates.");
      const existing=await env.DB.prepare("SELECT id FROM customer_addresses WHERE customer_id=? AND phone=? AND address=? LIMIT 1").bind(u.id,phone,address).first();
      if(existing){if(b.is_default)await env.DB.batch([env.DB.prepare("UPDATE customer_addresses SET is_default=0 WHERE customer_id=?").bind(u.id),env.DB.prepare("UPDATE customer_addresses SET is_default=1 WHERE id=? AND customer_id=?").bind(existing.id,u.id)]);return json({ok:true,id:existing.id,existing:true});}
      const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM customer_addresses WHERE customer_id=?").bind(u.id).first();
      if(Number(count?.n||0)>=10)return fail("You can save up to 10 delivery addresses.");
      const id=crypto.randomUUID(),makeDefault=!!b.is_default||Number(count?.n||0)===0;
      const statements=[];if(makeDefault)statements.push(env.DB.prepare("UPDATE customer_addresses SET is_default=0 WHERE customer_id=?").bind(u.id));
      statements.push(env.DB.prepare("INSERT INTO customer_addresses(id,customer_id,label,recipient_name,phone,address,latitude,longitude,is_default) VALUES(?,?,?,?,?,?,?,?,?)").bind(id,u.id,label||"Home",name,phone,address,latitude,longitude,makeDefault?1:0));
      await env.DB.batch(statements);return json({ok:true,id},201);
    }
    if (path.startsWith("/api/customer/addresses/") && request.method === "PATCH") {
      const u=await requireRole(request,env,["customer"]),id=path.split("/").pop(),b=await request.json();
      const row=await env.DB.prepare("SELECT id FROM customer_addresses WHERE id=? AND customer_id=?").bind(id,u.id).first();if(!row)return fail("Address not found.",404);
      const label=String(b.label||"Home").trim().slice(0,30),name=String(b.recipient_name||"").trim().slice(0,100),phone=String(b.phone||"").replace(/\D/g,""),address=String(b.address||"").trim().slice(0,500),latitude=b.latitude==null?null:Number(b.latitude),longitude=b.longitude==null?null:Number(b.longitude);
      if(name.length<2||phone.length!==10||address.length<8)return fail("Enter recipient name, valid 10-digit phone and complete address.");if((latitude===null)!==(longitude===null)||(latitude!==null&&(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)))return fail("Invalid GPS coordinates.");
      const statements=[];if(b.is_default)statements.push(env.DB.prepare("UPDATE customer_addresses SET is_default=0 WHERE customer_id=?").bind(u.id));
      statements.push(env.DB.prepare("UPDATE customer_addresses SET label=?,recipient_name=?,phone=?,address=?,latitude=?,longitude=?,is_default=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND customer_id=?").bind(label||"Home",name,phone,address,latitude,longitude,b.is_default?1:0,id,u.id));
      await env.DB.batch(statements);return json({ok:true});
    }
    if (path.startsWith("/api/customer/addresses/") && request.method === "DELETE") {
      const u=await requireRole(request,env,["customer"]),id=path.split("/").pop();
      const row=await env.DB.prepare("SELECT is_default FROM customer_addresses WHERE id=? AND customer_id=?").bind(id,u.id).first();if(!row)return fail("Address not found.",404);
      await env.DB.prepare("DELETE FROM customer_addresses WHERE id=? AND customer_id=?").bind(id,u.id).run();
      if(row.is_default){const next=await env.DB.prepare("SELECT id FROM customer_addresses WHERE customer_id=? ORDER BY created_at DESC LIMIT 1").bind(u.id).first();if(next)await env.DB.prepare("UPDATE customer_addresses SET is_default=1 WHERE id=? AND customer_id=?").bind(next.id,u.id).run();}
      return json({ok:true});
    }
    if (path === "/api/seller/products" && request.method === "GET") {
      const u=await requireRole(request,env,["seller"]);
      const rows=await env.DB.prepare("SELECT id,name,description,price_paise,mrp_paise,stock,image_url,status,created_at FROM products WHERE store_id=? ORDER BY created_at DESC").bind(u.store_id).all();
      return json({products:rows.results||[],store_status:u.store_status});
    }
    if (path === "/api/seller/products" && request.method === "POST") {
      const u=await requireRole(request,env,["seller"]); if(u.status!=="active"||u.store_status!=="active")return fail("Your seller/store account must be approved before listing products.",403);
      const b=await request.json(),name=String(b.name||"").trim(),price=Math.round(Number(b.price)*100),mrp=b.mrp===""||b.mrp==null?null:Math.round(Number(b.mrp)*100),stock=Math.floor(Number(b.stock)),image=String(b.image_url||"").trim().slice(0,1000);
      if(name.length<2||name.length>120||!Number.isFinite(price)||price<=0||!Number.isInteger(stock)||stock<0||(mrp!==null&&(!Number.isFinite(mrp)||mrp<price)))return fail("Enter a product name, valid selling price, MRP and stock quantity.");
      if(image&&!/^https:\/\//i.test(image))return fail("Product image must use a secure HTTPS image URL.");
      const cat=await env.DB.prepare("SELECT id FROM categories WHERE name=?").bind(String(b.category||"")).first();
      const id=crypto.randomUUID();
      await env.DB.prepare("INSERT INTO products(id,store_id,category_id,name,description,price_paise,mrp_paise,stock,image_url,status) VALUES(?,?,?,?,?,?,?,?,?, 'draft')").bind(id,u.store_id,cat?.id||null,name,String(b.description||"").slice(0,1000),price,mrp,stock,image||null).run();
      return json({ok:true,id,message:"Product saved as draft; admin approval required."},201);
    }
    if (path === "/api/seller/orders" && request.method === "GET") {
      const u=await requireRole(request,env,["seller"]);
      if(!u.store_id)return fail("Seller store was not found.",404);
      const rows=await env.DB.prepare("SELECT o.id AS order_id,o.order_number,o.status AS order_status,o.total_paise,o.created_at,oi.status AS item_status,oi.quantity,oi.unit_price_paise,(oi.quantity*oi.unit_price_paise) AS line_total_paise,p.name AS product_name,cu.name AS customer_name FROM order_items oi JOIN orders o ON o.id=oi.order_id JOIN products p ON p.id=oi.product_id JOIN users cu ON cu.id=o.customer_id WHERE oi.store_id=? ORDER BY o.created_at DESC LIMIT 150").bind(u.store_id).all();
      return json({orders:rows.results||[]});
    }
    if (path.startsWith("/api/seller/orders/") && request.method === "PATCH") {
      const u=await requireRole(request,env,["seller"]);
      if(u.status!=="active"||u.store_status!=="active")return fail("Your seller/store account must be approved before processing orders.",403);
      const orderId=decodeURIComponent(path.split("/").pop()),b=await request.json(),status=String(b.status||"");
      if(!["confirmed","packed","rejected"].includes(status))return fail("Choose Accept, Mark packed or Reject.");
      const item=await env.DB.prepare("SELECT id FROM order_items WHERE order_id=? AND store_id=? LIMIT 1").bind(orderId,u.store_id).first();
      if(!item)return fail("This order does not belong to your store.",404);
      if(status==="confirmed"){
        const r=await env.DB.prepare("UPDATE order_items SET status='confirmed' WHERE order_id=? AND store_id=? AND status='placed'").bind(orderId,u.store_id).run();
        if(!r.meta?.changes)return fail("This order is no longer waiting for acceptance.",409);
        await env.DB.prepare("UPDATE orders SET status='confirmed' WHERE id=? AND status='placed'").bind(orderId).run();
      }else if(status==="packed"){
        const r=await env.DB.prepare("UPDATE order_items SET status='packed' WHERE order_id=? AND store_id=? AND status='confirmed'").bind(orderId,u.store_id).run();
        if(!r.meta?.changes)return fail("Accept the order before marking it packed.",409);
        const pending=await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items WHERE order_id=? AND status NOT IN ('packed','cancelled')").bind(orderId).first();
        if(Number(pending?.n||0)===0)await env.DB.prepare("UPDATE orders SET status='packed' WHERE id=? AND status IN ('placed','confirmed')").bind(orderId).run();
      }else{
        const r=await env.DB.prepare("UPDATE order_items SET status='cancelled' WHERE order_id=? AND store_id=? AND status IN ('placed','confirmed')").bind(orderId,u.store_id).run();
        if(!r.meta?.changes)return fail("This order can no longer be rejected.",409);
        const remaining=await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items WHERE order_id=? AND status!='cancelled'").bind(orderId).first();
        if(Number(remaining?.n||0)===0)await env.DB.prepare("UPDATE orders SET status='cancelled' WHERE id=? AND status NOT IN ('shipped','delivered')").bind(orderId).run();
      }
      return json({ok:true,message:status==="confirmed"?"Order accepted.":status==="packed"?"Order marked packed.":"Order rejected."});
    }
    if (path === "/api/orders" && request.method === "POST") {
      const u=await requireRole(request,env,["customer"]),b=await request.json(),items=Array.isArray(b.items)?b.items:[];
      if(!items.length||items.length>30)return fail("Cart is empty or too large.");
      const address=String(b.address||"").trim(),phone=String(b.phone||"").replace(/\D/g,"");
      if(address.length<8||phone.length!==10)return fail("Complete address and 10-digit phone are required.");const latitude=b.latitude==null?null:Number(b.latitude),longitude=b.longitude==null?null:Number(b.longitude);if((latitude===null)!==(longitude===null)||(latitude!==null&&(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)))return fail("Invalid GPS coordinates.");
      const orderId=crypto.randomUUID(),orderNumber="SIS"+Date.now().toString().slice(-8);let subtotal=0,prepared=[],reserved=[];
      for(const item of items){const id=String(item.product_id||""),qty=Math.floor(Number(item.quantity));if(!id||qty<1||qty>10000)return fail("Invalid cart item.");const p=await env.DB.prepare("SELECT p.id,p.store_id,p.price_paise,p.stock,p.is_demo,p.name,su.role AS store_owner_role FROM products p JOIN stores s ON s.id=p.store_id JOIN users su ON su.id=s.owner_id WHERE p.id=? AND p.status='active' AND s.status='active'").bind(id).first();if(!p||(!p.is_demo&&p.stock<qty))return fail("A product is unavailable or has insufficient stock.",409);if(p.is_demo&&b.test_mode!==true)return fail("Demo products can only be ordered in Test Mode.",409);if(!p.is_demo&&b.test_mode===true)return fail("Test Mode accepts demo products only. Remove real products from the cart.",409);subtotal+=p.price_paise*qty;prepared.push({p,qty});}
      const isTestOrder=b.test_mode===true;
      if(!isTestOrder){
        try{
          for(const x of prepared){
            const r=await env.DB.prepare("UPDATE products SET stock=stock-? WHERE id=? AND stock>=? AND status='active' AND store_id IN (SELECT id FROM stores WHERE status='active')").bind(x.qty,x.p.id,x.qty).run();
            if(!r.meta?.changes){for(const y of reserved)await env.DB.prepare("UPDATE products SET stock=stock+? WHERE id=?").bind(y.qty,y.p.id).run();return fail("Stock changed while checking out. Please refresh your cart.",409);}
            reserved.push(x);
          }
        }catch(e){for(const y of reserved)await env.DB.prepare("UPDATE products SET stock=stock+? WHERE id=?").bind(y.qty,y.p.id).run();throw e;}
      }
      const statements=[env.DB.prepare("INSERT INTO orders(id,customer_id,order_number,subtotal_paise,delivery_paise,total_paise,address_json,payment_status) VALUES(?,?,?,?,?,?,?,?)").bind(orderId,u.id,orderNumber,subtotal,0,subtotal,JSON.stringify({address,phone,latitude,longitude,test_mode:isTestOrder}),isTestOrder?"test":"pending")];
      for(const x of prepared)statements.push(env.DB.prepare("INSERT INTO order_items(id,order_id,product_id,store_id,quantity,unit_price_paise) VALUES(?,?,?,?,?,?)").bind(crypto.randomUUID(),orderId,x.p.id,x.p.store_id,x.qty,x.p.price_paise));
      try{await env.DB.batch(statements);}catch(e){for(const x of reserved)await env.DB.prepare("UPDATE products SET stock=stock+? WHERE id=?").bind(x.qty,x.p.id).run();console.error(JSON.stringify({message:"order batch failed",error:String(e)}));return fail("Could not place order. Please retry.",409);}
      return json({ok:true,order_number:orderNumber,total_paise:subtotal,status:"placed",payment:isTestOrder?"test_mode_no_payment_no_stock_deduction":"cash_on_delivery",test_mode:isTestOrder},201);
    }
    if(path.startsWith("/api/orders/")&&path.endsWith("/delivery-otp")&&request.method==="POST"){
      const u=await requireRole(request,env,["customer"]),id=path.split("/")[3],order=await env.DB.prepare("SELECT o.id,o.status,od.status AS delivery_status FROM orders o JOIN order_deliveries od ON od.order_id=o.id WHERE o.id=? AND o.customer_id=?").bind(id,u.id).first();
      if(!order)return fail("Order or assigned delivery not found.",404);if(["delivered","cancelled"].includes(order.delivery_status))return fail("This delivery is already closed.",409);
      const bytes=crypto.getRandomValues(new Uint8Array(4)),otp=String(((bytes[0]<<24)|(bytes[1]<<16)|(bytes[2]<<8)|bytes[3])>>>0).slice(-6).padStart(6,"0"),digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(otp))),expires=Math.floor(Date.now()/1000)+7200;
      await env.DB.prepare("UPDATE order_deliveries SET delivery_otp_hash=?,delivery_otp_expires_at=?,delivery_otp_attempts=0 WHERE order_id=?").bind(digest,expires,id).run();
      return json({ok:true,otp,expires_at:expires,message:"Share this OTP with your delivery partner only when they reach you."});
    }
    if(path.startsWith("/api/orders/")&&path.endsWith("/cancel")&&request.method==="POST"){
      const u=await requireRole(request,env,["customer"]),id=path.split("/")[3],order=await env.DB.prepare("SELECT id,status FROM orders WHERE id=? AND customer_id=?").bind(id,u.id).first();
      if(!order)return fail("Order not found.",404);if(order.status!=="placed")return fail("Orders can only be cancelled before the seller confirms them.",409);
      const changed=await env.DB.prepare("UPDATE orders SET status='cancelled' WHERE id=? AND customer_id=? AND status='placed'").bind(id,u.id).run();if(!changed.meta?.changes)return fail("This order was already updated. Refresh your orders.",409);
      const items=await env.DB.prepare("SELECT product_id,quantity FROM order_items WHERE order_id=?").bind(id).all();
      const stmts=[env.DB.prepare("UPDATE order_items SET status='cancelled' WHERE order_id=? AND status='placed'").bind(id)];
      for(const x of items.results||[])stmts.push(env.DB.prepare("UPDATE products SET stock=stock+? WHERE id=?").bind(x.quantity,x.product_id));
      await env.DB.batch(stmts);return json({ok:true,message:"Order cancelled. Stock has been restored."});
    }
    if(path==="/api/customer/profile"&&request.method==="PATCH"){
      const u=await requireRole(request,env,["customer"]),b=await request.json(),name=String(b.name||"").trim().slice(0,100),phone=String(b.phone||"").replace(/\D/g,"");
      if(name.length<2||phone.length!==10)return fail("Enter your full name and valid 10-digit mobile number.");
      await env.DB.prepare("UPDATE users SET name=?,phone=? WHERE id=? AND role='customer'").bind(name,phone,u.id).run();
      return json({ok:true,user:{id:u.id,name,email:u.email,phone,role:"customer"}});
    }
    if (path === "/api/orders" && request.method === "GET") {
      const u=await requireRole(request,env,["customer"]);const rows=await env.DB.prepare("SELECT o.id,o.order_number,o.status,o.total_paise,o.created_at,o.address_json,od.status AS delivery_status,dp.name AS delivery_partner_name,dp.phone AS delivery_partner_phone,dl.latitude AS delivery_latitude,dl.longitude AS delivery_longitude,dl.updated_at AS location_updated_at,COALESCE((SELECT group_concat(DISTINCT s.name) FROM order_items oi JOIN stores s ON s.id=oi.store_id WHERE oi.order_id=o.id),'SIS Marketplace') AS seller_names,COALESCE((SELECT json_group_array(json_object('product_id',oi.product_id,'name',p.name,'quantity',oi.quantity,'price_paise',oi.unit_price_paise)) FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=o.id),'[]') AS items_json FROM orders o LEFT JOIN order_deliveries od ON od.order_id=o.id LEFT JOIN delivery_partners dp ON dp.id=od.partner_id LEFT JOIN delivery_locations dl ON dl.order_id=o.id WHERE o.customer_id=? ORDER BY o.created_at DESC LIMIT 50").bind(u.id).all();return json({orders:rows.results||[]});
    }
    if (path === "/api/admin/overview" && request.method === "GET") {
      await requireRole(request,env,["admin"]);
      const [users,stores,orders,sales,payouts]=await Promise.all([
        env.DB.prepare("SELECT role,status,COUNT(*) AS count FROM users GROUP BY role,status").all(),
        env.DB.prepare("SELECT status,COUNT(*) AS count FROM stores GROUP BY status").all(),
        env.DB.prepare("SELECT status,COUNT(*) AS count FROM orders GROUP BY status").all(),
        env.DB.prepare("SELECT COALESCE(SUM(total_paise),0) AS total_paise FROM orders WHERE status!='cancelled'").first(),
        env.DB.prepare("SELECT COALESCE(SUM(amount_paise),0) AS total_paise FROM payouts WHERE status='pending'").first()
      ]);
      return json({users:users.results||[],stores:stores.results||[],orders:orders.results||[],sales_paise:sales.total_paise,pending_payouts_paise:payouts.total_paise});
    }
    if (path === "/api/admin/sellers" && request.method === "GET") {
      await requireRole(request,env,["admin"]);const rows=await env.DB.prepare("SELECT u.id,u.name,u.email,u.phone,u.status AS user_status,s.id AS store_id,s.name AS store_name,s.status AS store_status,s.commission_bps,s.created_at FROM users u JOIN stores s ON s.owner_id=u.id WHERE u.role='seller' ORDER BY s.created_at DESC").all();return json({sellers:rows.results||[]});
    }
    if (path.startsWith("/api/admin/sellers/") && request.method === "PATCH") {
      await requireRole(request,env,["admin"]);const id=path.split("/").pop(),b=await request.json(),status=String(b.status||"");
      if(!["active","rejected","suspended"].includes(status))return fail("Invalid seller status.");
      const store=await env.DB.prepare("SELECT owner_id FROM stores WHERE id=?").bind(id).first();if(!store)return fail("Seller not found.",404);
      await env.DB.batch([env.DB.prepare("UPDATE stores SET status=? WHERE id=?").bind(status,id),env.DB.prepare("UPDATE users SET status=? WHERE id=?").bind(status==="active"?"active":status==="suspended"?"suspended":"pending",store.owner_id)]);
      return json({ok:true});
    }
    if (path === "/api/admin/products" && request.method === "POST") {
      const admin=await requireRole(request,env,["admin"]),b=await request.json();
      const name=String(b.name||"").trim(),description=String(b.description||"").trim().slice(0,1000),category=String(b.category||"").trim();
      const price=Math.round(Number(b.price)*100),mrp=b.mrp===""||b.mrp==null?null:Math.round(Number(b.mrp)*100),stock=Math.floor(Number(b.stock));
      const image=String(b.image_url||"").trim().slice(0,1000),isDemo=b.is_demo===true||b.is_demo===1||b.is_demo==="1";
      if(name.length<2||name.length>120||!Number.isFinite(price)||price<=0||!Number.isInteger(stock)||stock<0||(mrp!==null&&(!Number.isFinite(mrp)||mrp<price)))return fail("Enter product name, valid price, stock and an MRP equal to or above the selling price.");
      if(image&&!/^https:\/\//i.test(image))return fail("Product image must use a secure HTTPS image URL.");
      const cat=category?await env.DB.prepare("SELECT id FROM categories WHERE id=? OR name=?").bind(category,category).first():null;
      let store=await env.DB.prepare("SELECT id FROM stores WHERE owner_id=? AND slug='sis-official-store'").bind(admin.id).first();
      if(!store){const id=crypto.randomUUID();await env.DB.prepare("INSERT INTO stores(id,owner_id,name,slug,description,status,commission_bps) VALUES(?,?,'SIS Official Store','sis-official-store','Products listed directly by SIS Admin','active',0)").bind(id,admin.id).run();store={id};}
      const id=crypto.randomUUID();
      await env.DB.prepare("INSERT INTO products(id,store_id,category_id,name,description,price_paise,mrp_paise,stock,image_url,status,is_demo) VALUES(?,?,?,?,?,?,?,?,?,'active',?)").bind(id,store.id,cat?.id||null,name,description,price,mrp,stock,image||null,isDemo?1:0).run();
      return json({ok:true,id,is_demo:isDemo,message:isDemo?"Demo product added to catalogue. It is visible but cannot be purchased.":"Real product published from SIS Official Store."},201);
    }
    if (path === "/api/admin/products" && request.method === "GET") {
      await requireRole(request,env,["admin"]);const rows=await env.DB.prepare("SELECT p.id,p.name,p.price_paise,p.mrp_paise,p.stock,p.status,p.is_demo,s.name AS store_name FROM products p JOIN stores s ON s.id=p.store_id ORDER BY p.created_at DESC LIMIT 200").all();return json({products:rows.results||[]});
    }
    if (path.startsWith("/api/admin/products/") && request.method === "PATCH") {
      await requireRole(request,env,["admin"]);const id=path.split("/").pop(),b=await request.json();
      if(b.status!==undefined){const status=String(b.status||"");if(!["active","rejected","archived"].includes(status))return fail("Invalid product status.");const r=await env.DB.prepare("UPDATE products SET status=? WHERE id=?").bind(status,id).run();if(!r.meta?.changes)return fail("Product not found.",404);return json({ok:true});}
      const price=Math.round(Number(b.price)*100),mrp=b.mrp===""||b.mrp==null?null:Math.round(Number(b.mrp)*100),stock=Math.floor(Number(b.stock));
      if(!Number.isFinite(price)||price<=0||!Number.isInteger(stock)||stock<0||(mrp!==null&&(!Number.isFinite(mrp)||mrp<price)))return fail("Enter a valid selling price, MRP and stock quantity.");
      const r=await env.DB.prepare("UPDATE products SET price_paise=?,mrp_paise=?,stock=? WHERE id=?").bind(price,mrp,stock,id).run();if(!r.meta?.changes)return fail("Product not found.",404);return json({ok:true,message:"Product price and stock updated."});
    }
    if (path === "/api/admin/orders" && request.method === "GET") {
      await requireRole(request,env,["admin"]);const rows=await env.DB.prepare("SELECT o.id,o.order_number,o.status,o.total_paise,o.payment_status,o.created_at,o.address_json,u.name AS customer_name,u.phone,od.status AS delivery_status,od.partner_id,dp.name AS delivery_partner_name,dp.phone AS delivery_partner_phone FROM orders o JOIN users u ON u.id=o.customer_id LEFT JOIN order_deliveries od ON od.order_id=o.id LEFT JOIN delivery_partners dp ON dp.id=od.partner_id ORDER BY o.created_at DESC LIMIT 200").all();return json({orders:rows.results||[]});
    }
    if(path.startsWith("/api/admin/orders/")&&path.endsWith("/assign")&&request.method==="POST"){
      await requireRole(request,env,["admin"]);const parts=path.split("/"),id=parts[parts.length-2],b=await request.json(),partnerId=String(b.partner_id||"");
      if(!partnerId)return fail("Select an active delivery partner.");
      const partner=await env.DB.prepare("SELECT id FROM delivery_partners WHERE id=? AND status='active'").bind(partnerId).first();if(!partner)return fail("Delivery partner is not active.",409);
      const order=await env.DB.prepare("SELECT id,status FROM orders WHERE id=?").bind(id).first();if(!order)return fail("Order not found.",404);if(!["confirmed","packed","shipped"].includes(order.status))return fail("Only confirmed or packed orders can be assigned.",409);
      const existing=await env.DB.prepare("SELECT partner_id,status FROM order_deliveries WHERE order_id=?").bind(id).first();
      if(existing&&existing.status!=="assigned")return fail("This delivery is already accepted or in progress; reassignment is locked.",409);
      if(existing)await env.DB.prepare("UPDATE order_deliveries SET partner_id=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND status='assigned'").bind(partnerId,id).run();
      else await env.DB.prepare("INSERT INTO order_deliveries(id,order_id,partner_id,status,fee_paise) VALUES(?,?,?,'assigned',0)").bind(crypto.randomUUID(),id,partnerId).run();
      return json({ok:true,message:"Delivery partner assigned."});
    }
    if (path.startsWith("/api/admin/orders/") && request.method === "PATCH") {
      await requireRole(request,env,["admin"]);const id=path.split("/").pop(),b=await request.json(),status=String(b.status||"");if(!["confirmed","packed","shipped","delivered","cancelled","refunded"].includes(status))return fail("Invalid order status.");await env.DB.prepare("UPDATE orders SET status=? WHERE id=?").bind(status,id).run();return json({ok:true});
    }
    if (path === "/api/admin/customers" && request.method === "GET") {
      await requireRole(request,env,["admin"]);
      const rows=await env.DB.prepare("SELECT id,name,email,phone,status,created_at FROM users WHERE role='customer' ORDER BY created_at DESC LIMIT 500").all();
      return json({customers:rows.results||[]});
    }
    if (path.startsWith("/api/admin/customers/") && request.method === "PATCH") {
      await requireRole(request,env,["admin"]);
      const id=path.split("/").pop(),b=await request.json(),status=String(b.status||"");
      if(!["active","suspended","blocked"].includes(status))return fail("Invalid customer status.");
      await env.DB.batch([env.DB.prepare("UPDATE users SET status=? WHERE id=? AND role='customer'").bind(status,id),env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(id)]);
      return json({ok:true});
    }
    if (path === "/api/admin/categories" && request.method === "GET") {
      await requireRole(request,env,["admin"]);
      const rows=await env.DB.prepare("SELECT c.id,c.name,c.slug,c.icon,COUNT(p.id) AS product_count FROM categories c LEFT JOIN products p ON p.category_id=c.id GROUP BY c.id ORDER BY c.name").all();
      return json({categories:rows.results||[]});
    }
    if (path === "/api/admin/categories" && request.method === "POST") {
      await requireRole(request,env,["admin"]);
      const b=await request.json(),name=String(b.name||"").trim(),icon=String(b.icon||"").trim().slice(0,16);
      if(name.length<2||name.length>60)return fail("Category name must be 2 to 60 characters.");
      const slug=name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,50);
      if(!slug)return fail("Use a category name containing letters or numbers.");
      const id=crypto.randomUUID();
      try{await env.DB.prepare("INSERT INTO categories(id,name,slug,icon) VALUES(?,?,?,?)").bind(id,name,slug,icon||null).run();}catch(e){return fail("Category name already exists or could not be saved.",409);}
      return json({ok:true,id},201);
    }
    if (path.startsWith("/api/admin/categories/") && request.method === "PATCH") {
      await requireRole(request,env,["admin"]);
      const id=path.split("/").pop(),b=await request.json(),name=String(b.name||"").trim(),icon=String(b.icon||"").trim().slice(0,16);
      if(name.length<2||name.length>60)return fail("Category name must be 2 to 60 characters.");
      const slug=name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,50);
      try{await env.DB.prepare("UPDATE categories SET name=?,slug=?,icon=? WHERE id=?").bind(name,slug,icon||null,id).run();}catch(e){return fail("Category name already exists or could not be saved.",409);}
      return json({ok:true});
    }
    if (path.startsWith("/api/admin/categories/") && request.method === "DELETE") {
      await requireRole(request,env,["admin"]);
      const id=path.split("/").pop();
      await env.DB.batch([env.DB.prepare("UPDATE products SET category_id=NULL WHERE category_id=?").bind(id),env.DB.prepare("DELETE FROM categories WHERE id=?").bind(id)]);
      return json({ok:true});
    }
    if (path === "/api/admin/analytics" && request.method === "GET") {
      await requireRole(request,env,["admin"]);
      const [daily,top,stores]=await Promise.all([
        env.DB.prepare("SELECT date(created_at) AS day,COUNT(*) AS orders,COALESCE(SUM(total_paise),0) AS sales_paise FROM orders WHERE status!='cancelled' AND payment_status!='test' AND created_at>=date('now','-13 days') GROUP BY date(created_at) ORDER BY day DESC").all(),
        env.DB.prepare("SELECT p.name,SUM(oi.quantity) AS units,COALESCE(SUM(oi.quantity*oi.unit_price_paise),0) AS sales_paise FROM order_items oi JOIN products p ON p.id=oi.product_id JOIN orders o ON o.id=oi.order_id WHERE o.status!='cancelled' AND o.payment_status!='test' GROUP BY p.id ORDER BY units DESC LIMIT 10").all(),
        env.DB.prepare("SELECT s.name,COUNT(DISTINCT o.id) AS orders,COALESCE(SUM(oi.quantity*oi.unit_price_paise),0) AS sales_paise FROM stores s LEFT JOIN order_items oi ON oi.store_id=s.id LEFT JOIN orders o ON o.id=oi.order_id AND o.status!='cancelled' AND o.payment_status!='test' GROUP BY s.id ORDER BY sales_paise DESC LIMIT 10").all()
      ]);
      return json({daily:daily.results||[],top_products:top.results||[],top_stores:stores.results||[]});
    }
    if (path === "/api/delivery/register" && request.method === "POST") {
      const b=await request.json(),name=String(b.name||"").trim(),email=String(b.email||"").trim().toLowerCase(),phone=String(b.phone||"").replace(/\D/g,""),password=String(b.password||""),vehicle=String(b.vehicle_type||"").trim(),number=String(b.vehicle_number||"").trim().toUpperCase();
      if(name.length<2||!/^\S+@\S+\.\S+$/.test(email)||phone.length!==10||password.length<10||!vehicle||number.length<4)return fail("Name, valid email, 10-digit phone, password (10+), vehicle type and registration number are required.");
      const exists=await env.DB.prepare("SELECT id FROM delivery_partners WHERE email=? OR phone=?").bind(email,phone).first();if(exists)return fail("Email or phone is already registered.",409);
      await env.DB.prepare("INSERT INTO delivery_partners(id,name,email,phone,password_hash,vehicle_type,vehicle_number) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),name,email,phone,await hashPassword(password),vehicle,number).run();
      return json({ok:true,message:"Delivery partner application submitted. SIS admin approval is pending."},201);
    }
    if (path === "/api/delivery/login" && request.method === "POST") {
      const b=await request.json(),email=String(b.email||"").trim().toLowerCase(),password=String(b.password||"");
      const p=await env.DB.prepare("SELECT id,email,password_hash,status FROM delivery_partners WHERE email=?").bind(email).first();
      if(!p||!(await verifyPassword(password,p.password_hash)))return fail("Email or password is incorrect.",401);
      if(p.status!=="active")return fail(p.status==="pending"?"Your application is awaiting SIS approval.":"Delivery partner account is not active.",403);
      const token=hex(crypto.getRandomValues(new Uint8Array(32))),digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(token))),expires=Math.floor(Date.now()/1000)+1209600;
      await env.DB.prepare("INSERT INTO delivery_sessions(token_hash,partner_id,expires_at) VALUES(?,?,?)").bind(digest,p.id,expires).run();
      return json({ok:true,message:"Delivery partner signed in."},200,{"set-cookie":`sis_delivery_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600`});
    }
    if (path === "/api/delivery/logout" && request.method === "POST") {
      const raw=(request.headers.get("cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("sis_delivery_session="))?.slice(21);
      if(raw){const d=hex(await crypto.subtle.digest("SHA-256",enc.encode(raw)));await env.DB.prepare("DELETE FROM delivery_sessions WHERE token_hash=?").bind(d).run();}
      return json({ok:true},200,{"set-cookie":"sis_delivery_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"});
    }
    const deliveryRaw=(request.headers.get("cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("sis_delivery_session="))?.slice(21);
    let deliveryUser=null;
    if(deliveryRaw){const digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(deliveryRaw)));deliveryUser=await env.DB.prepare("SELECT p.id,p.name,p.email,p.phone,p.vehicle_type,p.vehicle_number,p.status FROM delivery_sessions x JOIN delivery_partners p ON p.id=x.partner_id WHERE x.token_hash=? AND x.expires_at>? AND p.status='active'").bind(digest,Math.floor(Date.now()/1000)).first();}
    if(path==="/api/delivery/me"&&request.method==="GET"){if(!deliveryUser)return fail("Please sign in as a delivery partner.",401);return json({partner:deliveryUser});}
    if(path==="/api/delivery/orders"&&request.method==="GET"){
      if(!deliveryUser)return fail("Please sign in as a delivery partner.",401);
      const rows=await env.DB.prepare("SELECT o.id,o.order_number,o.status,o.total_paise,o.address_json,o.created_at,od.status AS delivery_status,od.fee_paise FROM orders o LEFT JOIN order_deliveries od ON od.order_id=o.id WHERE (od.partner_id=? AND od.status NOT IN ('delivered','cancelled')) OR (od.id IS NULL AND o.status IN ('confirmed','packed')) ORDER BY o.created_at ASC LIMIT 100").bind(deliveryUser.id).all();
      return json({orders:rows.results||[]});
    }
    if(path==="/api/delivery/location"&&request.method==="POST"){
      if(!deliveryUser)return fail("Please sign in as a delivery partner.",401);
      const b=await request.json(),orderId=String(b.order_id||""),lat=Number(b.latitude),lng=Number(b.longitude),accuracy=b.accuracy_m==null?null:Number(b.accuracy_m);
      if(!orderId||!Number.isFinite(lat)||lat < -90||lat > 90||!Number.isFinite(lng)||lng < -180||lng > 180||(accuracy!==null&&(!Number.isFinite(accuracy)||accuracy<0||accuracy>10000)))return fail("Valid GPS coordinates are required.");
      const assigned=await env.DB.prepare("SELECT id FROM order_deliveries WHERE order_id=? AND partner_id=? AND status='on_the_way'").bind(orderId,deliveryUser.id).first();
      if(!assigned)return fail("Live location can only be shared for your active on-the-way delivery.",403);
      await env.DB.prepare("INSERT INTO delivery_locations(order_id,partner_id,latitude,longitude,accuracy_m,updated_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(order_id) DO UPDATE SET partner_id=excluded.partner_id,latitude=excluded.latitude,longitude=excluded.longitude,accuracy_m=excluded.accuracy_m,updated_at=CURRENT_TIMESTAMP").bind(orderId,deliveryUser.id,lat,lng,accuracy).run();
      return json({ok:true,updated_at:new Date().toISOString()});
    }
    if(path==="/api/delivery/earnings"&&request.method==="GET"){
      if(!deliveryUser)return fail("Please sign in as a delivery partner.",401);
      const row=await env.DB.prepare("SELECT COUNT(*) AS completed,COALESCE(SUM(fee_paise),0) AS total_paise FROM order_deliveries WHERE partner_id=? AND status='delivered'").bind(deliveryUser.id).first();
      const pending=await env.DB.prepare("SELECT COUNT(*) AS active FROM order_deliveries WHERE partner_id=? AND status NOT IN ('delivered','cancelled')").bind(deliveryUser.id).first();
      return json({completed_deliveries:row.completed,earned_paise:row.total_paise,active_deliveries:pending.active});
    }
    if(path.startsWith("/api/delivery/orders/")&&request.method==="PATCH"){
      if(!deliveryUser)return fail("Please sign in as a delivery partner.",401);
      const id=path.split("/").pop(),b=await request.json(),status=String(b.status||"");
      if(!["accepted","picked_up","on_the_way","delivered"].includes(status))return fail("Invalid delivery status.");
      const current=await env.DB.prepare("SELECT id,partner_id,status,delivery_otp_hash,delivery_otp_expires_at,delivery_otp_attempts FROM order_deliveries WHERE order_id=?").bind(id).first();
      if(!current&&status==="accepted"){
        const eligible=await env.DB.prepare("SELECT id FROM orders WHERE id=? AND status IN ('confirmed','packed')").bind(id).first();if(!eligible)return fail("Order is no longer available.",409);
        try{await env.DB.prepare("INSERT INTO order_deliveries(id,order_id,partner_id,status,fee_paise) VALUES(?,?,?,'accepted',0)").bind(crypto.randomUUID(),id,deliveryUser.id).run();}catch(e){return fail("This order was just accepted by another delivery partner. Refresh your jobs.",409);}
      }else{
        if(!current||current.partner_id!==deliveryUser.id)return fail("This order is not assigned to you.",403);
        if(current.status==="assigned"&&status==="accepted"){await env.DB.prepare("UPDATE order_deliveries SET status='accepted',updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND partner_id=? AND status='assigned'").bind(id,deliveryUser.id).run();}
        else{
          const allowed={accepted:["picked_up"],picked_up:["on_the_way"],on_the_way:["delivered"]};
          if(!(allowed[current.status]||[]).includes(status))return fail("Invalid delivery status transition.",409);
          if(status==="delivered"){
            const otp=String(b.otp||"").replace(/\D/g,"");
            if(otp.length!==6)return fail("Ask the customer for the 6-digit delivery OTP.");
            if(!current.delivery_otp_hash||!current.delivery_otp_expires_at||current.delivery_otp_expires_at<Math.floor(Date.now()/1000))return fail("Delivery OTP is missing or expired. Ask the customer to generate a new OTP.");
            if((current.delivery_otp_attempts||0)>=5)return fail("Too many incorrect OTP attempts. Ask SIS support for help.",429);
            const digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(otp)));
            if(digest!==current.delivery_otp_hash){await env.DB.prepare("UPDATE order_deliveries SET delivery_otp_attempts=delivery_otp_attempts+1 WHERE order_id=?").bind(id).run();return fail("Incorrect delivery OTP.",401);}
            await env.DB.prepare("UPDATE order_deliveries SET status='delivered',delivery_otp_hash=NULL,delivery_otp_expires_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND partner_id=?").bind(id,deliveryUser.id).run();
          }else await env.DB.prepare("UPDATE order_deliveries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND partner_id=?").bind(status,id,deliveryUser.id).run();
        }
      }
      if(status==="delivered")await env.DB.prepare("UPDATE orders SET status='delivered' WHERE id=?").bind(id).run();
      return json({ok:true,status});
    }
    if(path==="/api/admin/delivery-partners"&&request.method==="GET"){
      await requireRole(request,env,["admin"]);const rows=await env.DB.prepare("SELECT id,name,email,phone,vehicle_type,vehicle_number,status,created_at FROM delivery_partners ORDER BY created_at DESC").all();return json({partners:rows.results||[]});
    }
    if(path.startsWith("/api/admin/delivery-partners/")&&request.method==="PATCH"){
      await requireRole(request,env,["admin"]);const id=path.split("/").pop(),b=await request.json(),status=String(b.status||"");if(!["active","rejected","suspended"].includes(status))return fail("Invalid partner status.");
      await env.DB.prepare("UPDATE delivery_partners SET status=? WHERE id=?").bind(status,id).run();return json({ok:true});
    }
    return fail("API route not found.",404);
  } catch (e) {
    if(e.message==="AUTH")return fail("Please sign in.",401);
    if(e.message==="FORBIDDEN")return fail("You do not have permission for this action.",403);
    if(e.message==="INACTIVE")return fail("Account is awaiting activation.",403);
    console.error(JSON.stringify({message:"SIS API error",error:String(e),path}));
    return fail("Server error. Please try again.",500);
  }
}
