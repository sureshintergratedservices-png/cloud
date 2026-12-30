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
async function loadDashboard(){if(!me||me.role!=='seller')return;notify('Refreshing your seller account…');const base=await Promise.allSettled([api('dashboard'),loadPaymentSettings(),loadMyLeads(),loadMyPayments()]);const d=base[0].status==='fulfilled'?base[0].value:null;if(d){$('#stats').innerHTML=[['Total Leads Received',d.assigned],['Leads Available',d.unlocked],['Converted',d.converted],['Follow-ups',d.followUps],['Total Paid',money(d.paidTotal)],['Pending Payments',d.pending]].map(([k,v])=>'<div class="stat"><b>'+v+'</b><span>'+k+'</span></div>').join('');}const details=await Promise.allSettled([loadMySubscription(),renderAccountSummary()]);const failed=[...base,...details].filter(x=>x.status==='rejected');if(failed.length)notify('Some account details could not load: '+failed.map(x=>x.reason?.message||'Please refresh').join(' · '),true);else notify('Seller account updated successfully.');}

async function renderAccountSummary(){
 const [subs,payments]=await Promise.all([api('subscriptions'),api('subscription-payments')]);
 const allSubs=subs.subscriptions||[], allPays=payments.payments||[];
 const approved=allPays.filter(p=>p.status==='approved').reduce((n,p)=>n+Number(p.amount_paise||0),0);
 const pending=allPays.filter(p=>p.status==='pending').reduce((n,p)=>n+Number(p.amount_paise||0),0);
 const rejected=allPays.filter(p=>p.status==='rejected').reduce((n,p)=>n+Number(p.amount_paise||0),0);
 const now=Date.now();
 const active=allSubs.find(s=>s.status==='active'&&new Date(s.start_at).getTime()<=now&&new Date(s.end_at).getTime()>now);
 const duration=active?Math.max(1,new Date(active.end_at).getTime()-new Date(active.start_at).getTime()):0;
 const elapsed=active?Math.min(duration,Math.max(0,now-new Date(active.start_at).getTime())):0;
 const dailyRate=active&&duration?Number(active.amount_paise||0)/(duration/86400000):0;
 const spent=active?Math.min(Number(active.amount_paise||0),dailyRate*(elapsed/86400000)):0;
 const remainMoney=active?Math.max(0,Number(active.amount_paise||0)-spent):null;
 const used=active?sellerLeadRows.length:0;
 const limit=Number(active?.lead_limit||0),remainLeads=active?(limit>0?Math.max(0,limit-used):null):null;
 const last=allSubs.reduce((v,s)=>!v||new Date(s.end_at)>new Date(v)?s.end_at:v,null);
 const tiles='<div class="account-grid"><div class="account-tile"><span>Total Approved Paid</span><b>'+money(approved)+'</b><small>Payments approved by SIS Admin</small></div><div class="account-tile"><span>Payment Pending</span><b>'+money(pending)+'</b><small>Waiting for admin verification</small></div><div class="account-tile"><span>Rejected Payments</span><b>'+money(rejected)+'</b><small>Rejected payment entries</small></div><div class="account-tile"><span>Daily Subscription Charge</span><b>'+(active?money(dailyRate):'—')+'</b><small>'+(active?'Calculated per active plan day':'No active plan')+'</small></div><div class="account-tile"><span>Charge Used</span><b>'+(active?money(spent):'—')+'</b><small>Time-based usage in current plan</small></div><div class="account-tile"><span>Amount Remaining</span><b>'+(remainMoney===null?'—':money(remainMoney))+'</b><small>Remaining value of current plan</small></div><div class="account-tile"><span>Total Leads Received</span><b>'+sellerLeadRows.length+'</b><small>All leads assigned to your account</small></div><div class="account-tile"><span>Current Plan Leads</span><b>'+(active?used:'—')+'</b><small>'+(active?(remainLeads===null?'Unlimited lead quota':remainLeads+' leads remaining'):'No active plan')+'</small></div></div>';
 const history=allSubs.length?'<div class="table-wrap"><table><thead><tr><th>Plan</th><th>Amount</th><th>Start Date</th><th>End Date</th><th>Lead Limit</th><th>Status</th></tr></thead><tbody>'+allSubs.map(s=>'<tr><td>'+esc(s.billing_cycle||'Plan')+'</td><td>'+money(s.amount_paise)+'</td><td>'+new Date(s.start_at).toLocaleDateString()+'</td><td>'+new Date(s.end_at).toLocaleDateString()+'</td><td>'+(s.lead_limit||'Unlimited')+'</td><td><span class="pill '+esc(s.status)+'">'+esc(s.status)+'</span></td></tr>').join('')+'</tbody></table></div>':'<p class="muted">No subscription history has been added by SIS Admin yet.</p>';
 $('#account-summary').innerHTML=tiles+'<div class="account-foot"><div><span class="muted small">Current Subscription</span><b>'+(active?esc(active.billing_cycle).toUpperCase():'NOT ACTIVE')+'</b></div><div><span class="muted small">Plan Expiry / Last End Date</span><b>'+(active?new Date(active.end_at).toLocaleString():(last?new Date(last).toLocaleString():'No subscription record'))+'</b></div></div><h3 class="subheading">Subscription & Billing History</h3>'+history+'<p class="muted small">Daily charge is calculated from the approved plan amount divided by plan validity days. Money usage is time-based, not per lead. Lead quota is tracked separately. Final billing and approvals are controlled by SIS Admin.</p>';
}

