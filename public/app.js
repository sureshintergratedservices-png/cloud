const $ = s => document.querySelector(s);
const money = p => '₹' + (Number(p||0)/100).toLocaleString('en-IN',{maximumFractionDigits:2});
let me = null;
window.SIS_login = async function(user){ me=user; if(me.role==='seller'){ me=null; showLogin('This Gmail belongs to a Seller account. Admin login requires the SIS Admin Gmail.'); return; } showApp(); await loadDashboard(); };
async function api(path, options={}) {
  const res = await fetch('/api/'+path,{credentials:'same-origin',headers:{'Content-Type':'application/json','X-SIS-Portal':'admin',...(options.headers||{})},...options});
  const data = await res.json().catch(()=>({error:'Unexpected server response'}));
  if(!res.ok) throw new Error([data.error || 'Request failed', data.detail ? 'Details: '+data.detail : ''].filter(Boolean).join(' · '));
  return data;
}
function notify(msg, bad=false){$('#notice').textContent=msg;$('#notice').style.color=bad?'#b42318':'#087f75';}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function boot(){try{me=await api('me');if(me.role==='seller'){me=null;showLogin('This session belongs to a Seller account. Please sign in with the SIS Admin Gmail.');return;}showApp();if(!me.mustChangePassword)await loadDashboard();else notify('For security, set a new password before using the dashboard.');}catch{showLogin();}}
function showLogin(msg=''){$('#login-view').hidden=false;$('#app-view').hidden=true;$('#session-area').innerHTML='';if(msg)$('#login-error').textContent=msg;}
function showApp(){$('#login-view').hidden=true;$('#app-view').hidden=false;$('#hello').textContent='Hello, '+me.name;$('#role-label').textContent=me.role.toUpperCase()+' · '+me.loginId;$('#session-area').innerHTML='<button class="secondary" id="logout">Logout</button>';$('#logout').onclick=async()=>{await api('logout',{method:'POST',body:'{}'});me=null;showLogin();};const force=false;$('#password-panel').hidden=true;$('#password-required').hidden=true;$('#stats').hidden=false;$('#refresh').hidden=false;$('#admin-area').hidden=!['admin','staff'].includes(me.role);$('#payment-settings-panel').hidden=me.role!=='admin';$('#seller-area').hidden=me.role!=='seller';}
async function requestOtp(){const email=$('#login-form [name="email"]').value.trim();$('#login-error').textContent='';try{const d=await api('send-otp',{method:'POST',body:JSON.stringify({email})});$('#login-error').textContent=d.message||'OTP request processed.';}catch(err){$('#login-error').textContent=err.message;}}
$('#login-form').onsubmit=e=>e.preventDefault();
$('#request-otp').onclick=requestOtp;
$('#resend-otp').onclick=requestOtp;
$('#verify-otp').onclick=async()=>{const btn=$('#verify-otp'),status=$('#login-error'),email=$('#login-form [name="email"]').value.trim(),otp=$('#login-form [name="otp"]').value.trim();status.textContent='Verifying OTP...';btn.disabled=true;try{if(!/^\d{6}$/.test(otp))throw new Error('6-digit OTP enter karo');me=await api('verify-otp',{method:'POST',body:JSON.stringify({email,otp})});status.textContent='Login successful. Opening dashboard...';showApp();await loadDashboard();}catch(err){status.textContent='Login failed: '+(err.message||'Please try again');}finally{btn.disabled=false;} };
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
async function loadDashboard(){if(!me||me.mustChangePassword)return;try{const d=await api('dashboard');$('#stats').innerHTML=[['Assigned Leads',d.assigned],['Unlocked Leads',d.unlocked],['Pending Payments',d.pending],['Approved Payments',d.approved]].map(([k,v])=>`<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');if(me.role==='admin'||me.role==='staff'){await Promise.all([loadSellers(),loadAdminAssignedLeads(),loadAdminPayments(),...(me.role==='admin'?[loadPaymentSettings(),loadSellerPlans(),loadSubscriptionPayments(),loadSubscriptionHistory()]:[])]);}else{await Promise.all([loadMyLeads(),loadMyPayments()]);}}catch(e){notify(e.message,true);}}
async function loadAdminAssignedLeads(){const d=await api('leads');const rows=d.leads||[];$('#admin-assigned-leads').innerHTML=rows.length?'<table><thead><tr><th>Serial</th><th>Date</th><th>Customer</th><th>Contact</th><th>State</th><th>City</th><th>Machine / Requirement</th><th>Assigned Seller(s)</th><th>Count</th></tr></thead><tbody>'+rows.map(l=>'<tr><td>'+esc(l.serial_no||'—')+'</td><td>'+esc(l.lead_date||l.created_at||'—')+'</td><td>'+esc(l.customer_name||'—')+'</td><td>'+esc(l.mobile||'—')+'</td><td>'+esc(l.state||'—')+'</td><td>'+esc(l.city||'—')+'</td><td>'+esc(l.machine_type||l.category||'—')+'<br>'+esc(l.requirement||'—')+'</td><td>'+esc(l.assigned_sellers||'Not assigned')+'</td><td>'+Number(l.assigned_count||0)+'</td></tr>').join('')+'</tbody></table>':'<p class="muted">No leads found.</p>';}
async function loadSellers(){const d=await api('sellers');$('#bulk-seller-select').innerHTML=d.sellers.filter(s=>s.status==='active').map(s=>`<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.login_id)})</option>`).join('');$('#seller-select').innerHTML=d.sellers.map(s=>`<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.login_id)}) · ${esc(s.status)}</option>`).join('');$('#seller-list').innerHTML=`<table><thead><tr><th>Seller</th><th>Login ID</th><th>Mobile</th><th>Total Leads</th><th>Total Paid</th><th>Pending Payment</th><th>Subscription Till</th><th>Status</th><th>Control</th></tr></thead><tbody>${d.sellers.map(s=>`<tr><td>${esc(s.name)}</td><td>${esc(s.login_id)}</td><td>${esc(s.mobile||'—')}</td><td>${Number(s.lead_count||0)}</td><td>${money(s.paid_total||0)}</td><td>${money(s.pending_total||0)}</td><td>${s.subscription_end?new Date(s.subscription_end).toLocaleDateString():'Inactive'}</td><td><span class="pill ${s.status}">${s.status}</span></td><td><div class="top-actions"><button class="secondary" data-status="active" data-id="${s.id}">Activate</button><button class="secondary" data-status="suspended" data-id="${s.id}">Suspend</button><button data-status="blocked" data-id="${s.id}">Block</button></div></td></tr>`).join('')}</tbody></table>`;$('#seller-list').querySelectorAll('button[data-status]').forEach(b=>b.onclick=async()=>{try{await api('seller-status',{method:'POST',body:JSON.stringify({sellerId:b.dataset.id,status:b.dataset.status})});notify('Seller status updated');await loadSellers();}catch(e){notify(e.message,true);}});}
$('#seller-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('sellers',{method:'POST',body:JSON.stringify({name:f.get('name'),mobile:f.get('mobile'),loginId:f.get('loginId'),email:f.get('email')})});e.target.reset();notify('Seller account created');await loadSellers();}catch(err){notify(err.message,true);}};

function normalizeHeader(x){return String(x||'').toLowerCase().replace(/[^a-z0-9]/g,'');}
function mapLeadRows(matrix){
 const headers=(matrix[0]||[]).map(normalizeHeader),aliases={serialNo:['serialnumber','serialno','srno','sno','serial'],name:['name','customername','clientname'],mobile:['contactnumber','mobile','mobileno','phone','phonenumber'],state:['state'],city:['city','district'],requirement:['remark','requirement','notes','customerremark'],budget:['budget','expectedbudget'],machineType:['machinetype','machine','category','product'],date:['date','leaddate']};
 const ix={};for(const [key,names] of Object.entries(aliases))ix[key]=headers.findIndex(h=>names.includes(h));
 return matrix.slice(1).filter(row=>row.some(v=>String(v??'').trim())).map((row,i)=>{const o={};for(const [key,col] of Object.entries(ix))o[key]=col>=0?String(row[col]??'').trim():'';if(!o.serialNo)o.serialNo=String(i+1);return o;});
}
async function readLeadFile(file){
 const buf=await file.arrayBuffer();let matrix;
 if(window.XLSX){const wb=XLSX.read(buf,{type:'array',cellDates:true});matrix=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,defval:'',raw:false});}
 else{const text=await file.text();matrix=text.trim().split(/\r?\n/).map(line=>line.split(/[\t,]/));}
 return mapLeadRows(matrix);
}
$('#lead-file').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{const rows=await readLeadFile(f);$('#bulk-result').textContent=rows.length+' rows ready to import.';$('#lead-paste').dataset.parsed=JSON.stringify(rows);}catch(err){notify('File read error: '+err.message,true);}};
$('#lead-paste').addEventListener('input',()=>{$('#lead-paste').dataset.parsed='';});
$('#bulk-lead-form').onsubmit=async e=>{
 e.preventDefault();let rows=[];try{const file=$('#lead-file').files[0];if(file)rows=await readLeadFile(file);else{const raw=$('#lead-paste').value.trim();if(!raw)throw new Error('Excel file upload karo ya rows paste karo.');const matrix=raw.split(/\r?\n/).map(line=>line.split('\t'));rows=mapLeadRows(matrix);}
 if(!rows.length)throw new Error('Koi valid data row nahi mili.');if(rows.length>1000)throw new Error('Ek baar mein maximum 1000 leads import kar sakte ho.');
 const sellerIds=[...$('#bulk-seller-select').selectedOptions].map(o=>o.value);if(!sellerIds.length)throw new Error('Kam se kam ek seller select karo.');
 const d=await api('leads-bulk',{method:'POST',body:JSON.stringify({rows,sellerIds,consent:$('#bulk-consent').checked})});
 $('#bulk-result').textContent='Imported: '+d.imported+' · Skipped: '+d.skipped+(d.errors?.length?' · First errors: '+d.errors.map(x=>'Row '+x.row+': '+x.error).join(' | '):'');
 notify(d.imported+' leads imported and assigned.');$('#lead-file').value='';$('#lead-paste').value='';$('#bulk-consent').checked=false;await loadDashboard();
 }catch(err){$('#bulk-result').textContent=err.message;notify(err.message,true);}
};
$('#download-template').onclick=()=>{
 const data=[['Serial Number','Name','Contact Number','State','City','Remark','Budget','Machine Type','Date'],['1','Ramesh Kumar','9876543210','Bihar','Darbhanga','Paper plate machine chahiye','₹50000','Paper Plate Machine','2026-12-30']];
 if(window.XLSX){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(data),'Leads');XLSX.writeFile(wb,'SIS_Lead_Import_Template.xlsx');}
 else{const csv=data.map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='SIS_Lead_Import_Template.csv';a.click();}
};

$('#lead-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('leads',{method:'POST',body:JSON.stringify({customerName:f.get('customerName'),mobile:f.get('mobile'),city:f.get('city'),category:f.get('category'),requirement:f.get('requirement'),price:Number(f.get('price')),notes:f.get('notes'),consent:f.get('consent')==='on',sellerIds:f.getAll('sellerIds')})});e.target.reset();notify('Lead added and assigned');}catch(err){notify(err.message,true);}};

async function loadSellerPlans(){
 const d=await api('seller-plans');
 $('#plan-list').innerHTML=`<table><thead><tr><th>Seller</th><th>Billing Cycle</th><th>Price ₹</th><th>Lead Limit</th><th>Custom Days</th><th>Actions</th></tr></thead><tbody>${d.plans.map(p=>`<tr data-seller="${esc(p.seller_id)}"><td>${esc(p.name)}<br><small>${esc(p.login_id)}</small></td><td><select class="cycle"><option value="daily" ${p.billing_cycle==='daily'?'selected':''}>Daily</option><option value="weekly" ${p.billing_cycle==='weekly'?'selected':''}>Weekly</option><option value="monthly" ${p.billing_cycle==='monthly'?'selected':''}>Monthly</option><option value="custom" ${p.billing_cycle==='custom'?'selected':''}>Custom</option></select></td><td><input class="plan-price" type="number" min="0" value="${(p.price_paise/100).toFixed(2)}" style="width:100px"></td><td><input class="plan-limit" type="number" min="0" value="${p.lead_limit}" style="width:80px"></td><td><input class="plan-days" type="number" min="1" value="${p.custom_days||30}" style="width:70px"></td><td><button data-save-plan>Save Plan</button> <button class="secondary" data-cash>Activate Cash</button> <button class="secondary" data-other>Activate Other</button></td></tr>`).join('')}</tbody></table>`;
 $('#plan-list').querySelectorAll('[data-save-plan]').forEach(b=>b.onclick=async()=>{const tr=b.closest('tr');try{await api('seller-plans',{method:'POST',body:JSON.stringify({sellerId:tr.dataset.seller,billingCycle:tr.querySelector('.cycle').value,price:Number(tr.querySelector('.plan-price').value),leadLimit:Number(tr.querySelector('.plan-limit').value),customDays:Number(tr.querySelector('.plan-days').value)})});notify('Seller plan saved');}catch(e){notify(e.message,true);}});
 $('#plan-list').querySelectorAll('[data-cash],[data-other]').forEach(b=>b.onclick=async()=>{const tr=b.closest('tr');const cycle=tr.querySelector('.cycle').value,amount=Number(tr.querySelector('.plan-price').value),leadLimit=Number(tr.querySelector('.plan-limit').value),customDays=Number(tr.querySelector('.plan-days').value);if(!confirm('Payment received? Activate this seller subscription now?'))return;const note=prompt('Payment note (optional):','Cash received')||'';try{await api('subscription-activate',{method:'POST',body:JSON.stringify({sellerId:tr.dataset.seller,billingCycle:cycle,amount,leadLimit,customDays,paymentMode:b.hasAttribute('data-cash')?'cash':'other',note})});notify('Subscription activated. Validity starts now.');await Promise.all([loadSubscriptionHistory(),loadSellerPlans()]);}catch(e){notify(e.message,true);}});
}
async function loadSubscriptionPayments(){
 const d=await api('subscription-payments');
 $('#subscription-payment-list').innerHTML=`<table><thead><tr><th>Seller</th><th>Amount</th><th>Cycle</th><th>Mode</th><th>UTR</th><th>Status</th><th>Review</th></tr></thead><tbody>${d.payments.map(p=>`<tr><td>${esc(p.seller_name)}</td><td>${money(p.amount_paise)}</td><td>${esc(p.billing_cycle)}</td><td>${esc(p.payment_mode)}</td><td>${esc(p.utr||'—')}</td><td>${esc(p.status)}</td><td>${p.status==='pending'?'<button data-subreview="approve" data-id="'+p.id+'">Approve</button> <button class="secondary" data-subreview="reject" data-id="'+p.id+'">Reject</button>':'—'}</td></tr>`).join('')}</tbody></table>`;
 $('#subscription-payment-list').querySelectorAll('[data-subreview]').forEach(b=>b.onclick=async()=>{const note=prompt('Admin note (optional):')||'';try{await api('subscription-review',{method:'POST',body:JSON.stringify({paymentId:b.dataset.id,decision:b.dataset.subreview,note})});notify('Subscription payment '+b.dataset.subreview+'d');await loadDashboard();}catch(e){notify(e.message,true);}});
}
async function loadSubscriptionHistory(){
 const d=await api('subscriptions');
 $('#subscription-history').innerHTML=`<table><thead><tr><th>Seller</th><th>Mode</th><th>Amount</th><th>Cycle</th><th>Leads</th><th>Valid From</th><th>Valid Until</th><th>Status</th></tr></thead><tbody>${d.subscriptions.map(s=>`<tr><td>${esc(s.seller_name)}</td><td>${esc(s.payment_mode)}</td><td>${money(s.amount_paise)}</td><td>${esc(s.billing_cycle)}</td><td>${s.lead_limit}</td><td>${new Date(s.start_at).toLocaleString()}</td><td>${new Date(s.end_at).toLocaleString()}</td><td>${esc(s.status)}</td></tr>`).join('')}</tbody></table>`;
}

async function loadAdminPayments(){const d=await api('payments');$('#payment-list').innerHTML=`<table><thead><tr><th>Seller</th><th>Lead</th><th>Amount</th><th>UTR</th><th>Status</th><th>Review</th></tr></thead><tbody>${d.payments.map(p=>`<tr><td>${esc(p.seller_name)}</td><td>${esc(p.category)} · ${esc(p.city)}</td><td>${money(p.amount_paise)}</td><td>${esc(p.utr)}</td><td><span class="pill ${p.status}">${p.status}</span></td><td>${p.status==='pending'?`<button data-review="approve" data-id="${p.id}">Approve</button> <button class="secondary" data-review="reject" data-id="${p.id}">Reject</button>`:'—'}</td></tr>`).join('')}</tbody></table>`;$('#payment-list').querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{const note=b.dataset.review==='reject'?prompt('Reason for rejection (optional):')||'':'';try{await api('payment-review',{method:'POST',body:JSON.stringify({paymentId:b.dataset.id,decision:b.dataset.review,note})});notify('Payment '+b.dataset.review+'d');await loadDashboard();}catch(e){notify(e.message,true);}});}
async function loadMyLeads(){const d=await api('leads');$('#my-leads').innerHTML=d.leads.map(l=>{const paid=l.unlocked;return `<article class="lead"><h3>${esc(l.category)}</h3><div class="muted">${esc(l.city)} · Added ${new Date(l.created_at+'Z').toLocaleDateString()}</div><p>${esc(l.requirement)}</p><div class="price">${money(l.price_paise)}</div>${paid?`<p><b>${esc(l.customer_name)}</b><br><a href="tel:${esc(l.mobile)}">${esc(l.mobile)}</a></p>`:`<div class="locked">🔒 Customer name and mobile are locked until payment is verified.</div><div class="payment-box"><b>Pay using UPI QR</b><div class="muted small">Pay exactly ${money(l.price_paise)} to ${esc(window.SIS_CONFIG.upiId)}. Admin verifies the credit before unlock.</div><img src="${esc(window.SIS_CONFIG.qrImage)}" alt="SIS UPI QR code" onerror="this.style.display='none'"><form data-pay="${l.assignment_id}"><label>UTR / Transaction ID<input name="utr" required minlength="6" maxlength="40"></label><button>Submit Payment Reference</button></form></div>`}</article>`}).join('')||'<p class="muted">No leads assigned yet.</p>';$('#my-leads').querySelectorAll('form[data-pay]').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const fd=new FormData(f);try{await api('payments',{method:'POST',body:JSON.stringify({assignmentId:f.dataset.pay,utr:fd.get('utr')})});notify('Payment reference submitted. Lead will unlock after admin verification.');await loadDashboard();}catch(err){notify(err.message,true);}});}
async function loadMyPayments(){const d=await api('payments');$('#my-payments').innerHTML=`<table><thead><tr><th>Date</th><th>UTR</th><th>Amount</th><th>Status</th><th>Note</th></tr></thead><tbody>${d.payments.map(p=>`<tr><td>${esc(p.created_at)}</td><td>${esc(p.utr)}</td><td>${money(p.amount_paise)}</td><td><span class="pill ${p.status}">${p.status}</span></td><td>${esc(p.admin_note||'—')}</td></tr>`).join('')}</tbody></table>`;}
$('#password-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('change-password',{method:'POST',body:JSON.stringify({currentPassword:f.get('currentPassword'),newPassword:f.get('newPassword')})});e.target.reset();me.mustChangePassword=false;showApp();notify('Password updated successfully. Welcome to SIS B2B.');await loadDashboard();}catch(err){notify(err.message,true);}};
boot();

// Redeploy Pages to apply updated SIS OTP mailer endpoint.

// Production OTP mailer URL updated via Cloudflare environment configuration.
