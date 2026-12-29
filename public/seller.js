const $ = s => document.querySelector(s);
const money = p => '₹' + (Number(p||0)/100).toLocaleString('en-IN',{maximumFractionDigits:2});
let me = null;
let paymentSettings={upiId:'demo@sis.invalid',payeeName:'SIS PAYMENT DEMO — NOT A REAL PAYEE',instructions:'DEMO ONLY — DO NOT TRANSFER MONEY.',qrDataUrl:''};
async function loadPaymentSettings(){paymentSettings=await api('payment-settings');}
async function api(path, options={}) {
  const res = await fetch('/api/'+path,{credentials:'same-origin',headers:{'Content-Type':'application/json','X-SIS-Portal':'seller',...(options.headers||{})},...options});
  const data = await res.json().catch(()=>({error:'Unexpected server response'}));
  if(!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function notify(msg,bad=false){$('#notice').textContent=msg;$('#notice').style.color=bad?'#b42318':'#087f75';}
function showLogin(msg=''){$('#login-view').hidden=false;$('#app-view').hidden=true;$('#session-area').innerHTML='';if(msg)$('#login-error').textContent=msg;}
async function rejectNonSeller(){try{await api('logout',{method:'POST',body:'{}'});}catch{}me=null;showLogin('This login is for Seller accounts only. Please use your registered seller Gmail.');}
function showApp(){
 $('#login-view').hidden=true;$('#app-view').hidden=false;$('#hello').textContent='Hello, '+me.name;
 $('#role-label').textContent='SELLER · '+me.loginId;
 $('#session-area').innerHTML='<button class="secondary" id="logout">Logout</button>';
 $('#logout').onclick=async()=>{try{await api('logout',{method:'POST',body:'{}'});}finally{me=null;showLogin();}};
}
async function boot(){try{me=await api('me');if(me.role!=='seller'){await rejectNonSeller();return;}showApp();await loadDashboard();}catch{showLogin();}}
async function requestOtp(){const email=$('#login-form [name="email"]').value.trim();$('#login-error').textContent='';try{const d=await api('send-otp',{method:'POST',body:JSON.stringify({email})});$('#login-error').textContent=d.message||'OTP request processed.';}catch(err){$('#login-error').textContent=err.message;}}
$('#login-form').onsubmit=async e=>{e.preventDefault();await requestOtp();};
$('#resend-otp').onclick=requestOtp;
$('#verify-otp').onclick=async()=>{const email=$('#login-form [name="email"]').value.trim(),otp=$('#login-form [name="otp"]').value.trim();$('#login-error').textContent='';try{me=await api('verify-otp',{method:'POST',body:JSON.stringify({email,otp})});if(me.role!=='seller'){await rejectNonSeller();return;}showApp();await loadDashboard();}catch(err){$('#login-error').textContent=err.message;}};
$('#refresh').onclick=loadDashboard;
async function loadDashboard(){if(!me||me.role!=='seller')return;try{const d=await api('dashboard');$('#stats').innerHTML=[['Assigned Leads',d.assigned],['Unlocked Leads',d.unlocked],['Pending Payments',d.pending],['Approved Payments',d.approved]].map(([k,v])=>'<div class="stat"><b>'+Number(v||0)+'</b><span>'+k+'</span></div>').join('');await loadPaymentSettings();await Promise.all([loadMyLeads(),loadMyPayments(),loadMySubscription()]);}catch(e){notify(e.message,true);}}
async function loadMySubscription(){
 const [s,planData]=await Promise.all([api('subscriptions'),api('seller-plans')]);const plan=planData.plan;
 const current=s.subscriptions.find(x=>x.status==='active'&&new Date(x.start_at)<=new Date()&&new Date(x.end_at)>new Date());
 const box=$('#my-subscription');
 if(current){box.innerHTML='<p><b>Status:</b> Active</p><p>Plan: '+esc(current.billing_cycle)+' · Lead limit: '+current.lead_limit+'</p><p>Valid: '+new Date(current.start_at).toLocaleString()+' to '+new Date(current.end_at).toLocaleString()+'</p>';return;}
 const settings=paymentSettings;
  box.innerHTML='<p class="locked">Your subscription is not active. Please contact SIS Admin for your plan and activation.</p><p class="muted">Your plan: '+(plan?esc(plan.billing_cycle)+' · '+money(plan.price_paise)+' · '+plan.lead_limit+' leads':'Not configured')+'</p><p class="muted">Pay the configured amount and submit your UTR below.</p><div class="payment-box"><b>Payment Details</b><p>'+esc(settings.payeeName||'SURESH INTEGRATED SERVICES')+'<br>UPI ID: '+esc(settings.upiId||'Not configured')+'</p><p>'+esc(settings.instructions||'Pay the subscription amount and submit UTR.')+'</p>'+(settings.qrDataUrl?'<img src="'+esc(settings.qrDataUrl)+'" alt="Payment QR">':'')+'<form id="subscription-pay-form"><label>UTR / Transaction ID<input name="utr" required minlength="6" maxlength="40"></label><button>Submit Subscription Payment</button></form></div>';
 const form=$('#subscription-pay-form');form.onsubmit=async e=>{e.preventDefault();try{await api('subscription-payments',{method:'POST',body:JSON.stringify({utr:new FormData(form).get('utr')})});notify('Payment submitted. Subscription starts after Admin approval.');await loadMyPayments();}catch(err){notify(err.message,true);}};
}

async function loadMyLeads(){const d=await api('leads');$('#my-leads').innerHTML=d.leads.map(l=>{const paid=!!l.unlocked;return '<article class="lead"><h3>'+esc(l.category)+'</h3><div class="muted">'+esc(l.city)+' · Added '+new Date(l.created_at+'Z').toLocaleDateString()+'</div><p>'+esc(l.requirement)+'</p><div class="price">'+money(l.price_paise)+'</div>'+(paid?'<p><b>'+esc(l.customer_name)+'</b><br><a href="tel:'+esc(l.mobile)+'">'+esc(l.mobile)+'</a></p>':'<div class="locked">🔒 Customer name and mobile are locked until payment is verified.</div><div class="payment-box"><b>Payment Details</b><div class="muted small"><strong>'+esc(paymentSettings.payeeName||'SURESH INTEGRATED SERVICES')+'</strong><br>Amount: '+money(l.price_paise)+'<br>UPI ID: '+esc(paymentSettings.upiId||'Not configured')+'<br>'+esc(paymentSettings.instructions||'Pay and submit UTR for verification.')+'</div>'+(paymentSettings.qrDataUrl?'<img src="'+esc(paymentSettings.qrDataUrl)+'" alt="SIS payment QR code">':'<p class="muted small">Payment QR has not been uploaded yet.</p>')+'<form data-pay="'+esc(l.assignment_id)+'"><label>UTR / Transaction ID<input name="utr" required minlength="6" maxlength="40"></label><button>Submit Payment Reference</button></form></div>')+'</article>';}).join('')||'<p class="muted">No leads assigned yet. Please contact SIS Admin.</p>';
 $('#my-leads').querySelectorAll('form[data-pay]').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const fd=new FormData(f);try{await api('payments',{method:'POST',body:JSON.stringify({assignmentId:f.dataset.pay,utr:fd.get('utr')})});notify('Payment reference submitted. Lead will unlock after admin verification.');await loadDashboard();}catch(err){notify(err.message,true);}});}
async function loadMyPayments(){const d=await api('subscription-payments');$('#my-payments').innerHTML='<table><thead><tr><th>Date</th><th>Mode</th><th>UTR</th><th>Amount</th><th>Status</th><th>Note</th></tr></thead><tbody>'+d.payments.map(p=>'<tr><td>'+esc(p.requested_at)+'</td><td>'+esc(p.payment_mode)+'</td><td>'+esc(p.utr||'—')+'</td><td>'+money(p.amount_paise)+'</td><td><span class="pill '+esc(p.status)+'">'+esc(p.status)+'</span></td><td>'+esc(p.admin_note||'—')+'</td></tr>').join('')+'</tbody></table>';}

boot();