async function loadMySubscription(){
 const [s,planData,paymentData]=await Promise.all([api('subscriptions'),api('seller-plans'),api('subscription-payments')]);
 const plan=planData.plan, allSubs=s.subscriptions||[], allPayments=paymentData.payments||[];
 const now=new Date(),current=allSubs.find(x=>x.status==='active'&&new Date(x.start_at)<=now&&new Date(x.end_at)>now);
 const pending=allPayments.find(p=>p.status==='pending');
 const settings=paymentSettings||{};
 const amount=Number(plan?.price_paise||0);
 const upiId=String(settings.upiId||'').trim(),payee=String(settings.payeeName||'SURESH INTEGRATED SERVICES').trim();
 const demo=!!settings.demoMode||!upiId||upiId==='demo@sis.invalid';
 const upiLink=!demo&&amount>0?'upi://pay?pa='+encodeURIComponent(upiId)+'&pn='+encodeURIComponent(payee)+'&am='+(amount/100).toFixed(2)+'&cu=INR&tn='+encodeURIComponent('SIS Seller Subscription'): '';
 const box=$('#my-subscription');
 let currentHtml=current
  ? '<div class="account-foot"><div><span class="muted small">Current Plan</span><b>'+esc(String(current.billing_cycle||'Plan').toUpperCase())+'</b></div><div><span class="muted small">Current Status</span><b><span class="pill active">ACTIVE</span></b></div><div><span class="muted small">Paid Amount</span><b>'+money(current.amount_paise)+'</b></div><div><span class="muted small">Lead Limit</span><b>'+(current.lead_limit||'Unlimited')+'</b></div><div><span class="muted small">Valid From</span><b>'+new Date(current.start_at).toLocaleString()+'</b></div><div><span class="muted small">Expiry</span><b>'+new Date(current.end_at).toLocaleString()+'</b></div><div><span class="muted small">Days Left</span><b>'+Math.max(0,Math.ceil((new Date(current.end_at)-Date.now())/86400000))+'</b></div></div>'
  : '<p class="locked">Your subscription is not active. Pay the configured plan amount below; the plan starts only after SIS Admin approves your payment.</p>';
 const paymentStatus=pending
  ? '<div class="notice"><b>Payment verification pending.</b> Your UTR: '+esc(pending.utr||'—')+' · Amount: '+money(pending.amount_paise)+'. Please wait for SIS Admin approval; do not pay again.</div>'
  : '';
 let payHtml='';
 if(pending){payHtml=paymentStatus;}
 else if(demo){
  payHtml='<div class="payment-box"><b>Subscription Payment · TEST MODE</b><div class="notice"><b>DEMO ONLY — DO NOT TRANSFER MONEY.</b> This is a display/test setup, not a live payment request.</div><p><b>Test Payee:</b> '+esc(payee)+'<br><b>Test UPI ID:</b> <span id="seller-upi-id">'+esc(upiId||'Not configured')+'</span><br><b>Plan Amount:</b> '+(amount>0?money(amount):'Not set')+'<br><b>Plan:</b> '+esc(plan?.billing_cycle||'Not configured')+'</p>'+
   (settings.qrDataUrl?'<img class="seller-payment-qr" src="'+esc(settings.qrDataUrl)+'" alt="Demo SIS UPI QR code">':'<p class="muted small">Demo QR code is not uploaded in Admin → Payment Settings yet.</p>')+
   '<div class="top-actions"><button type="button" class="secondary" id="copy-seller-upi">Copy Test UPI ID</button></div>'+
   '<p class="muted small">'+esc(settings.instructions||'TEST MODE ONLY — DO NOT TRANSFER MONEY.')+'</p>'+
   (plan&&amount>0?'<form id="subscription-pay-form" class="form-grid"><label>Test UTR / Reference<input name="utr" required minlength="6" maxlength="40" placeholder="Enter a test reference only"></label><button type="submit">Submit Test Reference for Admin Review</button></form>':'<p class="muted small">Set a subscription plan amount in Admin → Plans to test reference submission.</p>')+'</div>';
 }
 else if(!plan||amount<=0){payHtml='<div class="payment-box"><b>Subscription Payment</b><p class="muted">SIS Admin has not set your subscription amount yet. Please contact SIS Admin.</p></div>';}
 else{
  payHtml='<div class="payment-box"><b>'+(current?'Renew / Extend Subscription':'Activate Subscription')+'</b><p><b>Payee:</b> '+esc(payee)+'<br><b>UPI ID:</b> <span id="seller-upi-id">'+esc(upiId)+'</span><br><b>Amount:</b> '+money(amount)+'<br><b>Plan:</b> '+esc(plan.billing_cycle)+' · <b>Lead limit:</b> '+(plan.lead_limit||'Unlimited')+'</p>'+
   (settings.qrDataUrl?'<img class="seller-payment-qr" src="'+esc(settings.qrDataUrl)+'" alt="Scan SIS UPI QR code">':'<p class="muted small">QR code is not uploaded. You can pay using the UPI ID below.</p>')+
   '<div class="top-actions"><button type="button" class="secondary" id="copy-seller-upi">Copy UPI ID</button>'+(upiLink?'<a class="button-link" href="'+esc(upiLink)+'">Open UPI App</a>':'')+'</div>'+
   '<p class="muted small">'+esc(settings.instructions||'Pay the exact amount and submit the UTR / transaction ID.')+'</p>'+
   '<form id="subscription-pay-form" class="form-grid"><label>UTR / Transaction ID<input name="utr" required minlength="6" maxlength="40" placeholder="Enter UPI transaction reference"></label><button type="submit">Submit Payment for Admin Approval</button></form></div>';
 }
 box.innerHTML=currentHtml+payHtml;
 const copy=$('#copy-seller-upi');if(copy)copy.onclick=async()=>{try{await navigator.clipboard.writeText(upiId);notify('UPI ID copied.');}catch{notify('Copy not available. Select and copy the UPI ID shown above.',true);}};
 const form=$('#subscription-pay-form');if(form)form.onsubmit=async e=>{e.preventDefault();const btn=form.querySelector('button[type="submit"]');btn.disabled=true;try{await api('subscription-payments',{method:'POST',body:JSON.stringify({utr:new FormData(form).get('utr')})});notify('Payment reference submitted. Subscription starts after Admin approval.');await Promise.all([loadMyPayments(),loadMySubscription()]);}catch(err){notify(err.message,true);}finally{btn.disabled=false;}};
}

