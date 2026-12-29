const $ = s => document.querySelector(s);
const money = p => '₹' + (Number(p||0)/100).toLocaleString('en-IN',{maximumFractionDigits:2});
let me = null;
async function api(path, options={}) {
  const res = await fetch('/api/'+path,{credentials:'same-origin',headers:{'Content-Type':'application/json',...(options.headers||{})},...options});
  const data = await res.json().catch(()=>({error:'Unexpected server response'}));
  if(!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function notify(msg, bad=false){$('#notice').textContent=msg;$('#notice').style.color=bad?'#b42318':'#087f75';}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function boot(){try{me=await api('me');showApp();if(!me.mustChangePassword)await loadDashboard();else notify('For security, set a new password before using the dashboard.');}catch{showLogin();}}
function showLogin(){$('#login-view').hidden=false;$('#app-view').hidden=true;$('#session-area').innerHTML='';}
function showApp(){$('#login-view').hidden=true;$('#app-view').hidden=false;$('#hello').textContent='Hello, '+me.name;$('#role-label').textContent=me.role.toUpperCase()+' · '+me.loginId;$('#session-area').innerHTML='<button class="secondary" id="logout">Logout</button>';$('#logout').onclick=async()=>{await api('logout',{method:'POST',body:'{}'});me=null;showLogin();};const force=false;$('#password-panel').hidden=true;$('#password-required').hidden=true;$('#stats').hidden=false;$('#refresh').hidden=false;$('#admin-area').hidden=!['admin','staff'].includes(me.role);$('#seller-area').hidden=me.role!=='seller';}
async function requestOtp(){const email=$('#login-form [name="email"]').value.trim();$('#login-error').textContent='';try{const d=await api('send-otp',{method:'POST',body:JSON.stringify({email})});$('#login-error').textContent=d.message||'OTP request processed.';}catch(err){$('#login-error').textContent=err.message;}}
$('#login-form').onsubmit=async e=>{e.preventDefault();await requestOtp();};
$('#resend-otp').onclick=requestOtp;
$('#verify-otp').onclick=async()=>{const email=$('#login-form [name="email"]').value.trim(),otp=$('#login-form [name="otp"]').value.trim();$('#login-error').textContent='';try{me=await api('verify-otp',{method:'POST',body:JSON.stringify({email,otp})});showApp();await loadDashboard();}catch(err){$('#login-error').textContent=err.message;} };
$('#refresh').onclick=loadDashboard;
let paymentQrDataUrl='';
async function loadPaymentSettings(){
 if(!me||me.role!=='admin')return;
 const d=await api('payment-settings');
 const f=$('#payment-settings-form');
 f.elements.upiId.value=d.upiId||'';
 f.elements.payeeName.value=d.payeeName||'';
 f.elements.instructions.value=d.instructions||'';
 paymentQrDataUrl=d.qrDataUrl||'';
 const img=$('#payment-qr-preview');img.src=paymentQrDataUrl;img.hidden=!paymentQrDataUrl;
 $('#payment-settings-note').textContent=d.demoMode?'Demo payment is active. Add your real UPI ID and QR when ready.':'Current payment settings are active.';
}
$('#payment-settings-form').onsubmit=async e=>{
 e.preventDefault();const f=new FormData(e.target);
 try{await api('payment-settings',{method:'POST',body:JSON.stringify({upiId:f.get('upiId'),payeeName:f.get('payeeName'),instructions:f.get('instructions'),qrDataUrl:paymentQrDataUrl})});notify('Payment settings saved. Seller portal will show the updated details.');await loadPaymentSettings();}
 catch(err){notify(err.message,true);}
};
$('#payment-settings-form [name="qrFile"]').onchange=async e=>{
 const file=e.target.files[0];if(!file)return;
 if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>300*1024){notify('PNG, JPG or WEBP QR image 300 KB se chhoti honi chahiye.',true);e.target.value='';return;}
 const reader=new FileReader();reader.onload=()=>{paymentQrDataUrl=String(reader.result);const img=$('#payment-qr-preview');img.src=paymentQrDataUrl;img.hidden=false;};reader.onerror=()=>notify('QR image read nahi ho payi.',true);reader.readAsDataURL(file);
};
$('#clear-payment-qr').onclick=()=>{paymentQrDataUrl='';$('#payment-qr-preview').src='';$('#payment-qr-preview').hidden=true;$('#payment-settings-form [name="qrFile"]').value='';};
async function loadDashboard(){if(!me||me.mustChangePassword)return;try{const d=await api('dashboard');$('#stats').innerHTML=[['Assigned Leads',d.assigned],['Unlocked Leads',d.unlocked],['Pending Payments',d.pending],['Approved Payments',d.approved]].map(([k,v])=>`<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');if(me.role==='admin'||me.role==='staff'){await Promise.all([loadSellers(),loadAdminPayments(),...(me.role==='admin'?[loadPaymentSettings()]:[])]);}else{await Promise.all([loadMyLeads(),loadMyPayments()]);}}catch(e){notify(e.message,true);}}
async function loadSellers(){const d=await api('sellers');$('#seller-select').innerHTML=d.sellers.map(s=>`<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.login_id)}) · ${esc(s.status)}</option>`).join('');$('#seller-list').innerHTML=`<table><thead><tr><th>Seller</th><th>Login ID</th><th>Mobile</th><th>Status</th><th>Control</th></tr></thead><tbody>${d.sellers.map(s=>`<tr><td>${esc(s.name)}</td><td>${esc(s.login_id)}</td><td>${esc(s.mobile||'—')}</td><td><span class="pill ${s.status}">${s.status}</span></td><td><div class="top-actions"><button class="secondary" data-status="active" data-id="${s.id}">Activate</button><button class="secondary" data-status="suspended" data-id="${s.id}">Suspend</button><button data-status="blocked" data-id="${s.id}">Block</button></div></td></tr>`).join('')}</tbody></table>`;$('#seller-list').querySelectorAll('button[data-status]').forEach(b=>b.onclick=async()=>{try{await api('seller-status',{method:'POST',body:JSON.stringify({sellerId:b.dataset.id,status:b.dataset.status})});notify('Seller status updated');await loadSellers();}catch(e){notify(e.message,true);}});}
$('#seller-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('sellers',{method:'POST',body:JSON.stringify({name:f.get('name'),mobile:f.get('mobile'),loginId:f.get('loginId'),email:f.get('email')})});e.target.reset();notify('Seller account created');await loadSellers();}catch(err){notify(err.message,true);}};
$('#lead-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('leads',{method:'POST',body:JSON.stringify({customerName:f.get('customerName'),mobile:f.get('mobile'),city:f.get('city'),category:f.get('category'),requirement:f.get('requirement'),price:Number(f.get('price')),notes:f.get('notes'),consent:f.get('consent')==='on',sellerIds:f.getAll('sellerIds')})});e.target.reset();notify('Lead added and assigned');}catch(err){notify(err.message,true);}};
async function loadAdminPayments(){const d=await api('payments');$('#payment-list').innerHTML=`<table><thead><tr><th>Seller</th><th>Lead</th><th>Amount</th><th>UTR</th><th>Status</th><th>Review</th></tr></thead><tbody>${d.payments.map(p=>`<tr><td>${esc(p.seller_name)}</td><td>${esc(p.category)} · ${esc(p.city)}</td><td>${money(p.amount_paise)}</td><td>${esc(p.utr)}</td><td><span class="pill ${p.status}">${p.status}</span></td><td>${p.status==='pending'?`<button data-review="approve" data-id="${p.id}">Approve</button> <button class="secondary" data-review="reject" data-id="${p.id}">Reject</button>`:'—'}</td></tr>`).join('')}</tbody></table>`;$('#payment-list').querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{const note=b.dataset.review==='reject'?prompt('Reason for rejection (optional):')||'':'';try{await api('payment-review',{method:'POST',body:JSON.stringify({paymentId:b.dataset.id,decision:b.dataset.review,note})});notify('Payment '+b.dataset.review+'d');await loadDashboard();}catch(e){notify(e.message,true);}});}
async function loadMyLeads(){const d=await api('leads');$('#my-leads').innerHTML=d.leads.map(l=>{const paid=l.unlocked;return `<article class="lead"><h3>${esc(l.category)}</h3><div class="muted">${esc(l.city)} · Added ${new Date(l.created_at+'Z').toLocaleDateString()}</div><p>${esc(l.requirement)}</p><div class="price">${money(l.price_paise)}</div>${paid?`<p><b>${esc(l.customer_name)}</b><br><a href="tel:${esc(l.mobile)}">${esc(l.mobile)}</a></p>`:`<div class="locked">🔒 Customer name and mobile are locked until payment is verified.</div><div class="payment-box"><b>Pay using UPI QR</b><div class="muted small">Pay exactly ${money(l.price_paise)} to ${esc(window.SIS_CONFIG.upiId)}. Admin verifies the credit before unlock.</div><img src="${esc(window.SIS_CONFIG.qrImage)}" alt="SIS UPI QR code" onerror="this.style.display='none'"><form data-pay="${l.assignment_id}"><label>UTR / Transaction ID<input name="utr" required minlength="6" maxlength="40"></label><button>Submit Payment Reference</button></form></div>`}</article>`}).join('')||'<p class="muted">No leads assigned yet.</p>';$('#my-leads').querySelectorAll('form[data-pay]').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const fd=new FormData(f);try{await api('payments',{method:'POST',body:JSON.stringify({assignmentId:f.dataset.pay,utr:fd.get('utr')})});notify('Payment reference submitted. Lead will unlock after admin verification.');await loadDashboard();}catch(err){notify(err.message,true);}});}
async function loadMyPayments(){const d=await api('payments');$('#my-payments').innerHTML=`<table><thead><tr><th>Date</th><th>UTR</th><th>Amount</th><th>Status</th><th>Note</th></tr></thead><tbody>${d.payments.map(p=>`<tr><td>${esc(p.created_at)}</td><td>${esc(p.utr)}</td><td>${money(p.amount_paise)}</td><td><span class="pill ${p.status}">${p.status}</span></td><td>${esc(p.admin_note||'—')}</td></tr>`).join('')}</tbody></table>`;}
$('#password-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('change-password',{method:'POST',body:JSON.stringify({currentPassword:f.get('currentPassword'),newPassword:f.get('newPassword')})});e.target.reset();me.mustChangePassword=false;showApp();notify('Password updated successfully. Welcome to SIS B2B.');await loadDashboard();}catch(err){notify(err.message,true);}};
boot();
