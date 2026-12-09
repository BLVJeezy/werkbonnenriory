import { brandedBody } from './mail-html';
import { loadCompanyProfile } from './company-profile';
import type { Database } from '@/integrations/supabase/types';
import { getConnectionKeyForUser } from '@/lib/appUserConnections.server';
import { WERKBON_MAIL_SCOPES } from '@/lib/outlook-scopes';
import { appointmentSlots,slotLabel,confirmedAppointmentLabel } from './appointments';
type RequestRow=Database['public']['Tables']['appointment_requests']['Row'];
export async function deliverAppointment(r:RequestRow){
 const {supabaseAdmin}=await import('@/integrations/supabase/client.server');const {tenantDb,resolveTenantId}=await import('./tenant.server');
 const db=tenantDb(supabaseAdmin,await resolveTenantId({tenantId:r.tenant_id}));
 if(!r.mail_pending)return {sent:true};
 const {data:claimed}=await db.from('appointment_requests').update({mail_lock_until:new Date(Date.now()+120000).toISOString()}).eq('id',r.id).eq('version',r.version).eq('mail_pending',r.mail_pending).or(`mail_lock_until.is.null,mail_lock_until.lt.${new Date().toISOString()}`).select('id').maybeSingle();
 if(!claimed)return {sent:false,error:'Mail wordt al verstuurd'};
 try{
 if([r.crew_email,r.customer_email].some(email=>email.toLowerCase().endsWith('.invalid')))throw new Error('Testadres: mail niet verstuurd');
 // Interne ploegen hebben geen mailbox; die zien de afspraak in de agenda van de app.
 if(r.mail_pending!=='customer' && r.crew_email.toLowerCase().endsWith('@ploeg.riory.local')){const {error}=await db.from('appointment_requests').update({mail_pending:null,mail_sent_at:new Date().toISOString(),mail_error:null,mail_lock_until:null}).eq('id',r.id).eq('version',r.version);if(error)throw new Error('Mailregistratie mislukt');return {sent:true};}
  const {data:w}=await db.from('work_orders').select('*').eq('id',r.work_order_id).single();
  if(!w || w.technician_id!==r.technician_id || w.status==='afgetekend')throw new Error('Afspraak niet meer beschikbaar');
  const {data:admins}=await db.from('user_roles').select('user_id').eq('role','admin').eq('tenant_id',w.tenant_id??'');
  let key:string|null=null;for(const a of admins??[]){key=await getConnectionKeyForUser(a.user_id,'microsoft_outlook_werkbon');if(key)break;}
  if(!key)throw new Error('Koppel eerst de mailbox info@riory.be');
  const base='https://werkbonnenriory.lovable.app';
  const {destinationAddress}=await import('@/lib/address');
  const address=destinationAddress(w)??'Adres niet ingevuld';
  const slot=r.proposed_date && r.time_from && r.time_until ? confirmedAppointmentLabel({date:r.proposed_date,from:r.time_from.slice(0,5),until:r.time_until.slice(0,5)}) : 'Tijdsblok nog niet gekozen';
  const customer=r.mail_pending==='customer';
  const proposed=appointmentSlots(r.crew_slots).map(slotLabel).join('\n')||slot;
  const alternatives=appointmentSlots(r.customer_slots).map(slotLabel).join('\n');
  const customerPhone=(w.phone??'').trim();
  const phoneLine=customerPhone?`\nTelefoon klant: ${customerPhone}`:'';
  const body=customer?`Beste ${w.customer_name},\n\nWij stellen deze momenten voor voor uw afspraak:\n${proposed}\nAdres: ${address}\n\nBevestig een tijdsvak of geef uw eigen mogelijkheden door:\n${base}/afspraak/klant/${r.customer_token}\n\n✓ Bevestigen duurt minder dan een minuut\n✓ Passen de momenten niet? Stel zelf andere voor\n✓ Vragen? Antwoord gewoon op deze mail\n\nMet vriendelijke groeten,\nRiory`:r.mail_pending==='confirmed'?`Afspraak bevestigd door ${w.customer_name}.\n${slot}\nAdres: ${address}${phoneLine}\n\n${r.instruction}\n\nRiory`:`${r.mail_pending==='rejected'?`De voorgestelde momenten passen niet voor de klant.${alternatives?`\nMogelijkheden van de klant:\n${alternatives}`:''}\nStel nieuwe tijdsvakken voor.`:'Kies een of meerdere tijdsvakken voor deze afspraak.'}\nKlant: ${w.customer_name}\nAdres: ${address}${phoneLine}\n${r.instruction}\n\n${base}/afspraak/ploeg/${r.crew_token}\n\nRiory`;
  const {callAsAppUser,appUserReconnectRequired}=await import('@/integrations/lovable/appUserConnector');
  const res=await callAsAppUser({gatewayBaseUrl:'https://connector-gateway.lovable.dev',connectionAPIKey:key,connectorId:'microsoft_outlook',path:'/me/sendMail',requiredScopes:WERKBON_MAIL_SCOPES,init:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:{subject:customer?'Riory — voorgestelde afspraak':r.mail_pending==='confirmed'?'Riory — afspraak bevestigd':'Riory — afspraak inplannen',body:customer?brandedBody(body,undefined,await loadCompanyProfile(db)):{contentType:'Text',content:body},toRecipients:[{emailAddress:{address:customer?r.customer_email:r.crew_email}}]}})}});
  if(await appUserReconnectRequired(res))throw new Error('Koppel info@riory.be opnieuw');
  if(!res.ok){console.error('appointment mail',res.status,await res.text());throw new Error(`Afspraakmail niet verstuurd (${res.status})`);}
  const {error}=await db.from('appointment_requests').update({mail_pending:null,mail_sent_at:new Date().toISOString(),mail_error:null,mail_lock_until:null}).eq('id',r.id).eq('version',r.version);
  if(error)throw new Error('Mail geaccepteerd; registratie mislukt. Controleer verzonden mails vóór herproberen.');
  return {sent:true};
 }catch(e){const error=e instanceof Error?e.message:'Mail versturen mislukt';await db.from('appointment_requests').update({mail_error:error,mail_lock_until:null}).eq('id',r.id).eq('version',r.version);return {sent:false,error};}
}
/** Openbare afspraaklink: het token (van klant of ploeg) wijst de aanvraag aan; al het verdere werk blijft in dat bedrijf. */
export async function tenantDbForToken(token:string){
 const {tenantDbForRow}=await import('./tenant.server');
 const scoped=await tenantDbForRow('appointment_requests','customer_token',token)??await tenantDbForRow('appointment_requests','crew_token',token);
 if(!scoped)throw new Error('Link ongeldig of verlopen');
 return scoped.db;
}