let sellerLeadRows=[];
function filteredSellerLeads(){
 const q=($('#lead-search')?.value||'').toLowerCase(),status=$('#lead-status-filter')?.value||'';
 const from=$('#lead-date-from')?.value||'',to=$('#lead-date-to')?.value||'';
 return sellerLeadRows.filter(l=>{const d=String(l.lead_date||l.assigned_at||l.created_at||'').slice(0,10);return (!status||(l.seller_status||'new')===status)&&(!from||d>=from)&&(!to||d<=to)&&[l.serial_no,l.customer_name,l.mobile,l.city,l.state,l.category,l.machine_type,l.requirement].join(' ').toLowerCase().includes(q);});
}
function renderSellerLeads(){
 const rows=filteredSellerLeads();
 $('#my-leads').innerHTML=rows.map((l,i)=>{const date=String(l.lead_date||l.assigned_at||l.created_at||'').slice(0,10);return '<article class="seller-lead-row" data-lead="'+esc(l.assignment_id)+'"><div class="seller-lead-line"><span class="lead-serial">'+esc(l.serial_no||String(i+1))+'</span><span class="lead-date">'+esc(date||'—')+'</span><b class="lead-customer">'+esc(l.customer_name||'—')+'</b><a class="lead-mobile" href="tel:'+esc(l.mobile)+'">'+esc(l.mobile||'—')+'</a><span class="lead-location">'+esc(l.state||'—')+'</span><span class="lead-location">'+esc(l.city||'—')+'</span></div><details class="seller-lead-edit"><summary>Follow-up / Update / Remarks</summary><div class="seller-lead-detail"><span><b>Machine:</b> '+esc(l.machine_type||l.category||'—')+'</span><span><b>Requirement:</b> '+esc(l.requirement||'—')+'</span><span><b>Budget:</b> '+esc(l.budget||'—')+'</span><span><b>Admin Note:</b> '+esc(l.notes||'—')+'</span></div><form data-crm-update="'+esc(l.assignment_id)+'" class="form-grid"><label>Lead Status<select name="status"><option value="new" '+((l.seller_status||'new')==='new'?'selected':'')+'>New</option><option value="contacted" '+(l.seller_status==='contacted'?'selected':'')+'>Contacted</option><option value="interested" '+(l.seller_status==='interested'?'selected':'')+'>Interested</option><option value="follow-up" '+(l.seller_status==='follow-up'?'selected':'')+'>Follow-up</option><option value="converted" '+(l.seller_status==='converted'?'selected':'')+'>Converted</option><option value="not-interested" '+(l.seller_status==='not-interested'?'selected':'')+'>Not Interested</option></select></label><label>Next Follow-up<input type="datetime-local" name="followUpAt" value="'+esc(l.follow_up_at||'')+'"></label><label>My Notes / Call Remarks<textarea name="note" rows="2">'+esc(l.seller_notes||'')+'</textarea></label><button>Save Follow-up</button></form></details></article>';}).join('')||'<p class="muted">No leads match this filter.</p>';
 $('#my-leads').querySelectorAll('form[data-crm-update]').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const fd=new FormData(f);try{await api('lead-update',{method:'POST',body:JSON.stringify({assignmentId:f.dataset.crmUpdate,status:fd.get('status'),followUpAt:fd.get('followUpAt'),note:fd.get('note')})});const row=sellerLeadRows.find(x=>x.assignment_id===f.dataset.crmUpdate);if(row){row.seller_status=fd.get('status');row.follow_up_at=fd.get('followUpAt');row.seller_notes=fd.get('note');}notify('Lead follow-up saved');renderSellerLeads();}catch(err){notify(err.message,true);}});
}
async function loadMyLeads(){const d=await api('leads');sellerLeadRows=d.leads||[];renderSellerLeads();if(!sellerLeadRows.length&&d.accessMessage){$('#my-leads').innerHTML='<p class="notice">'+esc(d.accessMessage)+'</p>';}}
$('#lead-search').oninput=renderSellerLeads;
$('#lead-status-filter').onchange=renderSellerLeads;
$('#lead-date-from').onchange=renderSellerLeads;
$('#lead-date-to').onchange=renderSellerLeads;
$('#clear-lead-filters').onclick=()=>{$('#lead-search').value='';$('#lead-status-filter').value='';$('#lead-date-from').value='';$('#lead-date-to').value='';renderSellerLeads();};
function leadExportRows(){return filteredSellerLeads().map((l,i)=>[l.serial_no||i+1,l.lead_date||l.assigned_at||l.created_at||'',l.customer_name,l.mobile,l.state,l.city,l.machine_type||l.category,l.requirement,l.budget,l.seller_status||'new',l.follow_up_at||'',l.seller_notes||'']);}
const leadExportHeaders=['Serial Number','Date','Name','Contact Details','State','City','Machine / Category','Customer Requirement','Budget','Current Status','Next Follow-up Date','Seller Remark / Call Notes'];
function downloadLeadFile(name,content,type){const blob=new Blob(['\\uFEFF',content],{type});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$('#export-csv').onclick=()=>{const quote=v=>'"'+String(v??'').replace(/"/g,'""')+'"';const csv=[leadExportHeaders,...leadExportRows()].map(row=>row.map(quote).join(',')).join('\\r\\n');downloadLeadFile('SIS_Leads.csv',csv,'text/csv;charset=utf-8');notify('CSV lead file downloaded.');};
$('#export-leads').onclick=()=>{const xmlEscape=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');const rowXml=(row,isHeader=false)=>'<Row>'+row.map(v=>'<Cell'+(isHeader?' ss:StyleID="Header"':'')+'><Data ss:Type="String">'+xmlEscape(v)+'</Data></Cell>').join('')+'</Row>';const xml='<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="Header"><Font ss:Bold="1"/><Interior ss:Color="#DDEBF7" ss:Pattern="Solid"/></Style></Styles><Worksheet ss:Name="SIS Leads"><Table>'+rowXml(leadExportHeaders)+leadExportRows().map(rowXml).join('')+'</Table></Worksheet></Workbook>';downloadLeadFile('SIS_Leads_Editable.xls',xml,'application/vnd.ms-excel;charset=utf-8');notify('Editable Excel lead file downloaded.');};
async function loadMyPayments(){
 const [leadData,subscriptionData]=await Promise.all([api('payments'),api('subscription-payments')]);
 const rows=[
  ...(leadData.payments||[]).map(p=>({date:p.created_at,type:'Lead payment',detail:'Lead unlock',mode:'—',utr:p.utr,amount:p.amount_paise,status:p.status,note:p.admin_note})),
  ...(subscriptionData.payments||[]).map(p=>({date:p.requested_at,type:'Subscription',detail:p.billing_cycle||'Plan renewal',mode:p.payment_mode,utr:p.utr,amount:p.amount_paise,status:p.status,note:p.admin_note}))
 ].sort((a,b)=>new Date(b.date||0)-new Date(a.date||0));
 if(!rows.length){$('#my-payments').innerHTML='<p class="muted">No payment records found yet.</p>';return;}
 $('#my-payments').innerHTML='<table><thead><tr><th>Date</th><th>Type</th><th>Mode</th><th>UTR / Reference</th><th>Amount</th><th>Status</th><th>Admin Note</th></tr></thead><tbody>'+rows.map(p=>'<tr><td>'+esc(p.date?new Date(p.date).toLocaleString():'—')+'</td><td>'+esc(p.type)+' · '+esc(p.detail)+'</td><td>'+esc(p.mode||'—')+'</td><td>'+esc(p.utr||'—')+'</td><td>'+money(p.amount)+'</td><td><span class="pill '+esc(p.status)+'">'+esc(p.status)+'</span></td><td>'+esc(p.note||'—')+'</td></tr>').join('')+'</tbody></table>';
}

boot();